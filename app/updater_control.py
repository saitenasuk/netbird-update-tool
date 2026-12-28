"""Control center (4-container legacy stack) upgrade and rollback engine."""

from __future__ import annotations

import asyncio
import shlex
import time
from datetime import datetime
from typing import Any, Awaitable, Callable, Optional

from app.config import Settings
from app.models import (
    ALL_CONTROL_SERVICES,
    CORE_CONTROL_SERVICES,
    ControlServiceName,
    NodeConfig,
    TIMESTAMP_RE,
    normalize_registry_proxy,
)
from app.probe import probe_control_center
from app.ssh import SSHClient, sudo_prefix
from app.upstream import OfficialImageInfo, UpstreamClient, normalize_version

LogFn = Callable[[str], Awaitable[None]]


def check_core_version_skew(
    target_versions: dict[str, str],
    current_versions: dict[str, str],
    selected_services: list[str],
) -> tuple[bool, str]:
    """Ensure management/signal/relay stay on the same version after upgrade."""
    effective: dict[str, str] = {}
    for svc in CORE_CONTROL_SERVICES:
        if svc in selected_services and target_versions.get(svc):
            effective[svc] = normalize_version(target_versions[svc])
        elif current_versions.get(svc):
            effective[svc] = normalize_version(current_versions[svc])

    unique = sorted({v for v in effective.values() if v})
    if len(unique) > 1:
        detail = ", ".join(f"{svc}={ver}" for svc, ver in effective.items())
        return False, f"检测到核心组件版本不一致（防撕裂保护已中止）: {detail}"
    return True, ""


def build_backup_and_prune_script(
    data_dir: str,
    backup_dir: str,
    keep: int,
    timestamp: str,
    services_to_tag: list[str],
) -> str:
    q_data = shlex.quote(data_dir)
    q_backup = shlex.quote(backup_dir)
    q_ts = shlex.quote(timestamp)
    q_svcs = " ".join(shlex.quote(s) for s in services_to_tag)
    return f"""
set -e
mkdir -p {q_backup}
BACKUP_FILE={q_backup}/netbird-data-{timestamp}.tar.gz
DATA_PARENT=$(dirname {q_data})
DATA_BASE=$(basename {q_data})
if [ ! -d {q_data} ]; then
  printf '❌ 数据目录不存在: %s\n' {q_data}
  exit 1
fi
set +e
tar -czf "$BACKUP_FILE" -C "$DATA_PARENT" "$DATA_BASE"
TAR_RC=$?
set -e
if [ "$TAR_RC" -eq 0 ]; then
  echo "✅ 数据备份完成: $BACKUP_FILE ($(ls -lh "$BACKUP_FILE" | awk '{{print $5}}'))"
elif [ "$TAR_RC" -eq 1 ] && [ -s "$BACKUP_FILE" ]; then
  echo "⚠️ tar 报告文件在读取期间有变化，已生成非空备份: $BACKUP_FILE ($(ls -lh "$BACKUP_FILE" | awk '{{print $5}}'))"
else
  echo "❌ 数据备份失败 (tar exit $TAR_RC)"
  rm -f "$BACKUP_FILE"
  exit 1
fi

# 按时间戳倒序保留最新 {keep} 份 data 备份
find {q_backup} -maxdepth 1 -type f -name 'netbird-data-*.tar.gz' -printf '%f\n' | sort -r | tail -n +{keep + 1} | while read -r old_file; do
  [ -n "$old_file" ] && rm -f {q_backup}/"$old_file" && echo "🗑️  清理过期数据备份: $old_file"
done

# 为本次待更新组件打旧镜像备份标签，并按数量保留
for svc in {q_svcs}; do
  OLD_ID=$(docker image inspect "netbirdio/$svc:latest" --format '{{{{.Id}}}}' 2>/dev/null || true)
  if [ -n "$OLD_ID" ]; then
    docker tag "$OLD_ID" "netbirdio/$svc:backup-{timestamp}"
    echo "💾 备份镜像: netbirdio/$svc:backup-{timestamp}"
  fi
  docker images --format '{{{{.Tag}}}}' "netbirdio/$svc" 2>/dev/null | grep -E '^backup-[0-9]{{8}}-[0-9]{{6}}$' | sort -r | tail -n +{keep + 1} | while read -r old_tag; do
    [ -n "$old_tag" ] && docker rmi -f "netbirdio/$svc:$old_tag" >/dev/null 2>&1 && echo "🗑️  清理过期镜像备份: netbirdio/$svc:$old_tag"
  done
done
echo "BACKUP_TS={timestamp}"
""".strip()


def _parse_loaded_image_ref(stdout: str) -> str:
    for line in stdout.splitlines():
        s = line.strip()
        if s.startswith("Loaded image ID:"):
            return s.split(":", 1)[1].strip()
        if s.startswith("Loaded image:"):
            return s.split(":", 1)[1].strip()
    return ""


async def _run_docker_bash(ssh: SSHClient, node: NodeConfig, script: str, *, timeout: int = 180, on_line: Optional[LogFn] = None) -> tuple[int, str, str]:
    sudo = sudo_prefix(node.ssh)
    cmd = f"{sudo}bash -s" if sudo else "bash -s"
    res = await ssh.run_command(
        node.ssh,
        cmd,
        stdin_bytes=script.encode("utf-8"),
        timeout=timeout,
        on_line=on_line,
    )
    return res.returncode, res.stdout, res.stderr


async def _compose_up_and_verify(
    ssh: SSHClient,
    node: NodeConfig,
    log: LogFn,
) -> dict[str, dict[str, Any]]:
    assert node.control_center is not None
    cc = node.control_center
    up_script = f"""
set -e
cd {shlex.quote(cc.compose_dir)}
docker compose -p {shlex.quote(cc.stack_name)} up -d
echo "等待容器稳定（4 秒）..."
sleep 4
docker image prune -f >/dev/null 2>&1 || true
""".strip()
    rc, _out, err = await _run_docker_bash(ssh, node, up_script, timeout=180, on_line=log)
    if rc != 0:
        raise RuntimeError(f"docker compose up -d 失败: {err.strip() or f'exit {rc}'}")

    probe = await probe_control_center(ssh, node)
    not_running = [
        f"{svc}({info['container_state']})"
        for svc, info in probe["services"].items()
        if info["container_state"] != "running"
    ]
    if not_running:
        raise RuntimeError(f"以下控制中心容器未正常运行: {', '.join(not_running)}")
    return probe["services"]


async def _retag_backups_on_abort(
    ssh: SSHClient,
    node: NodeConfig,
    retagged_services: list[str],
    timestamp: str,
    log: LogFn,
) -> None:
    if not retagged_services:
        return
    await log("⚠️ 正在恢复本轮已变更的 :latest 标签到备份镜像...")
    restore_script = "\n".join(
        f"docker tag {shlex.quote(f'netbirdio/{svc}:backup-{timestamp}')} {shlex.quote(f'netbirdio/{svc}:latest')} 2>/dev/null || true"
        for svc in retagged_services
    )
    await _run_docker_bash(ssh, node, restore_script, timeout=30)


async def upgrade_control_center(
    settings: Settings,
    ssh: SSHClient,
    upstream: UpstreamClient,
    node: NodeConfig,
    log: LogFn,
    *,
    services: Optional[list[ControlServiceName]] = None,
    allow_skew: bool = False,
    force: bool = False,
) -> dict[str, Any]:
    if node.control_center is None:
        raise ValueError(f"节点 {node.id} 未启用 control_center 角色")
    cc = node.control_center
    selected: list[ControlServiceName] = list(services or cc.services or ALL_CONTROL_SERVICES)
    for s in selected:
        if s not in ALL_CONTROL_SERVICES:
            raise ValueError(f"未知控制中心组件: {s}")

    await log(f"==== 控制中心升级：{node.name}（{node.ssh.host}）====")
    await log(f"模式: {'官方镜像流式推送' if cc.image_mode == 'controller_push' else f'Registry 反代 ({cc.registry_proxy})'}")
    await log(f"目标组件: {', '.join(selected)}")

    # 检查远端基础命令
    deps_cmd = "for c in docker tar; do command -v \"$c\" >/dev/null 2>&1 || { echo \"MISSING=$c\"; }; done"
    rc, d_out, d_err = await _run_docker_bash(ssh, node, deps_cmd, timeout=20)
    if rc != 0:
        raise RuntimeError(f"无法检查远端依赖: {d_err.strip() or d_out.strip()}")
    missing = [ln.split("=", 1)[1].strip() for ln in d_out.splitlines() if ln.startswith("MISSING=")]
    if missing:
        raise RuntimeError(f"目标节点缺少命令: {', '.join(missing)}")

    # 探测当前运行状态
    current_probe = await probe_control_center(ssh, node)
    current_svcs = current_probe["services"]
    current_versions = {
        svc: (info.get("container_version") or info.get("image_version") or "")
        for svc, info in current_svcs.items()
    }

    now_ts = datetime.now().strftime("%Y%m%d-%H%M%S")
    updated: list[str] = []
    skipped: list[str] = []

    if cc.image_mode == "controller_push":
        return await _upgrade_controller_push(
            settings,
            ssh,
            upstream,
            node,
            selected,
            current_svcs,
            current_versions,
            now_ts,
            allow_skew,
            force,
            log,
        )

    return await _upgrade_registry_proxy(
        ssh,
        node,
        selected,
        current_svcs,
        current_versions,
        now_ts,
        allow_skew,
        force,
        log,
    )


async def _upgrade_controller_push(
    settings: Settings,
    ssh: SSHClient,
    upstream: UpstreamClient,
    node: NodeConfig,
    selected: list[ControlServiceName],
    current_svcs: dict[str, dict[str, Any]],
    current_versions: dict[str, str],
    now_ts: str,
    allow_skew: bool,
    force: bool,
    log: LogFn,
) -> dict[str, Any]:
    assert node.control_center is not None
    cc = node.control_center
    await log(f"[1/5] 通过 crane 查询官方 Docker Hub（{cc.platform}）最新摘要与版本...")
    infos: list[OfficialImageInfo] = await asyncio.gather(
        *(upstream.inspect_official_image(svc, cc.platform) for svc in selected)
    )
    info_map: dict[str, OfficialImageInfo] = {}
    for info in infos:
        if info.error or not info.manifest_digest or not info.config_digest:
            raise RuntimeError(f"查询官方镜像 netbirdio/{info.service} 失败: {info.error or '返回数据不完整'}")
        info_map[info.service] = info
        cur_v = current_versions.get(info.service) or "未知"
        await log(
            f"  - {info.service}: 当前 {cur_v} -> 官方 {info.version or '未知'} ({info.config_digest[:19]})"
        )

    target_versions = {svc: info.version for svc, info in info_map.items()}
    ok, skew_msg = check_core_version_skew(target_versions, current_versions, list(selected))
    if not ok:
        if not allow_skew:
            raise RuntimeError(skew_msg)
        await log(f"⚠️ {skew_msg}（已勾选允许版本差异，继续执行）")

    # 对比 config_digest 与远端 Image ID（以及容器正在运行的 Image ID）
    to_push: list[str] = []
    recreate_only: list[str] = []
    skipped: list[str] = []
    for svc in selected:
        cur = current_svcs[svc]
        info = info_map[svc]
        if not force and cur.get("image_id") == info.config_digest:
            if cur.get("container_image_id") == info.config_digest and cur.get("container_state") == "running":
                skipped.append(svc)
            else:
                recreate_only.append(svc)
        else:
            to_push.append(svc)

    if not to_push and not recreate_only:
        await log("✅ 所有选中组件均已是官方最新版本且运行正常（0 传输、未打备份）")
        return {
            "status": "success",
            "updated": [],
            "recreated": [],
            "skipped": skipped,
            "backup_timestamp": "",
        }

    backup_ts = ""
    if to_push:
        await log(f"[2/5] 发现需要更新的组件: {', '.join(to_push)}，执行备份并清理过期备份...")
        backup_script = build_backup_and_prune_script(
            cc.data_dir,
            cc.backup_dir,
            cc.backup_keep,
            now_ts,
            to_push,
        )
        rc, _out, err = await _run_docker_bash(ssh, node, backup_script, timeout=180, on_line=log)
        if rc != 0:
            raise RuntimeError(f"备份阶段失败，已中止升级: {err.strip() or f'exit {rc}'}")
        backup_ts = now_ts
    else:
        await log(f"[2/5] 镜像已就绪，仅需重建容器: {', '.join(recreate_only)}")

    settings.ensure_dirs()
    retagged_services: list[str] = []
    if to_push:
        await log("[3/5] 控制器直拉官方镜像 → SSH 流式推送导入...")
        sudo = sudo_prefix(node.ssh)
        for svc in to_push:
            info = info_map[svc]
            short_id = info.config_digest.replace("sha256:", "")[:12]
            tar_path = settings.cache_images_dir / f"{svc}-{short_id}.tar"
            try:
                t0 = time.monotonic()
                await log(f"  -> 拉取官方镜像 netbirdio/{svc} ({info.version or short_id})...")
                size_bytes = await upstream.pull_official_image_tar(svc, info.manifest_digest, tar_path)
                await log(
                    f"     拉取完成: {size_bytes / 1048576.0:.1f} MB（耗时 {time.monotonic() - t0:.1f}s），开始流式推送..."
                )
                t1 = time.monotonic()
                load_cmd = f"{sudo}docker load" if sudo else "docker load"
                load_res = await ssh.stream_file_to_command(
                    node.ssh,
                    tar_path,
                    load_cmd,
                    timeout=600,
                    on_progress=log,
                )
                if load_res.returncode != 0:
                    raise RuntimeError(
                        f"docker load 失败: {load_res.stderr.strip() or load_res.stdout.strip() or f'exit {load_res.returncode}'}"
                    )
                await log(f"     导入完成（耗时 {time.monotonic() - t1:.1f}s），绑定 latest 标签...")

                loaded_ref = _parse_loaded_image_ref(load_res.stdout)
                tag_candidates = [info.config_digest]
                if loaded_ref and loaded_ref not in tag_candidates:
                    tag_candidates.append(loaded_ref)

                tagged = False
                last_err = ""
                for ref in tag_candidates:
                    rc, _tout, terr = await _run_docker_bash(
                        ssh,
                        node,
                        f"docker tag {shlex.quote(ref)} {shlex.quote(f'netbirdio/{svc}:latest')}",
                        timeout=30,
                    )
                    if rc == 0:
                        tagged = True
                        break
                    last_err = terr.strip() or f"exit {rc}"
                if not tagged:
                    raise RuntimeError(f"标记 netbirdio/{svc}:latest 失败: {last_err}")

                # 清理 crane 按 digest 导出时写入的临时标签
                await _run_docker_bash(
                    ssh,
                    node,
                    f"docker rmi {shlex.quote(f'netbirdio/{svc}:i-was-a-digest')} >/dev/null 2>&1 || true",
                    timeout=30,
                )

                retagged_services.append(svc)
                await log(f"     ✅ netbirdio/{svc}:latest 已更新")
            except Exception as exc:
                await log(f"     ❌ {svc} 更新失败: {exc}")
                await _retag_backups_on_abort(ssh, node, retagged_services, backup_ts, log)
                raise RuntimeError(f"组件 {svc} 推送/导入失败，已保护线上容器未重建: {exc}") from exc
            finally:
                try:
                    tar_path.unlink(missing_ok=True)
                except OSError:
                    pass
    else:
        await log("[3/5] 跳过镜像推送")

    await log("[4/5] 执行 docker compose up -d 并检查健康状态...")
    after_svcs = await _compose_up_and_verify(ssh, node, log)

    await log("[5/5] 升级结果汇总：")
    for svc in selected:
        before_v = current_versions.get(svc) or "未知"
        after_v = after_svcs[svc].get("container_version") or after_svcs[svc].get("image_version") or "未知"
        state = after_svcs[svc].get("container_state", "unknown")
        tag = "跳过" if svc in skipped else ("重建" if svc in recreate_only else "已更新")
        await log(f"  - {svc}: {before_v} → {after_v} [{tag}, {state}]")

    if backup_ts:
        await log(f"💾 旧版备份标签: backup-{backup_ts}")
    await log("🎉 控制中心升级流程完成")

    return {
        "status": "success",
        "updated": to_push,
        "recreated": recreate_only,
        "skipped": skipped,
        "backup_timestamp": backup_ts,
    }


async def _upgrade_registry_proxy(
    ssh: SSHClient,
    node: NodeConfig,
    selected: list[ControlServiceName],
    current_svcs: dict[str, dict[str, Any]],
    current_versions: dict[str, str],
    now_ts: str,
    allow_skew: bool,
    force: bool,
    log: LogFn,
) -> dict[str, Any]:
    assert node.control_center is not None
    cc = node.control_center
    proxy = normalize_registry_proxy(cc.registry_proxy)
    if not proxy:
        raise RuntimeError("未配置有效的 registry_proxy 地址")

    await log(f"[1/5] 通过 Registry 反代 {proxy} 拉取候选镜像...")
    staged: dict[str, dict[str, str]] = {}
    proxy_refs: list[str] = []

    async def _cleanup_proxy_refs() -> None:
        if not proxy_refs:
            return
        script = "\n".join(f"docker rmi {shlex.quote(r)} >/dev/null 2>&1 || true" for r in proxy_refs)
        await _run_docker_bash(ssh, node, script, timeout=60)

    try:
        for svc in selected:
            pref = f"{proxy}/netbirdio/{svc}:latest"
            proxy_refs.append(pref)
            await log(f"  -> 拉取 {pref}")
            rc, p_out, p_err = await _run_docker_bash(
                ssh,
                node,
                f"docker pull {shlex.quote(pref)}",
                timeout=300,
                on_line=None,
            )
            if rc != 0:
                raise RuntimeError(f"拉取 {pref} 失败: {p_err.strip() or p_out.strip() or f'exit {rc}'}")

            insp_script = (
                f"echo ID=$(docker image inspect {shlex.quote(pref)} --format '{{{{.Id}}}}' 2>/dev/null)\n"
                f"echo VER=$(docker image inspect {shlex.quote(pref)} --format '{{{{index .Config.Labels \"org.opencontainers.image.version\"}}}}' 2>/dev/null)"
            )
            irc, i_out, _ierr = await _run_docker_bash(ssh, node, insp_script, timeout=30)
            if irc != 0:
                raise RuntimeError(f"检查镜像 {pref} 失败")
            kv = dict(ln.split("=", 1) for ln in i_out.splitlines() if "=" in ln)
            staged[svc] = {"id": kv.get("ID", "").strip(), "version": kv.get("VER", "").strip()}
            await log(f"     当前 {current_versions.get(svc) or '未知'} -> 候选 {staged[svc]['version'] or '未知'}")

        target_versions = {svc: d["version"] for svc, d in staged.items()}
        ok, skew_msg = check_core_version_skew(target_versions, current_versions, list(selected))
        if not ok:
            if not allow_skew:
                raise RuntimeError(skew_msg)
            await log(f"⚠️ {skew_msg}（已勾选允许版本差异，继续执行）")

        to_apply: list[str] = []
        recreate_only: list[str] = []
        skipped: list[str] = []
        for svc in selected:
            cur = current_svcs[svc]
            cand = staged[svc]
            if not force and cand["id"] and cur.get("image_id") == cand["id"]:
                if cur.get("container_image_id") == cand["id"] and cur.get("container_state") == "running":
                    skipped.append(svc)
                else:
                    recreate_only.append(svc)
            else:
                to_apply.append(svc)

        if not to_apply and not recreate_only:
            await log("✅ 所有选中组件均已是最新版本且运行正常（未打备份）")
            return {
                "status": "success",
                "updated": [],
                "recreated": [],
                "skipped": skipped,
                "backup_timestamp": "",
            }

        backup_ts = ""
        if to_apply:
            await log(f"[2/5] 备份数据与旧镜像（{', '.join(to_apply)}）...")
            backup_script = build_backup_and_prune_script(
                cc.data_dir,
                cc.backup_dir,
                cc.backup_keep,
                now_ts,
                to_apply,
            )
            rc, _out, err = await _run_docker_bash(ssh, node, backup_script, timeout=180, on_line=log)
            if rc != 0:
                raise RuntimeError(f"备份失败，已中止升级: {err.strip() or f'exit {rc}'}")
            backup_ts = now_ts

            await log("[3/5] 绑定官方镜像标签...")
            tag_lines = [
                f"docker tag {shlex.quote(f'{proxy}/netbirdio/{svc}:latest')} {shlex.quote(f'netbirdio/{svc}:latest')}"
                for svc in to_apply
            ]
            rc, _tout, terr = await _run_docker_bash(ssh, node, "set -e\n" + "\n".join(tag_lines), timeout=60)
            if rc != 0:
                await _retag_backups_on_abort(ssh, node, to_apply, backup_ts, log)
                raise RuntimeError(f"绑定 latest 标签失败: {terr.strip() or f'exit {rc}'}")
        else:
            await log(f"[2/5] 镜像无变化，仅需重建容器: {', '.join(recreate_only)}")
            await log("[3/5] 跳过重新打标")
    finally:
        await _cleanup_proxy_refs()

    await log("[4/5] 执行 docker compose up -d 并检查健康状态...")
    after_svcs = await _compose_up_and_verify(ssh, node, log)

    await log("[5/5] 升级结果汇总：")
    for svc in selected:
        before_v = current_versions.get(svc) or "未知"
        after_v = after_svcs[svc].get("container_version") or after_svcs[svc].get("image_version") or "未知"
        state = after_svcs[svc].get("container_state", "unknown")
        tag = "跳过" if svc in skipped else ("重建" if svc in recreate_only else "已更新")
        await log(f"  - {svc}: {before_v} → {after_v} [{tag}, {state}]")
    if backup_ts:
        await log(f"💾 旧版备份标签: backup-{backup_ts}")
    await log("🎉 控制中心升级流程完成")

    return {
        "status": "success",
        "updated": to_apply,
        "recreated": recreate_only,
        "skipped": skipped,
        "backup_timestamp": backup_ts,
    }


async def rollback_control_center(
    ssh: SSHClient,
    node: NodeConfig,
    timestamp: str,
    log: LogFn,
    *,
    restore_data: bool = False,
) -> dict[str, Any]:
    if node.control_center is None:
        raise ValueError(f"节点 {node.id} 未启用 control_center 角色")
    if not TIMESTAMP_RE.match(timestamp):
        raise ValueError("备份时间戳格式无效")

    cc = node.control_center
    await log(f"==== 控制中心回滚：{node.name} → backup-{timestamp}（恢复数据: {'是' if restore_data else '否'}）====")

    svcs_str = " ".join(ALL_CONTROL_SERVICES)
    check_script = f"""
for svc in {svcs_str}; do
  if docker image inspect "netbirdio/$svc:backup-{timestamp}" >/dev/null 2>&1; then
    echo "FOUND=$svc"
  fi
done
if [ -f {shlex.quote(f'{cc.backup_dir}/netbird-data-{timestamp}.tar.gz')} ]; then
  echo "DATA_OK=1"
else
  echo "DATA_OK=0"
fi
""".strip()
    rc, c_out, c_err = await _run_docker_bash(ssh, node, check_script, timeout=30)
    if rc != 0:
        raise RuntimeError(f"检查备份失败: {c_err.strip() or c_out.strip()}")

    found_svcs = [ln.split("=", 1)[1].strip() for ln in c_out.splitlines() if ln.startswith("FOUND=")]
    data_ok = "DATA_OK=1" in c_out.splitlines()
    if not found_svcs:
        raise RuntimeError(f"未找到时间戳为 backup-{timestamp} 的镜像备份")
    if restore_data and not data_ok:
        raise RuntimeError(f"未找到数据备份文件: {cc.backup_dir}/netbird-data-{timestamp}.tar.gz")

    await log(f"找到镜像备份: {', '.join(found_svcs)}")
    retag_script = "set -e\n" + "\n".join(
        f"docker tag {shlex.quote(f'netbirdio/{svc}:backup-{timestamp}')} {shlex.quote(f'netbirdio/{svc}:latest')}"
        for svc in found_svcs
    )
    rc, _out, err = await _run_docker_bash(ssh, node, retag_script, timeout=60)
    if rc != 0:
        raise RuntimeError(f"恢复镜像标签失败: {err.strip()}")

    if restore_data:
        now_ts = datetime.now().strftime("%Y%m%d-%H%M%S")
        backup_file = shlex.quote(f"{cc.backup_dir}/netbird-data-{timestamp}.tar.gz")
        pre_file = shlex.quote(f"{cc.backup_dir}/pre-rollback-{now_ts}.tar.gz")
        q_compose = shlex.quote(cc.compose_dir)
        q_stack = shlex.quote(cc.stack_name)
        q_data = shlex.quote(cc.data_dir)
        restore_script = f"""
set -e
cd {q_compose}
echo "⏹️ 停止 management 容器以安全恢复数据..."
docker compose -p {q_stack} stop management
DATA_PARENT=$(dirname {q_data})
DATA_BASE=$(basename {q_data})
echo "💾 先备份当前数据为: {pre_file}"
tar -czf {pre_file} -C "$DATA_PARENT" "$DATA_BASE"
echo "📦 解压还原备份数据..."
TMP_RESTORE=$(mktemp -d "$DATA_PARENT/.nbtool-restore-XXXXXX")
trap 'rm -rf "$TMP_RESTORE"' EXIT
tar -xzf {backup_file} -C "$TMP_RESTORE"
if [ ! -d "$TMP_RESTORE/$DATA_BASE" ]; then
  echo "❌ 备份归档内未找到目录 $DATA_BASE"
  exit 1
fi
rm -rf {q_data}.prev
mv {q_data} {q_data}.prev
if mv "$TMP_RESTORE/$DATA_BASE" {q_data}; then
  rm -rf {q_data}.prev
  echo "✅ 数据恢复完成"
else
  mv {q_data}.prev {q_data}
  exit 1
fi
""".strip()
        rc, _out, err = await _run_docker_bash(ssh, node, restore_script, timeout=180, on_line=log)
        if rc != 0:
            raise RuntimeError(f"数据恢复失败: {err.strip() or f'exit {rc}'}")

    after_svcs = await _compose_up_and_verify(ssh, node, log)
    await log("回滚后容器状态：")
    for svc in ALL_CONTROL_SERVICES:
        info = after_svcs[svc]
        ver = info.get("container_version") or info.get("image_version") or "未知"
        await log(f"  - {svc}: {ver} [{info['container_state']}]")
    await log("🎉 控制中心回滚完成")

    return {
        "status": "success",
        "timestamp": timestamp,
        "restored_services": found_svcs,
        "restored_data": restore_data,
    }
