"""Async background job runner with per-node locks and SSE live log broadcasting."""

from __future__ import annotations

import asyncio
import secrets
from datetime import datetime
from typing import Any, AsyncGenerator, Awaitable, Callable, Optional

from app.store import Store, utc_now_iso

JobCoroFactory = Callable[[str, Callable[[str], Awaitable[None]]], Awaitable[dict[str, Any]]]


class JobConflictError(RuntimeError):
    """Raised when one or more target nodes already have a running job."""


class JobManager:
    def __init__(self, store: Store) -> None:
        self.store = store
        self._busy_nodes: dict[str, str] = {}
        self._subscribers: dict[str, list[asyncio.Queue[Optional[dict[str, Any]]]]] = {}
        self._tasks: set[asyncio.Task[None]] = set()

    def _new_job_id(self) -> str:
        ts = datetime.now().strftime("%Y%m%d-%H%M%S")
        return f"{ts}-{secrets.token_hex(2)}"

    def start_job(
        self,
        *,
        kind: str,
        title: str,
        node_ids: list[str],
        params: dict[str, Any],
        coro_factory: JobCoroFactory,
    ) -> dict[str, Any]:
        conflicts = [nid for nid in node_ids if nid in self._busy_nodes]
        if conflicts:
            raise JobConflictError(f"节点正有任务执行中: {', '.join(conflicts)}")

        job_id = self._new_job_id()
        meta: dict[str, Any] = {
            "id": job_id,
            "kind": kind,
            "title": title,
            "node_ids": list(node_ids),
            "params": params,
            "status": "running",
            "created_at": utc_now_iso(),
            "finished_at": None,
            "result": None,
            "error": "",
        }
        self.store.save_job_meta(meta)
        for nid in node_ids:
            self._busy_nodes[nid] = job_id

        async def _broadcast(event: Optional[dict[str, Any]]) -> None:
            queues = list(self._subscribers.get(job_id, []))
            for q in queues:
                await q.put(event)

        async def _log(line: str) -> None:
            stamp = datetime.now().strftime("%H:%M:%S")
            formatted = f"[{stamp}] {line}"
            self.store.append_job_log(job_id, formatted)
            await _broadcast({"type": "log", "line": formatted})

        async def _runner() -> None:
            try:
                await _log(f"任务启动：{title}（ID: {job_id}）")
                result = await coro_factory(job_id, _log)
                meta["status"] = "success"
                meta["result"] = result
            except Exception as exc:
                meta["status"] = "failed"
                meta["error"] = str(exc)
                await _log(f"❌ 任务失败：{exc}")
            finally:
                meta["finished_at"] = utc_now_iso()
                self.store.save_job_meta(meta)
                self.store.prune_jobs()
                for nid in node_ids:
                    if self._busy_nodes.get(nid) == job_id:
                        self._busy_nodes.pop(nid, None)
                await _broadcast({"type": "done", "meta": meta})
                await _broadcast(None)

        task = asyncio.create_task(_runner())
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return meta

    async def stream_events(self, job_id: str) -> AsyncGenerator[dict[str, Any], None]:
        meta = self.store.read_job_meta(job_id)
        if meta is None:
            yield {"type": "error", "message": "找不到任务"}
            return

        queue: asyncio.Queue[Optional[dict[str, Any]]] = asyncio.Queue()
        is_running = meta.get("status") == "running"
        if is_running:
            self._subscribers.setdefault(job_id, []).append(queue)

        try:
            existing_log = self.store.read_job_log(job_id)
            if existing_log:
                for line in existing_log.splitlines():
                    yield {"type": "log", "line": line}

            latest_meta = self.store.read_job_meta(job_id) or meta
            if latest_meta.get("status") != "running":
                yield {"type": "done", "meta": latest_meta}
                return

            while True:
                event = await queue.get()
                if event is None:
                    break
                yield event
        finally:
            if job_id in self._subscribers and queue in self._subscribers[job_id]:
                self._subscribers[job_id].remove(queue)
                if not self._subscribers[job_id]:
                    self._subscribers.pop(job_id, None)
