"""FastAPI application entry point for NetBird 更新台 v2."""

from __future__ import annotations

import json
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncGenerator, Optional

import uvicorn
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from app import __version__
from app.auth import AuthManager, get_auth_manager
from app.config import Settings, load_settings
from app.jobs import JobConflictError, JobManager
from app.models import (
    KeyGenerateRequest,
    KeyImportRequest,
    LoginRequest,
    NodeConfig,
    RollbackControlRequest,
    UpgradeAllRequest,
    UpgradeClientRequest,
    UpgradeControlRequest,
)
from app.probe import probe_all_nodes, probe_node, stream_probe_nodes
from app.ssh import SSHClient, format_ssh_failure, sudo_prefix
from app.store import Store
from app.updater_client import upgrade_client
from app.updater_control import rollback_control_center, upgrade_control_center
from app.upstream import UpstreamClient

STATIC_DIR = Path(__file__).parent / "static"


def require_auth(request: Request) -> None:
    get_auth_manager(request).require_auth(request)


def create_app(settings: Optional[Settings] = None) -> FastAPI:
    cfg = settings or load_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
        cfg.ensure_dirs()
        yield

    app = FastAPI(title="NetBird 更新台", version=__version__, lifespan=lifespan)
    store = Store(cfg)
    auth = AuthManager(cfg)
    ssh = SSHClient(store)
    upstream = UpstreamClient(cfg)
    jobs = JobManager(store)

    app.state.settings = cfg
    app.state.store = store
    app.state.auth = auth
    app.state.ssh = ssh
    app.state.upstream = upstream
    app.state.jobs = jobs

    # ---------- Health & Auth ----------

    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        return {"status": "ok", "version": __version__}

    @app.get("/api/auth/status")
    async def auth_status(request: Request) -> dict[str, Any]:
        return {
            "auth_enabled": cfg.auth_enabled,
            "authenticated": auth.is_authenticated(request),
            "version": __version__,
        }

    @app.post("/api/auth/login")
    async def login(payload: LoginRequest, request: Request, response: Response) -> dict[str, Any]:
        if not auth.verify_password(request, payload.password):
            raise HTTPException(status_code=401, detail="密码不正确")
        auth.create_session_cookie(response)
        return {"ok": True}

    @app.post("/api/auth/logout")
    async def logout(response: Response) -> dict[str, Any]:
        auth.clear_session_cookie(response)
        return {"ok": True}

    # ---------- Upstream ----------

    @app.get("/api/upstream", dependencies=[Depends(require_auth)])
    async def get_upstream(
        refresh: int = Query(default=0),
        platform: str = Query(default="linux/amd64"),
    ) -> dict[str, Any]:
        if platform not in ("linux/amd64", "linux/arm64"):
            raise HTTPException(status_code=400, detail="platform 仅支持 linux/amd64 或 linux/arm64")
        return await upstream.get_upstream_snapshot(refresh=bool(refresh), platform=platform)

    # ---------- Nodes CRUD ----------

    @app.get("/api/nodes", dependencies=[Depends(require_auth)])
    async def list_nodes() -> dict[str, Any]:
        return {"nodes": [n.model_dump(mode="json", exclude_none=True) for n in store.list_nodes()]}

    @app.post("/api/nodes", status_code=201, dependencies=[Depends(require_auth)])
    async def create_node(node: NodeConfig) -> dict[str, Any]:
        try:
            saved = store.create_node(node)
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return saved.model_dump(mode="json", exclude_none=True)

    @app.put("/api/nodes/{node_id}", dependencies=[Depends(require_auth)])
    async def update_node(node_id: str, node: NodeConfig) -> dict[str, Any]:
        try:
            saved = store.update_node(node_id, node)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return saved.model_dump(mode="json", exclude_none=True)

    @app.delete("/api/nodes/{node_id}", dependencies=[Depends(require_auth)])
    async def delete_node(node_id: str) -> dict[str, Any]:
        if not store.delete_node(node_id):
            raise HTTPException(status_code=404, detail=f"找不到节点: {node_id}")
        return {"ok": True}

    @app.post("/api/nodes/{node_id}/test", dependencies=[Depends(require_auth)])
    async def test_node(node_id: str) -> dict[str, Any]:
        node = store.get_node(node_id)
        if node is None:
            raise HTTPException(status_code=404, detail=f"找不到节点: {node_id}")
        sudo = sudo_prefix(node.ssh)
        check_cmd = (
            "echo USER=$(id -un); "
            "echo ARCH=$(uname -m); "
            "for c in docker tar curl dpkg apt-get systemctl systemd-run netbird; do "
            "  command -v $c >/dev/null 2>&1 && echo CMD_$c=1 || echo CMD_$c=0; "
            "done; "
        )
        if sudo:
            check_cmd += "sudo -n true 2>/dev/null && echo SUDO_OK=1 || echo SUDO_OK=0;"
        else:
            check_cmd += "echo SUDO_OK=na;"

        try:
            res = await ssh.run_command(
                node.ssh,
                check_cmd,
                timeout=25,
                retries=2,
                connect_timeout=12,
                connection_attempts=1,
                retry_delay=1.0,
                use_mux=True,
            )
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

        if res.returncode != 0:
            return {
                "ok": False,
                "error": format_ssh_failure(res, node.ssh),
            }
        kv = dict(ln.split("=", 1) for ln in res.stdout.splitlines() if "=" in ln)
        deps = {k[4:]: v == "1" for k, v in kv.items() if k.startswith("CMD_")}
        return {
            "ok": True,
            "user": kv.get("USER", ""),
            "arch": kv.get("ARCH", ""),
            "sudo_ok": kv.get("SUDO_OK", ""),
            "deps": deps,
        }

    # ---------- Probe ----------

    @app.get("/api/probe", dependencies=[Depends(require_auth)])
    async def probe_all() -> dict[str, Any]:
        nodes = store.list_nodes()
        results = await probe_all_nodes(ssh, nodes)
        saved = store.save_probe_batch(results, valid_node_ids={n.id for n in nodes})
        return {"probes": saved}

    @app.get("/api/probe/cached", dependencies=[Depends(require_auth)])
    async def probe_cached() -> dict[str, Any]:
        valid_ids = {n.id for n in store.list_nodes()}
        cached = store.read_probe_cache()
        return {"probes": {nid: p for nid, p in cached.items() if nid in valid_ids}}

    @app.get("/api/probe/stream", dependencies=[Depends(require_auth)])
    async def probe_stream(node_ids: Optional[str] = Query(default=None)) -> StreamingResponse:
        nodes = store.list_nodes()
        if node_ids is not None:
            wanted = {nid.strip() for nid in node_ids.split(",") if nid.strip()}
            nodes = [n for n in nodes if n.id in wanted]

        async def _sse() -> AsyncGenerator[str, None]:
            total = len(nodes)
            yield f"data: {json.dumps({'type': 'start', 'total': total, 'node_ids': [n.id for n in nodes]}, ensure_ascii=False)}\n\n"
            done = 0
            async for res in stream_probe_nodes(ssh, nodes):
                done += 1
                saved = store.save_probe_result(res["node_id"], res)
                event = {
                    "type": "probe",
                    "node_id": saved["node_id"],
                    "probe": saved,
                    "done": done,
                    "total": total,
                }
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
            yield f"data: {json.dumps({'type': 'done', 'total': total}, ensure_ascii=False)}\n\n"

        return StreamingResponse(
            _sse(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "X-Accel-Buffering": "no",
                "Connection": "keep-alive",
            },
        )

    @app.post("/api/nodes/{node_id}/probe", dependencies=[Depends(require_auth)])
    async def probe_one(node_id: str) -> dict[str, Any]:
        node = store.get_node(node_id)
        if node is None:
            raise HTTPException(status_code=404, detail=f"找不到节点: {node_id}")
        res = await probe_node(ssh, node)
        return store.save_probe_result(node.id, res)

    # ---------- SSH Keys ----------

    @app.get("/api/keys", dependencies=[Depends(require_auth)])
    async def list_keys() -> dict[str, Any]:
        return {"keys": store.list_keys()}

    @app.post("/api/keys/generate", status_code=201, dependencies=[Depends(require_auth)])
    async def generate_key(payload: KeyGenerateRequest) -> dict[str, Any]:
        try:
            return store.generate_key(payload.name, payload.comment)
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @app.post("/api/keys/import", status_code=201, dependencies=[Depends(require_auth)])
    async def import_key(payload: KeyImportRequest) -> dict[str, Any]:
        try:
            return store.import_key(payload.name, payload.private_key)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.delete("/api/keys/{key_name}", dependencies=[Depends(require_auth)])
    async def delete_key(key_name: str) -> dict[str, Any]:
        try:
            store.delete_key(key_name)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return {"ok": True}

    # ---------- Jobs ----------

    @app.post("/api/jobs/upgrade-control", status_code=202, dependencies=[Depends(require_auth)])
    async def start_upgrade_control(payload: UpgradeControlRequest) -> dict[str, Any]:
        nodes = store.list_nodes()
        if payload.node_id:
            node = store.get_node(payload.node_id)
            if node is None or "control_center" not in node.roles:
                raise HTTPException(status_code=404, detail="找不到指定的控制中心节点")
        else:
            node = next((n for n in nodes if "control_center" in n.roles), None)
            if node is None:
                raise HTTPException(status_code=404, detail="尚未配置控制中心节点")

        async def _run(_job_id: str, log: Any) -> dict[str, Any]:
            return await upgrade_control_center(
                cfg,
                ssh,
                upstream,
                node,
                log,
                services=payload.services,
                allow_skew=payload.allow_skew,
                force=payload.force,
            )

        try:
            return jobs.start_job(
                kind="upgrade_control",
                title=f"更新控制中心 · {node.name}",
                node_ids=[node.id],
                params=payload.model_dump(mode="json"),
                coro_factory=_run,
            )
        except JobConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @app.post("/api/jobs/rollback-control", status_code=202, dependencies=[Depends(require_auth)])
    async def start_rollback_control(payload: RollbackControlRequest) -> dict[str, Any]:
        node = store.get_node(payload.node_id)
        if node is None or "control_center" not in node.roles:
            raise HTTPException(status_code=404, detail="找不到指定的控制中心节点")

        async def _run(_job_id: str, log: Any) -> dict[str, Any]:
            return await rollback_control_center(
                ssh,
                node,
                payload.timestamp,
                log,
                restore_data=payload.restore_data,
            )

        try:
            return jobs.start_job(
                kind="rollback_control",
                title=f"回滚控制中心 · {node.name} → backup-{payload.timestamp}",
                node_ids=[node.id],
                params=payload.model_dump(mode="json"),
                coro_factory=_run,
            )
        except JobConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @app.post("/api/jobs/upgrade-client", status_code=202, dependencies=[Depends(require_auth)])
    async def start_upgrade_client(payload: UpgradeClientRequest) -> dict[str, Any]:
        selected: list[NodeConfig] = []
        for nid in payload.node_ids:
            node = store.get_node(nid)
            if node is None or "client" not in node.roles:
                raise HTTPException(status_code=404, detail=f"找不到客户端节点: {nid}")
            if node.id not in {n.id for n in selected}:
                selected.append(node)

        async def _run(job_id: str, log: Any) -> dict[str, Any]:
            results: list[dict[str, Any]] = []
            failures: list[str] = []
            for idx, node in enumerate(selected, 1):
                sub_id = f"{job_id}-{idx}"
                await log(f"──── 客户端 [{idx}/{len(selected)}] {node.name} ────")
                try:
                    res = await upgrade_client(
                        ssh,
                        upstream,
                        node,
                        sub_id,
                        log,
                        target_version=payload.target_version,
                        force=payload.force,
                    )
                    results.append(res)
                except Exception as exc:
                    failures.append(f"{node.name}: {exc}")
                    await log(f"❌ {node.name} 失败: {exc}")
            if failures:
                raise RuntimeError("部分客户端更新失败: " + "；".join(failures))
            return {"clients": results}

        ver_label = f" → {payload.target_version}" if payload.target_version else ""
        names = "、".join(n.name for n in selected)
        try:
            return jobs.start_job(
                kind="upgrade_client",
                title=f"客户端更新{ver_label} · {names}",
                node_ids=[n.id for n in selected],
                params=payload.model_dump(mode="json"),
                coro_factory=_run,
            )
        except JobConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @app.post("/api/jobs/upgrade-all", status_code=202, dependencies=[Depends(require_auth)])
    async def start_upgrade_all(payload: UpgradeAllRequest) -> dict[str, Any]:
        nodes = store.list_nodes()
        control_nodes = [n for n in nodes if "control_center" in n.roles]
        if payload.client_node_ids is not None:
            client_nodes = [
                n for n in nodes if "client" in n.roles and n.id in set(payload.client_node_ids)
            ]
        else:
            client_nodes = [n for n in nodes if "client" in n.roles]

        all_ids = list({*(n.id for n in control_nodes), *(n.id for n in client_nodes)})
        if not all_ids:
            raise HTTPException(status_code=400, detail="没有可更新的节点")

        async def _run(job_id: str, log: Any) -> dict[str, Any]:
            summary: dict[str, Any] = {"control": [], "clients": []}
            for c_node in control_nodes:
                await log(f"▶ 阶段 1：升级控制中心 {c_node.name}")
                c_res = await upgrade_control_center(
                    cfg,
                    ssh,
                    upstream,
                    c_node,
                    log,
                    services=payload.control_services,
                    allow_skew=payload.allow_skew,
                    force=payload.force,
                )
                summary["control"].append({"node_id": c_node.id, **c_res})

            if client_nodes:
                await log(f"▶ 阶段 2：按顺序升级 {len(client_nodes)} 台客户端")
                failures: list[str] = []
                for idx, cl_node in enumerate(client_nodes, 1):
                    await log(f"──── 客户端 [{idx}/{len(client_nodes)}] {cl_node.name} ────")
                    try:
                        cl_res = await upgrade_client(
                            ssh,
                            upstream,
                            cl_node,
                            f"{job_id}-c{idx}",
                            log,
                            force=payload.force,
                        )
                        summary["clients"].append(cl_res)
                    except Exception as exc:
                        failures.append(f"{cl_node.name}: {exc}")
                        await log(f"❌ {cl_node.name} 失败: {exc}")
                if failures:
                    raise RuntimeError("部分客户端失败: " + "；".join(failures))
            await log("🎉 一键编排更新全部完成")
            return summary

        try:
            return jobs.start_job(
                kind="upgrade_all",
                title="一键升级（控制中心 → 全部客户端）",
                node_ids=all_ids,
                params=payload.model_dump(mode="json"),
                coro_factory=_run,
            )
        except JobConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @app.get("/api/jobs", dependencies=[Depends(require_auth)])
    async def list_jobs(limit: int = Query(default=30, ge=1, le=100)) -> dict[str, Any]:
        return {"jobs": store.list_jobs(limit=limit)}

    @app.get("/api/jobs/{job_id}", dependencies=[Depends(require_auth)])
    async def get_job(job_id: str) -> dict[str, Any]:
        meta = store.read_job_meta(job_id)
        if meta is None:
            raise HTTPException(status_code=404, detail="找不到任务")
        return {**meta, "log": store.read_job_log(job_id)}

    @app.get("/api/jobs/{job_id}/stream", dependencies=[Depends(require_auth)])
    async def stream_job(job_id: str) -> StreamingResponse:
        if store.read_job_meta(job_id) is None:
            raise HTTPException(status_code=404, detail="找不到任务")

        async def _sse() -> AsyncGenerator[str, None]:
            async for event in jobs.stream_events(job_id):
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"

        return StreamingResponse(
            _sse(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "X-Accel-Buffering": "no",
                "Connection": "keep-alive",
            },
        )

    # ---------- Static SPA ----------

    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

    @app.get("/favicon.ico", include_in_schema=False)
    async def favicon() -> FileResponse:
        return FileResponse(STATIC_DIR / "favicon.svg", media_type="image/svg+xml")

    @app.get("/")
    async def index() -> FileResponse:
        return FileResponse(
            STATIC_DIR / "index.html",
            headers={"Cache-Control": "no-cache"},
        )

    return app


def main() -> None:
    cfg = load_settings()
    app = create_app(cfg)
    uvicorn.run(app, host=cfg.bind, port=cfg.port, log_level="info")


if __name__ == "__main__":
    main()
