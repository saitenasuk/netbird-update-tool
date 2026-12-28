"""Zero-Agent NetBird Linux client upgrade/rollback engine with detached SSH survival."""

from __future__ import annotations

import asyncio
import shlex
import tempfile
from pathlib import Path
from typing import Any, Awaitable, Callable, Optional

from app.models import NodeConfig
from app.probe import probe_client
from app.ssh import SSHClient, sudo_prefix
from app.upstream import UpstreamClient, normalize_version

LogFn = Callable[[str], Awaitable[None]]


def build_client_install_script(
    *,
    job_id: str,
    mode: str,
    target_version: str,
    log_file: str,
    rc_file: str,
    pkg_path: str = "",
    netbird_source: str = "",
) -> str:
    """Generate a self-contained bash script executed on the target Linux host."""
    q_log = shlex.quote(log_file)
    q_rc = shlex.quote(rc_file)
    q_pkg = shlex.quote(pkg_path)
    q_ver = shlex.quote(normalize_version(target_version))
    q_src = shlex.quote(netbird_source)

    if mode == "deb_file":
        install_block = f"""
log "使用离线 .deb 安装/切换至目标版本 {target_version}"
export DEBIAN_FRONTEND=noninteractive
dpkg -i --force-confold {q_pkg}
DPKG_RC=$?
if [ "$DPKG_RC" -ne 0 ]; then
  log "⚠️ dpkg 返回 $DPKG_RC，尝试修复依赖"
  apt-get install -f -y
fi
""".strip()
    elif mode == "apt_direct":
        if netbird_source.endswith(".list"):
            update_cmd = (
                f'apt-get update -o Dir::Etc::sourcelist={q_src} '
                f'-o Dir::Etc::sourceparts="-" -o APT::Get::List-Cleanup="0"'
            )
        else:
            update_cmd = "apt-get update"
        install_block = f"""
log "刷新 NetBird APT 源并安装 netbird={target_version}"
export DEBIAN_FRONTEND=noninteractive
{update_cmd}
apt-get install -y --allow-downgrades "netbird="{q_ver}
""".strip()
    elif mode == "tarball_file":
        install_block = f"""
log "使用离线 tar.gz 安装二进制（目标版本 {target_version}）"
TMP_EXTRACT=$(mktemp -d /tmp/nbtool-extract-XXXXXX)
tar -xzf {q_pkg} -C "$TMP_EXTRACT"
BIN_SRC=$(find "$TMP_EXTRACT" -type f -name netbird | head -1)
if [ -z "$BIN_SRC" ]; then
  log "❌ tar.gz 内未找到 netbird 可执行文件"
  rm -rf "$TMP_EXTRACT"
  exit 1
fi
TARGET_BIN=$(command -v netbird || echo /usr/bin/netbird)
cp "$BIN_SRC" "${{TARGET_BIN}}.new"
chmod 755 "${{TARGET_BIN}}.new"
mv -f "${{TARGET_BIN}}.new" "$TARGET_BIN"
rm -rf "$TMP_EXTRACT"
""".strip()
    elif mode == "install_script":
        install_block = """
log "下载官方 install.sh 并执行升级"
TMP_SH=$(mktemp /tmp/nbtool-install-XXXXXX.sh)
if ! curl -fsSL --retry 3 --connect-timeout 15 --max-time 120 https://pkgs.netbird.io/install.sh -o "$TMP_SH" || [ ! -s "$TMP_SH" ]; then
  log "❌ 下载 install.sh 失败"
  rm -f "$TMP_SH"
  exit 1
fi
sh "$TMP_SH" --update
INST_RC=$?
rm -f "$TMP_SH"
if [ "$INST_RC" -ne 0 ]; then
  exit "$INST_RC"
fi
""".strip()
    else:
        raise ValueError(f"不支持的安装模式: {mode}")

    cleanup_pkg = f'rm -f {q_pkg}' if pkg_path else ":"

    return f"""#!/bin/bash
umask 022
exec >>{q_log} 2>&1

RC=1
finish() {{
  {cleanup_pkg}
  echo "$RC" > {q_rc}
}}
trap finish EXIT

log() {{ echo "[$(date '+%F %T')] $*"; }}

log "开始 NetBird 客户端任务（job={job_id}, mode={mode}, target={target_version}）"
BEFORE=$(netbird version 2>/dev/null | head -1 | tr -d '[:space:]' || echo "未安装")
log "变更前 CLI 版本: $BEFORE"

log "停止 netbird 服务..."
systemctl stop netbird || log "  服务此前未运行，继续"

(
  set -e
  {install_block}
)
INSTALL_RC=$?

if [ "$INSTALL_RC" -ne 0 ]; then
  log "❌ 安装失败（exit $INSTALL_RC），尝试恢复原有 netbird 服务"
  systemctl start netbird || true
  RC=$INSTALL_RC
  exit "$RC"
fi

log "安装步骤完成，核对 CLI 与守护进程版本..."
CLI_VER=$(netbird version 2>/dev/null | head -1 | tr -d '[:space:]' || true)
DAEMON_VER=$(netbird status --json 2>/dev/null | grep -o '"daemonVersion"[[:space:]]*:[[:space:]]*"[^"]*"' | head -1 | sed -E 's/.*"([^"]*)"$/\\1/' || true)
SVC_ACTIVE=$(systemctl is-active netbird 2>/dev/null || echo inactive)

if [ "$SVC_ACTIVE" = "active" ] && [ -n "$DAEMON_VER" ] && [ "$DAEMON_VER" = "$CLI_VER" ]; then
  log "守护进程已在运行且版本一致（$DAEMON_VER），跳过二次重启"
else
  log "重启 netbird 以加载目标二进制（active=$SVC_ACTIVE daemon=${{DAEMON_VER:-无}} cli=${{CLI_VER:-无}}）"
  if ! systemctl restart netbird; then
    log "❌ 重启 netbird 失败"
    RC=1
    exit 1
  fi
fi

sleep 5
SVC_ACTIVE=$(systemctl is-active netbird 2>/dev/null || echo unknown)
AFTER=$(netbird version 2>/dev/null | head -1 | tr -d '[:space:]' || echo "未知")
log "服务状态: $SVC_ACTIVE"
systemctl --no-pager --full status netbird | head -5 || true
log "版本变更: $BEFORE → $AFTER"

if [ "$SVC_ACTIVE" != "active" ]; then
  log "❌ netbird 服务未处于 active 状态"
  RC=1
  exit 1
fi

log "🎉 客户端任务完成"
RC=0
exit 0
"""


def _choose_install_mode(
    download_mode: str,
    install_mode: str,
    has_apt: bool,
    has_dpkg: bool,
) -> str:
    if download_mode == "relay_push":
        if install_mode == "script":
            return "tarball_file"
        if install_mode == "apt" or (install_mode == "auto" and has_dpkg):
            return "deb_file"
        return "tarball_file"
    # direct
    if install_mode == "script":
        return "install_script"
    if install_mode == "apt" or (install_mode == "auto" and has_apt):
        return "apt_direct"
    return "install_script"


async def upgrade_client(
    ssh: SSHClient,
    upstream: UpstreamClient,
    node: NodeConfig,
    job_id: str,
    log: LogFn,
    *,
    target_version: Optional[str] = None,
    force: bool = False,
) -> dict[str, Any]:
    if node.client is None:
        raise ValueError(f"节点 {node.id} 未启用 client 角色")
    cc = node.client
    sudo = sudo_prefix(node.ssh)

    await log(f"==== 客户端操作：{node.name}（{node.ssh.host}）====")
    info = await probe_client(ssh, node)
    arch = info["arch"]
    before_cli = info["cli_version"] or "未安装"
    before_daemon = info["daemon_version"] or "未知"
    await log(
        f"探测结果: arch={arch} os={info['os_pretty'] or info['os_id']} "
        f"cli={before_cli} daemon={before_daemon} service={info['service_active']} "
        f"download={cc.download_mode}"
    )

    if arch not in ("amd64", "arm64"):
        raise RuntimeError(f"暂不支持自动更新此架构: {arch}")

    # 决定目标版本
    resolved_target = normalize_version(target_version or "")
    if not resolved_target:
        if info["has_apt"] or cc.download_mode == "relay_push":
            entries = await upstream.fetch_apt_packages(arch)
            if not entries:
                raise RuntimeError(f"未能从官方 APT 源获取 {arch} 最新版本")
            resolved_target = entries[0].version
        else:
            rel = await upstream.fetch_github_release("netbirdio/netbird")
            resolved_target = rel["version"]
            if not resolved_target:
                raise RuntimeError(f"未能获取 GitHub 最新版本: {rel['error']}")

    await log(f"目标版本: {resolved_target}")

    if (
        not force
        and info["cli_version"] == resolved_target
        and info["daemon_version"] == resolved_target
        and info["service_active"] == "active"
    ):
        await log(f"✅ 客户端已是目标版本 {resolved_target} 且守护进程运行正常，跳过（零断网）")
        return {
            "status": "skipped",
            "node_id": node.id,
            "before": before_cli,
            "after": resolved_target,
        }

    mode = _choose_install_mode(cc.download_mode, cc.install_mode, info["has_apt"], info["has_dpkg"])
    if mode == "deb_file" and not info["has_dpkg"]:
        raise RuntimeError("目标机未安装 dpkg，无法使用离线 .deb 模式")
    if mode == "apt_direct" and not info["has_apt"]:
        await log("⚠️ 目标机未检测到官方 netbird APT 源，回退为官方 install.sh 模式")
        mode = "install_script"

    remote_pkg = ""
    if mode in ("deb_file", "tarball_file"):
        if mode == "deb_file":
            local_pkg, entry = await upstream.ensure_deb_cached(arch, resolved_target, on_log=log)
            expected_sha = entry.sha256
            remote_pkg = f"/tmp/nbtool-{job_id}.deb"
        else:
            local_pkg, expected_sha = await upstream.ensure_tarball_cached(arch, resolved_target, on_log=log)
            remote_pkg = f"/tmp/nbtool-{job_id}.tar.gz"

        await log(f"上传离线包至目标机 {remote_pkg}...")
        await ssh.upload_file(node.ssh, local_pkg, remote_pkg, mode="0644", timeout=300, on_progress=log)
        if expected_sha:
            v_res = await ssh.run_command(
                node.ssh,
                f"sha256sum {shlex.quote(remote_pkg)} | awk '{{print $1}}'",
                timeout=30,
            )
            remote_sha = v_res.stdout.strip().lower()
            if v_res.returncode != 0 or remote_sha != expected_sha:
                await ssh.run_command(node.ssh, f"rm -f {shlex.quote(remote_pkg)}", timeout=15)
                raise RuntimeError(f"远端安装包 SHA256 校验失败: 期望 {expected_sha}，实际 {remote_sha}")
            await log("远端 SHA256 校验通过")

    remote_script = f"/tmp/nbtool-run-{job_id}.sh"
    remote_log = f"/tmp/nbtool-job-{job_id}.log"
    remote_rc = f"/tmp/nbtool-job-{job_id}.rc"

    script_text = build_client_install_script(
        job_id=job_id,
        mode=mode,
        target_version=resolved_target,
        log_file=remote_log,
        rc_file=remote_rc,
        pkg_path=remote_pkg,
        netbird_source=info.get("netbird_source", ""),
    )

    with tempfile.NamedTemporaryFile("w", encoding="utf-8", suffix=".sh", delete=False) as tf:
        tf.write(script_text)
        local_script = Path(tf.name)
    try:
        await ssh.upload_file(node.ssh, local_script, remote_script, mode="0700", timeout=30)
    finally:
        local_script.unlink(missing_ok=True)

    # 启动脚本（默认脱离 SSH，防止 NetBird 重启闪断杀掉升级进程）
    if cc.detach:
        unit_name = f"nbtool-{job_id[-12:]}"
        if info.get("has_systemd_run"):
            launch_cmd = (
                f"rm -f {shlex.quote(remote_log)} {shlex.quote(remote_rc)} && "
                f"{sudo}systemd-run --unit={shlex.quote(unit_name)} --collect /bin/bash {shlex.quote(remote_script)}"
            )
            await log(f"以 systemd-run 脱离会话启动（unit={unit_name}）...")
        else:
            launch_cmd = (
                f"rm -f {shlex.quote(remote_log)} {shlex.quote(remote_rc)} && "
                f"{sudo}nohup setsid /bin/bash {shlex.quote(remote_script)} </dev/null >/dev/null 2>&1 &"
            )
            await log("以 nohup setsid 脱离会话启动...")
    else:
        launch_cmd = (
            f"rm -f {shlex.quote(remote_log)} {shlex.quote(remote_rc)} && "
            f"{sudo}/bin/bash {shlex.quote(remote_script)}"
        )

    l_res = await ssh.run_command(node.ssh, launch_cmd, timeout=30 if cc.detach else 300)
    if cc.detach and l_res.returncode != 0:
        raise RuntimeError(f"启动远端升级脚本失败: {l_res.stderr.strip() or l_res.stdout.strip()}")

    # 轮询增量日志并等待 .rc 完成标记（容忍 SSH 短暂闪断重连）
    offset = 0
    final_rc: Optional[int] = None
    disconnect_since: Optional[float] = None
    deadline = asyncio.get_running_loop().time() + 420.0
    loop = asyncio.get_running_loop()

    try:
        while loop.time() < deadline:
            poll_cmd = (
                f"if [ -f {shlex.quote(remote_log)} ]; then "
                f"  tail -c +{offset + 1} {shlex.quote(remote_log)}; "
                f"fi; "
                f"printf '\\n__NB_RC__='; "
                f"if [ -f {shlex.quote(remote_rc)} ]; then cat {shlex.quote(remote_rc)}; fi"
            )
            try:
                p_res = await ssh.run_command(node.ssh, poll_cmd, timeout=20)
            except Exception as exc:
                if disconnect_since is None:
                    disconnect_since = loop.time()
                    await log(f"⚠️ SSH 暂失联（可能是 NetBird 重启所致），持续重连中: {exc}")
                if loop.time() - disconnect_since > 90.0:
                    raise RuntimeError("SSH 断开超过 90 秒未能恢复，请稍后手动探测节点状态") from exc
                await asyncio.sleep(3.0)
                continue

            if p_res.returncode != 0:
                if disconnect_since is None:
                    disconnect_since = loop.time()
                    await log(f"⚠️ SSH 暂未连通，重连中（exit {p_res.returncode}）...")
                if loop.time() - disconnect_since > 90.0:
                    raise RuntimeError(f"SSH 重连超过 90 秒仍失败: {p_res.stderr.strip()}")
                await asyncio.sleep(3.0)
                continue

            if disconnect_since is not None:
                await log("✅ SSH 连接已恢复，继续接收日志")
                disconnect_since = None

            marker = "\n__NB_RC__="
            stdout = p_res.stdout
            if marker in stdout:
                chunk, rc_part = stdout.rsplit(marker, 1)
            else:
                chunk, rc_part = stdout, ""

            if chunk:
                offset += len(chunk.encode("utf-8"))
                for line in chunk.splitlines():
                    if line:
                        await log(f"  {line}")

            rc_str = rc_part.strip()
            if rc_str.isdigit():
                final_rc = int(rc_str)
                break

            await asyncio.sleep(2.0)

        if final_rc is None:
            raise RuntimeError("等待远端客户端升级脚本完成超时")
        if final_rc != 0:
            raise RuntimeError(f"客户端升级脚本返回非零退出码: {final_rc}")
    finally:
        cleanup_cmd = (
            f"{sudo}rm -f {shlex.quote(remote_script)} {shlex.quote(remote_log)} "
            f"{shlex.quote(remote_rc)} {shlex.quote(remote_pkg or '/nonexistent')}"
        )
        try:
            await ssh.run_command(node.ssh, cleanup_cmd, timeout=15)
        except Exception:
            pass

    after_info = await probe_client(ssh, node)
    after_ver = after_info["cli_version"] or "未知"
    await log(
        f"✅ 核验通过: {before_cli} → {after_ver} "
        f"(daemon={after_info['daemon_version'] or '未知'}, service={after_info['service_active']})"
    )
    return {
        "status": "success",
        "node_id": node.id,
        "before": before_cli,
        "after": after_ver,
        "daemon_version": after_info["daemon_version"],
    }
