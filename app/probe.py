"""Remote node state probing for control center containers and Linux clients."""

from __future__ import annotations

import asyncio
import json
import re
import shlex
from datetime import datetime, timezone
from typing import Any, AsyncGenerator, Awaitable

from app.models import ALL_CONTROL_SERVICES, NodeConfig
from app.ssh import SSHClient, sudo_prefix

BACKUP_TAG_RE = re.compile(r"^netbirdio/([a-z0-9_-]+):backup-(\d{8}-\d{6})$")
BACKUP_FILE_RE = re.compile(r"^netbird-data-(\d{8}-\d{6})\.tar\.gz$")

FAST_PROBE_TIMEOUT = 15
FAST_PROBE_CONNECT_TIMEOUT = 8
FAST_PROBE_CONNECTION_ATTEMPTS = 1
FAST_PROBE_RETRIES = 1
FAST_PROBE_RETRY_DELAY = 0.8

_DOCKER_IMAGE_INSPECT_FMT = (
    "image_id={{.Id}}\n"
    'image_version={{with .Config}}{{with .Labels}}{{index . "org.opencontainers.image.version"}}{{end}}{{end}}\n'
    "image_created={{.Created}}"
)
_DOCKER_CONTAINER_INSPECT_FMT = (
    "container_state={{with .State}}{{.Status}}{{end}}\n"
    "container_image_id={{.Image}}\n"
    'container_version={{with .Config}}{{with .Labels}}{{index . "org.opencontainers.image.version"}}{{end}}{{end}}'
)


def normalize_arch(uname_m: str) -> str:
    raw = (uname_m or "").strip().lower()
    if raw in ("x86_64", "amd64"):
        return "amd64"
    if raw in ("aarch64", "arm64"):
        return "arm64"
    return raw or "unknown"


def _parse_kv_section(lines: list[str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in lines:
        if "=" in line:
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip()
    return out


def build_control_probe_script(backup_dir: str) -> str:
    q_backup = shlex.quote(backup_dir)
    q_img_fmt = shlex.quote(_DOCKER_IMAGE_INSPECT_FMT)
    q_ctr_fmt = shlex.quote(_DOCKER_CONTAINER_INSPECT_FMT)
    svcs = " ".join(ALL_CONTROL_SERVICES)
    return f"""
set +e
for svc in {svcs}; do
  echo "===SVC:$svc==="
  img="netbirdio/$svc:latest"
  cname="netbird-$svc"
  echo "container_name=$cname"
  docker image inspect "$img" --format {q_img_fmt} 2>/dev/null || true
  docker inspect "$cname" --format {q_ctr_fmt} 2>/dev/null || true
done
echo "===BACKUPS_IMG==="
docker images --format '{{{{.Repository}}}}:{{{{.Tag}}}}' 2>/dev/null | grep -E '^netbirdio/(management|dashboard|signal|relay):backup-[0-9]{{8}}-[0-9]{{6}}$' || true
echo "===BACKUPS_DATA==="
if [ -d {q_backup} ]; then
  find {q_backup} -maxdepth 1 -type f -name 'netbird-data-*.tar.gz' -printf '%f|%s\n' 2>/dev/null | sort -r || true
fi
echo "===END==="
""".strip()


def parse_control_probe_output(stdout: str) -> dict[str, Any]:
    sections: dict[str, list[str]] = {}
    current = ""
    for raw in stdout.splitlines():
        line = raw.strip()
        if line.startswith("===") and line.endswith("==="):
            current = line.strip("=")
            sections.setdefault(current, [])
            continue
        if current:
            sections[current].append(line)

    services: dict[str, dict[str, Any]] = {}
    for svc in ALL_CONTROL_SERVICES:
        kv = _parse_kv_section(sections.get(f"SVC:{svc}", []))
        services[svc] = {
            "service": svc,
            "image_id": kv.get("image_id", ""),
            "image_version": kv.get("image_version", ""),
            "image_created": kv.get("image_created", ""),
            "container_name": kv.get("container_name", f"netbird-{svc}"),
            "container_state": kv.get("container_state", "missing") or "missing",
            "container_image_id": kv.get("container_image_id", ""),
            "container_version": kv.get("container_version", ""),
        }

    backups_map: dict[str, dict[str, Any]] = {}
    for line in sections.get("BACKUPS_IMG", []):
        m = BACKUP_TAG_RE.match(line)
        if not m:
            continue
        svc, ts = m.group(1), m.group(2)
        entry = backups_map.setdefault(
            ts,
            {"timestamp": ts, "services": [], "data_file": "", "data_size": 0},
        )
        if svc not in entry["services"]:
            entry["services"].append(svc)

    for line in sections.get("BACKUPS_DATA", []):
        if "|" not in line:
            continue
        fname, size_str = line.split("|", 1)
        m = BACKUP_FILE_RE.match(fname.strip())
        if not m:
            continue
        ts = m.group(1)
        try:
            size = int(size_str.strip())
        except ValueError:
            size = 0
        entry = backups_map.setdefault(
            ts,
            {"timestamp": ts, "services": [], "data_file": "", "data_size": 0},
        )
        entry["data_file"] = fname.strip()
        entry["data_size"] = size

    backups = sorted(backups_map.values(), key=lambda b: b["timestamp"], reverse=True)
    for b in backups:
        b["services"].sort()

    return {"services": services, "backups": backups}


def build_client_probe_script(sudo_cmd: str) -> str:
    return f"""
set +e
echo "===META==="
echo "arch=$(uname -m 2>/dev/null)"
if [ -r /etc/os-release ]; then
  os_id=$(grep -E '^ID=' /etc/os-release | head -1 | cut -d= -f2 | tr -d '"')
  os_pretty=$(grep -E '^PRETTY_NAME=' /etc/os-release | head -1 | cut -d= -f2- | tr -d '"')
  echo "os_id=$os_id"
  echo "os_pretty=$os_pretty"
fi
command -v apt-get >/dev/null 2>&1 && echo "has_apt_cmd=1" || echo "has_apt_cmd=0"
command -v dpkg >/dev/null 2>&1 && echo "has_dpkg=1" || echo "has_dpkg=0"
nb_src=$(ls -1 /etc/apt/sources.list.d/*netbird*.list /etc/apt/sources.list.d/*netbird*.sources 2>/dev/null | head -1)
echo "netbird_source=$nb_src"
command -v systemd-run >/dev/null 2>&1 && echo "has_systemd_run=1" || echo "has_systemd_run=0"
echo "service_active=$(systemctl is-active netbird 2>/dev/null || echo unknown)"
cli_ver=$(netbird version 2>/dev/null | head -1 | tr -d '[:space:]')
echo "cli_version=$cli_ver"
echo "===STATUS_JSON==="
{sudo_cmd}netbird status --json 2>/dev/null || true
echo ""
echo "===END==="
""".strip()


def parse_client_probe_output(stdout: str) -> dict[str, Any]:
    sections: dict[str, list[str]] = {}
    current = ""
    for raw in stdout.splitlines():
        s = raw.strip()
        if s.startswith("===") and s.endswith("==="):
            current = s.strip("=")
            sections.setdefault(current, [])
            continue
        if current:
            sections[current].append(raw)

    meta = _parse_kv_section([ln.strip() for ln in sections.get("META", [])])
    status_raw = "\n".join(sections.get("STATUS_JSON", [])).strip()

    daemon_version = ""
    mgmt_connected: bool | None = None
    signal_connected: bool | None = None
    fqdn = ""
    netbird_ip = ""

    if status_raw:
        start = status_raw.find("{")
        end = status_raw.rfind("}")
        if start >= 0 and end > start:
            try:
                parsed = json.loads(status_raw[start : end + 1])
                daemon_version = str(parsed.get("daemonVersion") or "").strip()
                mgmt = parsed.get("management")
                if isinstance(mgmt, dict):
                    mgmt_connected = bool(mgmt.get("connected"))
                sig = parsed.get("signal")
                if isinstance(sig, dict):
                    signal_connected = bool(sig.get("connected"))
                fqdn = str(parsed.get("fqdn") or "").strip()
                netbird_ip = str(parsed.get("netbirdIp") or "").strip()
            except json.JSONDecodeError:
                pass

    has_apt_cmd = meta.get("has_apt_cmd") == "1"
    has_dpkg = meta.get("has_dpkg") == "1"
    netbird_source = meta.get("netbird_source", "")
    cli_version = meta.get("cli_version", "")

    return {
        "arch": normalize_arch(meta.get("arch", "")),
        "raw_arch": meta.get("arch", ""),
        "os_id": meta.get("os_id", ""),
        "os_pretty": meta.get("os_pretty", ""),
        "has_apt": bool(has_apt_cmd and netbird_source),
        "has_dpkg": has_dpkg,
        "netbird_source": netbird_source,
        "has_systemd_run": meta.get("has_systemd_run") == "1",
        "service_active": meta.get("service_active", "unknown") or "unknown",
        "cli_version": cli_version,
        "daemon_version": daemon_version,
        "version_mismatch": bool(cli_version and daemon_version and cli_version != daemon_version),
        "management_connected": mgmt_connected,
        "signal_connected": signal_connected,
        "fqdn": fqdn,
        "netbird_ip": netbird_ip,
    }


async def probe_control_center(
    ssh: SSHClient,
    node: NodeConfig,
    *,
    fast: bool = False,
) -> dict[str, Any]:
    assert node.control_center is not None
    sudo = sudo_prefix(node.ssh)
    script = build_control_probe_script(node.control_center.backup_dir)
    cmd = f"{sudo}bash -s" if sudo else "bash -s"
    if fast:
        res = await ssh.run_command(
            node.ssh,
            cmd,
            stdin_bytes=script.encode("utf-8"),
            timeout=FAST_PROBE_TIMEOUT,
            retries=FAST_PROBE_RETRIES,
            connect_timeout=FAST_PROBE_CONNECT_TIMEOUT,
            connection_attempts=FAST_PROBE_CONNECTION_ATTEMPTS,
            retry_delay=FAST_PROBE_RETRY_DELAY,
        )
    else:
        res = await ssh.run_command(
            node.ssh,
            cmd,
            stdin_bytes=script.encode("utf-8"),
            timeout=45,
            retries=2,
        )
    if res.returncode != 0:
        err = res.stderr.strip() or res.stdout.strip() or f"exit {res.returncode}"
        raise RuntimeError(err)
    return parse_control_probe_output(res.stdout)


async def probe_client(
    ssh: SSHClient,
    node: NodeConfig,
    *,
    fast: bool = False,
) -> dict[str, Any]:
    sudo = sudo_prefix(node.ssh)
    script = build_client_probe_script(sudo)
    if fast:
        res = await ssh.run_command(
            node.ssh,
            "bash -s",
            stdin_bytes=script.encode("utf-8"),
            timeout=FAST_PROBE_TIMEOUT,
            retries=FAST_PROBE_RETRIES,
            connect_timeout=FAST_PROBE_CONNECT_TIMEOUT,
            connection_attempts=FAST_PROBE_CONNECTION_ATTEMPTS,
            retry_delay=FAST_PROBE_RETRY_DELAY,
        )
    else:
        res = await ssh.run_command(
            node.ssh,
            "bash -s",
            stdin_bytes=script.encode("utf-8"),
            timeout=45,
            retries=2,
        )
    if res.returncode != 0:
        err = res.stderr.strip() or res.stdout.strip() or f"exit {res.returncode}"
        raise RuntimeError(err)
    return parse_client_probe_output(res.stdout)


async def probe_node(ssh: SSHClient, node: NodeConfig) -> dict[str, Any]:
    result: dict[str, Any] = {
        "node_id": node.id,
        "name": node.name,
        "roles": list(node.roles),
        "online": False,
        "error": "",
        "control_center": None,
        "client": None,
    }
    tasks: list[tuple[str, str, Awaitable[dict[str, Any]]]] = []
    if "control_center" in node.roles and node.control_center is not None:
        tasks.append(("control_center", "控制中心探测失败", probe_control_center(ssh, node, fast=True)))
    if "client" in node.roles and node.client is not None:
        tasks.append(("client", "客户端探测失败", probe_client(ssh, node, fast=True)))

    errors: list[str] = []
    if tasks:
        outcomes = await asyncio.gather(*(coro for _, _, coro in tasks), return_exceptions=True)
        for (field, err_label, _), outcome in zip(tasks, outcomes):
            if isinstance(outcome, BaseException):
                errors.append(f"{err_label}: {outcome}")
            else:
                result[field] = outcome
                result["online"] = True
    if errors:
        result["error"] = "；".join(errors)
    result["probed_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    return result


async def probe_all_nodes(ssh: SSHClient, nodes: list[NodeConfig]) -> dict[str, dict[str, Any]]:
    if not nodes:
        return {}
    probes = await asyncio.gather(*(probe_node(ssh, node) for node in nodes))
    return {p["node_id"]: p for p in probes}


async def stream_probe_nodes(ssh: SSHClient, nodes: list[NodeConfig]) -> AsyncGenerator[dict[str, Any], None]:
    if not nodes:
        return
    tasks = [asyncio.create_task(probe_node(ssh, node)) for node in nodes]
    try:
        for fut in asyncio.as_completed(tasks):
            yield await fut
    finally:
        pending = [t for t in tasks if not t.done()]
        for t in pending:
            t.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
