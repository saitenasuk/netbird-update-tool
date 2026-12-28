from __future__ import annotations

from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest

from app.config import Settings
from app.probe import normalize_arch, parse_client_probe_output, parse_control_probe_output
from app.upstream import UpstreamClient, parse_apt_packages, version_sort_key

SAMPLE_PACKAGES = (
    "Package: netbird-ui\n"
    "Version: 0.86.1\n"
    "Architecture: amd64\n"
    "Filename: pool/netbird-ui_0.86.1_linux_amd64.deb\n"
    "SHA256: deadbeef\n"
    "Size: 100\n"
    "\n"
    "Package: netbird\n"
    "Version: 0.85.2\n"
    "Architecture: amd64\n"
    "Filename: pool/netbird_0.85.2_linux_amd64.deb\n"
    "SHA256: aaa111\n"
    "Size: 15000000\n"
    "\r\n"
    "Package: netbird\n"
    "Version: 0.87.0~rc.1\n"
    "Architecture: amd64\n"
    "Filename: pool/netbird_0.87.0_rc.1_linux_amd64.deb\n"
    "SHA256: bbb222\n"
    "Size: 16000000\n"
    "\n"
    "Package: netbird\n"
    "Version: 0.86.1\n"
    "Architecture: amd64\n"
    "Filename: pool/netbird_0.86.1_linux_amd64.deb\n"
    "SHA256: ccc333\n"
    "Size: 16460338\n"
    "\n"
    "Package: netbird\n"
    "Version: 0.9.10\n"
    "Architecture: amd64\n"
    "Filename: pool/netbird_0.9.10_linux_amd64.deb\n"
    "SHA256: ddd444\n"
    "Size: 9000000\n"
)


def test_parse_apt_packages_filters_prerelease_and_sorts() -> None:
    stable = parse_apt_packages(SAMPLE_PACKAGES, include_prerelease=False)
    assert [e.version for e in stable] == ["0.86.1", "0.85.2", "0.9.10"]
    assert stable[0].sha256 == "ccc333"
    assert stable[0].size == 16460338

    all_vers = parse_apt_packages(SAMPLE_PACKAGES, include_prerelease=True)
    assert all_vers[0].version == "0.87.0~rc.1"
    assert version_sort_key("0.86.1") > version_sort_key("0.86.1~rc.2")
    assert version_sort_key("0.10.0") > version_sort_key("0.9.10")


def test_parse_control_probe_output() -> None:
    sample = """
===SVC:management===
image_id=sha256:111
image_version=0.86.0
container_name=netbird-management
container_state=running
container_image_id=sha256:111
container_version=0.86.0
===SVC:dashboard===
image_id=sha256:222
image_version=v2.104.0
container_name=netbird-dashboard
container_state=running
container_image_id=sha256:222
container_version=v2.104.0
===SVC:signal===
image_id=sha256:333
image_version=0.86.0
container_name=netbird-signal
container_state=running
container_image_id=sha256:333
container_version=0.86.0
===SVC:relay===
image_id=sha256:444
image_version=0.86.0
container_name=netbird-relay
container_state=running
container_image_id=sha256:444
container_version=0.86.0
===BACKUPS_IMG===
netbirdio/management:backup-20261225-011354
netbirdio/relay:backup-20261225-011354
netbirdio/dashboard:backup-20261225-011354
netbirdio/signal:backup-20261225-011354
===BACKUPS_DATA===
netbird-data-20261228-014446.tar.gz|33554432
netbird-data-20261225-011354.tar.gz|33000000
===END===
"""
    parsed = parse_control_probe_output(sample)
    assert parsed["services"]["management"]["container_version"] == "0.86.0"
    assert parsed["services"]["dashboard"]["container_version"] == "v2.104.0"
    assert len(parsed["backups"]) == 2
    assert parsed["backups"][0]["timestamp"] == "20261228-014446"
    assert parsed["backups"][0]["services"] == []
    assert parsed["backups"][1]["timestamp"] == "20261225-011354"
    assert len(parsed["backups"][1]["services"]) == 4
    assert parsed["backups"][1]["data_size"] == 33000000


def test_parse_client_probe_output() -> None:
    sample = """
===META===
arch=aarch64
os_id=ubuntu
os_pretty=Ubuntu 26.04.1 LTS
has_apt_cmd=1
has_dpkg=1
netbird_source=/etc/apt/sources.list.d/netbird.list
has_systemd_run=1
service_active=active
cli_version=0.85.2
===STATUS_JSON===
{"daemonVersion":"0.85.1","management":{"connected":true},"signal":{"connected":true},"fqdn":"client-1.netbird.example","netbirdIp":"100.64.0.10/16"}
===END===
"""
    parsed = parse_client_probe_output(sample)
    assert normalize_arch("x86_64") == "amd64"
    assert parsed["arch"] == "arm64"
    assert parsed["has_apt"] is True
    assert parsed["cli_version"] == "0.85.2"
    assert parsed["daemon_version"] == "0.85.1"
    assert parsed["version_mismatch"] is True
    assert parsed["management_connected"] is True
    assert parsed["netbird_ip"] == "100.64.0.10/16"


@pytest.mark.asyncio
async def test_pull_official_image_tar_uses_real_file_path(tmp_path: Path) -> None:
    cfg = Settings(bind="127.0.0.1", port=8770, password="", data_dir=tmp_path, github_token="")
    client = UpstreamClient(cfg)
    dest = tmp_path / "management.tar"
    captured_args: list[str] = []

    class FakeProc:
        def __init__(self, out_path: Path, payload: bytes, rc: int = 0) -> None:
            self._out_path = out_path
            self._payload = payload
            self.returncode = rc

        async def communicate(self) -> tuple[bytes, bytes]:
            if self.returncode == 0:
                self._out_path.write_bytes(self._payload)
            return b"", b""

    async def fake_exec(*args: str, **kwargs: object) -> FakeProc:
        captured_args.extend(args)
        assert args[-1] != "-", "crane pull must not use literal '-'"
        return FakeProc(Path(args[-1]), b"x" * 2048)

    with patch("app.upstream.asyncio.create_subprocess_exec", side_effect=fake_exec):
        size = await client.pull_official_image_tar("management", "sha256:abc123", dest)

    assert size == 2048
    assert dest.exists()
    assert captured_args[:5] == [
        "crane",
        "pull",
        "--format",
        "tarball",
        "index.docker.io/netbirdio/management@sha256:abc123",
    ]
    assert captured_args[5].endswith(".tar.tmp")
    assert not Path(captured_args[5]).exists()

    # Empty/tiny archive must raise and remove .tmp
    tiny_dest = tmp_path / "tiny.tar"
    tiny_tmp = tiny_dest.with_suffix(".tar.tmp")

    async def fake_exec_tiny(*args: str, **kwargs: object) -> FakeProc:
        return FakeProc(Path(args[-1]), b"tiny")

    with patch("app.upstream.asyncio.create_subprocess_exec", side_effect=fake_exec_tiny):
        with pytest.raises(RuntimeError, match="为空或异常过小"):
            await client.pull_official_image_tar("management", "sha256:abc123", tiny_dest)

    assert not tiny_dest.exists()
    assert not tiny_tmp.exists()


@pytest.mark.asyncio
async def test_fetch_github_release_prefers_redirect_without_token(tmp_path: Path) -> None:
    cfg = Settings(bind="127.0.0.1", port=8770, password="", data_dir=tmp_path, github_token="")
    client = UpstreamClient(cfg)

    class FakeResp:
        def __init__(self, status_code: int, headers: dict[str, str]) -> None:
            self.status_code = status_code
            self.headers = headers

    class FakeAsyncClient:
        def __init__(self, *args: object, **kwargs: object) -> None:
            pass

        async def __aenter__(self) -> "FakeAsyncClient":
            return self

        async def __aexit__(self, *args: object) -> None:
            return None

        async def head(self, url: str, headers: dict[str, str] | None = None) -> FakeResp:
            assert url == "https://github.com/netbirdio/netbird/releases/latest"
            return FakeResp(302, {"location": "https://github.com/netbirdio/netbird/releases/tag/v0.86.1"})

    with patch("app.upstream.httpx.AsyncClient", FakeAsyncClient), patch.object(
        client, "_fetch_github_release_via_api", new=AsyncMock()
    ) as mock_api:
        rel = await client.fetch_github_release("netbirdio/netbird")

    assert rel["version"] == "0.86.1"
    assert rel["tag"] == "v0.86.1"
    assert rel["error"] == ""
    mock_api.assert_not_awaited()


@pytest.mark.asyncio
async def test_upstream_snapshot_fallback_and_short_cache_on_error(tmp_path: Path) -> None:
    cfg = Settings(bind="127.0.0.1", port=8770, password="", data_dir=tmp_path, github_token="")
    client = UpstreamClient(cfg)

    from app.upstream import AptPackageEntry, OfficialImageInfo

    fail_rel = {"repo": "x", "tag": "", "version": "", "url": "https://github.com/x", "published_at": "", "error": "timeout"}
    mock_img = OfficialImageInfo(
        service="management",
        platform="linux/amd64",
        manifest_digest="sha256:m1",
        config_digest="sha256:c1",
        version="0.86.1",
        created="",
    )
    mock_db = OfficialImageInfo(
        service="dashboard",
        platform="linux/amd64",
        manifest_digest="sha256:m2",
        config_digest="sha256:c2",
        version="v2.104.0",
        created="",
    )
    mock_sig = OfficialImageInfo("signal", "linux/amd64", "sha256:m3", "sha256:c3", "0.86.1", "")
    mock_rel = OfficialImageInfo("relay", "linux/amd64", "sha256:m4", "sha256:c4", "0.86.1", "")
    apt_entry = [AptPackageEntry("netbird", "0.86.1", "amd64", "pool/a.deb", "abc", 100)]

    with (
        patch.object(client, "fetch_github_release", new=AsyncMock(return_value=fail_rel)),
        patch.object(client, "fetch_apt_packages", new=AsyncMock(return_value=apt_entry)),
        patch.object(client, "inspect_official_image", new=AsyncMock(side_effect=[mock_img, mock_db, mock_sig, mock_rel])),
    ):
        snap = await client.get_upstream_snapshot(refresh=True)

    assert snap["releases"]["netbird"]["version"] == "0.86.1"
    assert snap["releases"]["netbird"]["error"] == ""
    assert snap["releases"]["dashboard"]["version"] == "2.104.0"
    assert snap["releases"]["dashboard"]["error"] == ""

    # When an upstream error remains (e.g., APT error), cache TTL must stay short (15s)
    with (
        patch.object(client, "fetch_github_release", new=AsyncMock(return_value=fail_rel)),
        patch.object(client, "fetch_apt_packages", new=AsyncMock(side_effect=RuntimeError("apt down"))),
        patch.object(client, "inspect_official_image", new=AsyncMock(side_effect=[mock_img, mock_db, mock_sig, mock_rel])),
    ):
        snap_err = await client.get_upstream_snapshot(refresh=True)
    assert snap_err["apt"]["amd64"]["error"] == "apt down"
    # Backdate cache timestamp by 20s (> 15s short TTL, < 300s normal TTL) and ensure refresh happens
    ts, cached = client._cache["linux/amd64"]
    client._cache["linux/amd64"] = (ts - 20.0, cached)
    with (
        patch.object(client, "fetch_github_release", new=AsyncMock(return_value=fail_rel)),
        patch.object(client, "fetch_apt_packages", new=AsyncMock(return_value=apt_entry)) as mock_apt_retry,
        patch.object(client, "inspect_official_image", new=AsyncMock(side_effect=[mock_img, mock_db, mock_sig, mock_rel])),
    ):
        snap_recovered = await client.get_upstream_snapshot(refresh=False)
    assert mock_apt_retry.await_count == 2
    assert snap_recovered["apt"]["amd64"]["error"] == ""


@pytest.mark.asyncio
async def test_inspect_official_image_reuses_cached_metadata_when_digest_unchanged(tmp_path: Path) -> None:
    import json

    cfg = Settings(bind="127.0.0.1", port=8770, password="", data_dir=tmp_path, github_token="")
    client = UpstreamClient(cfg)

    state = {
        "digest": "sha256:m1",
        "config_digest": "sha256:c1",
        "version": "0.86.1",
        "created": "2026-12-28T00:00:00Z",
    }
    calls: list[list[str]] = []

    async def fake_run_cmd(args: list[str], *, timeout: int = 60) -> tuple[int, str, str]:
        calls.append(args)
        sub = args[1]
        if sub == "digest":
            return 0, f"{state['digest']}\n", ""
        if sub == "manifest":
            return 0, json.dumps({"config": {"digest": state["config_digest"]}}), ""
        if sub == "config":
            return (
                0,
                json.dumps(
                    {
                        "created": state["created"],
                        "config": {"Labels": {"org.opencontainers.image.version": state["version"]}},
                    }
                ),
                "",
            )
        raise AssertionError(f"unexpected crane command: {args}")

    with patch("app.upstream._run_cmd", side_effect=fake_run_cmd):
        first = await client.inspect_official_image("management", "linux/amd64")
        assert len(calls) == 3
        assert first.version == "0.86.1"
        assert first.config_digest == "sha256:c1"

        second = await client.inspect_official_image("management", "linux/amd64")
        assert len(calls) == 4
        assert second == first

        state.update(
            {
                "digest": "sha256:m2",
                "config_digest": "sha256:c2",
                "version": "0.86.2",
                "created": "2026-12-29T00:00:00Z",
            }
        )
        third = await client.inspect_official_image("management", "linux/amd64")
        assert len(calls) == 7
        assert third.version == "0.86.2"
        assert third.config_digest == "sha256:c2"


def test_build_control_probe_script_consolidates_docker_inspect() -> None:
    from app.probe import build_control_probe_script

    script = build_control_probe_script("/data/backups")
    assert "docker image inspect" in script
    assert "docker inspect" in script
    assert "image_id={{.Id}}" in script
    assert "container_state={{with .State}}{{.Status}}{{end}}" in script
