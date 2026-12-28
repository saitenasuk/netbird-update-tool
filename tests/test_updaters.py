from __future__ import annotations

from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest

from app.config import Settings
from app.models import NodeConfig
from app.ssh import SSHResult
from app.updater_client import _choose_install_mode, build_client_install_script
from app.updater_control import (
    _upgrade_controller_push,
    build_backup_and_prune_script,
    check_core_version_skew,
)
from app.upstream import OfficialImageInfo


def test_check_core_version_skew() -> None:
    ok, msg = check_core_version_skew(
        target_versions={"management": "0.86.1", "signal": "0.86.1", "relay": "0.86.1", "dashboard": "v2.105.0"},
        current_versions={"management": "0.86.0", "signal": "0.86.0", "relay": "0.86.0"},
        selected_services=["management", "signal", "relay", "dashboard"],
    )
    assert ok is True
    assert msg == ""

    ok, msg = check_core_version_skew(
        target_versions={"management": "0.86.1", "signal": "0.86.0", "relay": "0.86.1"},
        current_versions={"management": "0.86.0", "signal": "0.86.0", "relay": "0.86.0"},
        selected_services=["management", "signal", "relay"],
    )
    assert ok is False
    assert "防撕裂" in msg

    # Partial update of management only against older signal should trigger skew guard
    ok, msg = check_core_version_skew(
        target_versions={"management": "0.86.1"},
        current_versions={"management": "0.86.0", "signal": "0.86.0", "relay": "0.86.0"},
        selected_services=["management"],
    )
    assert ok is False


def test_backup_and_prune_script_contains_retention() -> None:
    script = build_backup_and_prune_script(
        "/opt/netbird/management",
        "/opt/netbird/backups",
        7,
        "20261228-190000",
        ["management", "relay"],
    )
    assert "netbird-data-20261228-190000.tar.gz" in script
    assert "du -h" not in script
    assert "ls -lh" in script
    assert "tail -n +8" in script
    assert "backup-20261228-190000" in script
    assert "netbirdio/$svc:$old_tag" in script


def test_choose_install_mode() -> None:
    assert _choose_install_mode("relay_push", "auto", has_apt=True, has_dpkg=True) == "deb_file"
    assert _choose_install_mode("relay_push", "auto", has_apt=False, has_dpkg=False) == "tarball_file"
    assert _choose_install_mode("direct", "auto", has_apt=True, has_dpkg=True) == "apt_direct"
    assert _choose_install_mode("direct", "auto", has_apt=False, has_dpkg=False) == "install_script"


def test_build_client_install_script_modes() -> None:
    deb_sh = build_client_install_script(
        job_id="j1",
        mode="deb_file",
        target_version="0.86.1",
        log_file="/tmp/nbtool-job-j1.log",
        rc_file="/tmp/nbtool-job-j1.rc",
        pkg_path="/tmp/nbtool-j1.deb",
    )
    assert "dpkg -i --force-confold /tmp/nbtool-j1.deb" in deb_sh
    assert "systemctl start netbird || true" in deb_sh
    assert "daemonVersion" in deb_sh

    apt_sh = build_client_install_script(
        job_id="j2",
        mode="apt_direct",
        target_version="0.86.1",
        log_file="/tmp/nbtool-job-j2.log",
        rc_file="/tmp/nbtool-job-j2.rc",
        netbird_source="/etc/apt/sources.list.d/netbird.list",
    )
    assert "Dir::Etc::sourcelist=/etc/apt/sources.list.d/netbird.list" in apt_sh
    assert "--allow-downgrades" in apt_sh
    assert "netbird=0.86.1" in apt_sh


@pytest.mark.asyncio
async def test_upgrade_controller_push_uses_docker_load_and_cleans_temp_tag(tmp_path: Path) -> None:
    cfg = Settings(bind="127.0.0.1", port=8770, password="", data_dir=tmp_path, github_token="")
    node = NodeConfig(
        id="nb-console",
        name="控制中心示例",
        ssh={"host": "127.0.0.1", "port": 22, "user": "root", "key_name": "nbtool-ed25519"},
        roles=["control_center"],
    )

    remote_cmds: list[str] = []
    stream_cmds: list[str] = []

    class FakeSSH:
        async def run_command(self, ssh_cfg, cmd, *, stdin_bytes=None, timeout=60, on_line=None, check=False):
            script = stdin_bytes.decode("utf-8") if stdin_bytes else cmd
            remote_cmds.append(script)
            return SSHResult(0, "", "")

        async def stream_file_to_command(self, ssh_cfg, local_path: Path, remote_cmd: str, *, timeout=600, on_progress=None):
            stream_cmds.append(remote_cmd)
            assert local_path.exists()
            assert local_path.suffix == ".tar"
            return SSHResult(0, "Loaded image: index.docker.io/netbirdio/management:i-was-a-digest\n", "")

    class FakeUpstream:
        async def inspect_official_image(self, service: str, platform: str):
            return OfficialImageInfo(
                service=service,
                platform=platform,
                manifest_digest=f"sha256:manifest-{service}",
                config_digest=f"sha256:cfg-{service}-1234567890",
                version="0.86.1",
                created="2026-12-28T00:00:00Z",
            )

        async def pull_official_image_tar(self, service: str, manifest_digest: str, dest_tar_path: Path, *, timeout=600):
            dest_tar_path.parent.mkdir(parents=True, exist_ok=True)
            dest_tar_path.write_bytes(b"tar" * 1000)
            return dest_tar_path.stat().st_size

    current_svcs = {
        "management": {
            "service": "management",
            "image_id": "sha256:old-mgmt",
            "container_image_id": "sha256:old-mgmt",
            "container_state": "running",
            "container_version": "0.86.0",
            "image_version": "0.86.0",
        },
        "signal": {
            "service": "signal",
            "image_id": "sha256:cfg-signal-1234567890",
            "container_image_id": "sha256:cfg-signal-1234567890",
            "container_state": "running",
            "container_version": "0.86.1",
            "image_version": "0.86.1",
        },
        "relay": {
            "service": "relay",
            "image_id": "sha256:cfg-relay-1234567890",
            "container_image_id": "sha256:cfg-relay-1234567890",
            "container_state": "running",
            "container_version": "0.86.1",
            "image_version": "0.86.1",
        },
        "dashboard": {
            "service": "dashboard",
            "image_id": "sha256:cfg-dashboard-1234567890",
            "container_image_id": "sha256:cfg-dashboard-1234567890",
            "container_state": "running",
            "container_version": "v2.104.0",
            "image_version": "v2.104.0",
        },
    }
    current_versions = {k: v["container_version"] for k, v in current_svcs.items()}
    logs: list[str] = []

    async def log(msg: str) -> None:
        logs.append(msg)

    with patch("app.updater_control._compose_up_and_verify", new=AsyncMock(return_value=current_svcs)):
        res = await _upgrade_controller_push(
            cfg,
            FakeSSH(),
            FakeUpstream(),
            node,
            ["management"],
            current_svcs,
            current_versions,
            "20261228-193500",
            False,
            False,
            log,
        )

    assert res["updated"] == ["management"]
    assert stream_cmds == ["docker load"]
    assert all("zstd" not in c for c in stream_cmds)
    assert any("docker tag sha256:cfg-management-1234567890 netbirdio/management:latest" in c for c in remote_cmds)
    assert any("docker rmi netbirdio/management:i-was-a-digest" in c for c in remote_cmds)
    assert list(cfg.cache_images_dir.glob("*.tar")) == []


@pytest.mark.asyncio
async def test_ssh_run_command_retries_on_exit_255(tmp_path: Path) -> None:
    from app.models import SSHConfig
    from app.ssh import SSHClient, SSHResult
    from app.store import Store

    cfg = Settings(bind="127.0.0.1", port=8770, password="", data_dir=tmp_path, github_token="")
    store = Store(cfg)
    ssh = SSHClient(store)
    ssh_cfg = SSHConfig(host="127.0.0.1", port=22, user="root", key_name="nbtool-ed25519")

    calls = 0

    async def fake_once(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls < 3:
            return SSHResult(255, "", "Connection timed out during banner exchange")
        return SSHResult(0, "OK", "")

    with patch.object(ssh, "_run_command_once", side_effect=fake_once), patch(
        "app.ssh.asyncio.sleep", new=AsyncMock()
    ):
        res = await ssh.run_command(ssh_cfg, "echo OK", timeout=45, retries=2)

    assert calls == 3
    assert res.returncode == 0
    assert res.stdout == "OK"


@pytest.mark.asyncio
async def test_ssh_base_args_and_fast_fail_on_permanent_error(tmp_path: Path) -> None:
    from app.models import SSHConfig
    from app.ssh import SSHClient, SSHResult
    from app.store import Store

    cfg = Settings(bind="127.0.0.1", port=8770, password="", data_dir=tmp_path, github_token="")
    store = Store(cfg)
    key_file = store.key_path("nbtool-ed25519")
    key_file.parent.mkdir(parents=True, exist_ok=True)
    key_file.write_text("dummy-key", encoding="utf-8")

    ssh = SSHClient(store)
    ssh_cfg = SSHConfig(host="127.0.0.1", port=22, user="root", key_name="nbtool-ed25519")
    args = ssh._base_args(ssh_cfg, no_stdin=True, connect_timeout=8, connection_attempts=1)
    assert "ConnectTimeout=8" in args
    assert "ConnectionAttempts=1" in args

    calls = 0

    async def fake_once(*args, **kwargs):
        nonlocal calls
        calls += 1
        return SSHResult(255, "", "Permission denied (publickey).")

    with patch.object(ssh, "_run_command_once", side_effect=fake_once), patch(
        "app.ssh.asyncio.sleep", new=AsyncMock()
    ):
        res = await ssh.run_command(
            ssh_cfg,
            "echo OK",
            timeout=15,
            retries=2,
            connect_timeout=8,
            connection_attempts=1,
            retry_delay=0.1,
        )

    assert calls == 1
    assert res.returncode == 255


@pytest.mark.asyncio
async def test_probe_node_runs_dual_role_concurrently_with_fast_profile() -> None:
    import asyncio
    import app.probe as probe_mod

    node = NodeConfig(
        id="dual-node",
        name="双角色节点",
        ssh={"host": "127.0.0.1", "port": 22, "user": "root", "key_name": "nbtool-ed25519"},
        roles=["control_center", "client"],
    )

    ctrl_started = asyncio.Event()
    client_started = asyncio.Event()

    async def fake_ctrl(_ssh, _node, *, fast: bool = False):
        assert fast is True
        ctrl_started.set()
        await asyncio.wait_for(client_started.wait(), timeout=1.0)
        return {"services": {}, "backups": []}

    async def fake_client(_ssh, _node, *, fast: bool = False):
        assert fast is True
        client_started.set()
        await asyncio.wait_for(ctrl_started.wait(), timeout=1.0)
        return {"cli_version": "0.86.1", "service_active": "active"}

    with (
        patch.object(probe_mod, "probe_control_center", new=fake_ctrl),
        patch.object(probe_mod, "probe_client", new=fake_client),
    ):
        res = await probe_mod.probe_node(object(), node)  # type: ignore[arg-type]

    assert res["online"] is True
    assert res["error"] == ""
    assert res["control_center"] == {"services": {}, "backups": []}
    assert res["client"] == {"cli_version": "0.86.1", "service_active": "active"}


@pytest.mark.asyncio
async def test_ssh_mux_ipqos_log_level_and_failure_formatting(tmp_path: Path) -> None:
    from app.models import SSHConfig
    from app.ssh import SSHClient, SSHResult, format_ssh_failure
    from app.store import Store

    cfg = Settings(bind="127.0.0.1", port=8770, password="", data_dir=tmp_path, github_token="")
    store = Store(cfg)
    key_file = store.key_path("nbtool-ed25519")
    key_file.parent.mkdir(parents=True, exist_ok=True)
    key_file.write_text("dummy-key", encoding="utf-8")

    ssh = SSHClient(store)
    ssh_cfg = SSHConfig(host="129.221.129.230", port=22, user="ubuntu", key_name="nbtool-ed25519")
    args = ssh._base_args(ssh_cfg, no_stdin=True, connect_timeout=12, connection_attempts=1, use_mux=True)
    assert "IPQoS=none" in args
    assert "LogLevel=INFO" in args
    assert "ControlMaster=auto" in args
    assert "ControlPersist=90s" in args
    assert any(a.startswith("ControlPath=") for a in args)

    assert "SSH 握手阶段连接被远端或中间网络重置" in format_ssh_failure(
        SSHResult(255, "", "Warning: Permanently added '129.221.129.230' (ED25519) to the list of known hosts.\n"),
        ssh_cfg,
    )
    assert format_ssh_failure(SSHResult(255, "", "Connection reset by peer\n"), ssh_cfg) == "Connection reset by peer"

    mux_flags: list[bool] = []
    clear_calls = 0

    def fake_clear(_cfg):
        nonlocal clear_calls
        clear_calls += 1

    async def fake_once(*args, use_mux=False, **kwargs):
        mux_flags.append(use_mux)
        if len(mux_flags) == 1:
            return SSHResult(255, "", "kex_exchange_identification: Connection closed by remote host")
        return SSHResult(0, "OK", "")

    with (
        patch.object(ssh, "_clear_mux_socket", side_effect=fake_clear),
        patch.object(ssh, "_run_command_once", side_effect=fake_once),
        patch("app.ssh.asyncio.sleep", new=AsyncMock()),
    ):
        res = await ssh.run_command(ssh_cfg, "echo OK", timeout=25, retries=1, use_mux=True, retry_delay=0.1)

    assert res.returncode == 0
    assert mux_flags == [True, False]
    assert clear_calls == 1
