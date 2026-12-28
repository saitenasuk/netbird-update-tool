"""Upstream version discovery (GitHub Releases, Docker Hub via crane, pkgs.netbird.io APT)."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Awaitable, Callable, Optional

import httpx

from app.config import Settings
from app.models import ALL_CONTROL_SERVICES, ControlServiceName

GITHUB_API_BASE = "https://api.github.com"
APT_REPO_BASE = "https://pkgs.netbird.io/debian"
PRERELEASE_RE = re.compile(r"(~rc|-rc|alpha|beta|dev|nightly)", re.IGNORECASE)


@dataclass(frozen=True)
class OfficialImageInfo:
    service: str
    platform: str
    manifest_digest: str
    config_digest: str
    version: str
    created: str
    error: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class AptPackageEntry:
    package: str
    version: str
    arch: str
    filename: str
    sha256: str
    size: int

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def normalize_version(version: str) -> str:
    return (version or "").strip().lstrip("v")


def version_sort_key(version: str) -> tuple[int, tuple[int, ...], int, str]:
    """Return a comparable key where higher stable versions sort greater."""
    raw = normalize_version(version)
    epoch = 0
    if ":" in raw:
        ep_str, raw = raw.split(":", 1)
        try:
            epoch = int(ep_str)
        except ValueError:
            epoch = 0

    is_prerelease = 1 if PRERELEASE_RE.search(raw) else 0
    base = re.split(r"[~+-]", raw, maxsplit=1)[0]
    nums: list[int] = []
    for part in base.split("."):
        m = re.match(r"^(\d+)", part)
        nums.append(int(m.group(1)) if m else 0)
    while len(nums) < 4:
        nums.append(0)
    # Stable (0) should sort higher than prerelease (1), so invert flag
    return (epoch, tuple(nums), 1 - is_prerelease, raw)


def is_prerelease(version: str) -> bool:
    return bool(PRERELEASE_RE.search(normalize_version(version)))


def parse_apt_packages(raw_text: str, *, include_prerelease: bool = False) -> list[AptPackageEntry]:
    """Parse Debian Packages index text and return netbird entries sorted newest-first."""
    normalized = raw_text.replace("\r\n", "\n").replace("\r", "\n")
    stanzas = normalized.strip().split("\n\n") if normalized.strip() else []

    by_version: dict[str, AptPackageEntry] = {}
    for stanza in stanzas:
        fields: dict[str, str] = {}
        current_key: Optional[str] = None
        for line in stanza.splitlines():
            if not line:
                continue
            if line[0] in (" ", "\t"):
                if current_key:
                    fields[current_key] = fields[current_key] + "\n" + line.strip()
                continue
            if ":" not in line:
                continue
            key, val = line.split(":", 1)
            k = key.strip().lower()
            fields[k] = val.strip()
            current_key = k

        if fields.get("package") != "netbird":
            continue
        version = fields.get("version", "").strip()
        filename = fields.get("filename", "").strip()
        sha256 = fields.get("sha256", "").strip().lower()
        arch = fields.get("architecture", "").strip()
        if not version or not filename:
            continue
        if not include_prerelease and is_prerelease(version):
            continue
        try:
            size = int(fields.get("size", "0") or 0)
        except ValueError:
            size = 0

        by_version[version] = AptPackageEntry(
            package="netbird",
            version=version,
            arch=arch,
            filename=filename,
            sha256=sha256,
            size=size,
        )

    entries = list(by_version.values())
    entries.sort(key=lambda e: version_sort_key(e.version), reverse=True)
    return entries


def file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest().lower()


async def _run_cmd(args: list[str], *, timeout: int = 60) -> tuple[int, str, str]:
    proc = await asyncio.create_subprocess_exec(
        *args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError as exc:
        proc.kill()
        await proc.wait()
        raise RuntimeError(f"命令超时（{timeout}s）: {' '.join(args)}") from exc
    return (
        proc.returncode or 0,
        stdout_b.decode("utf-8", errors="replace"),
        stderr_b.decode("utf-8", errors="replace"),
    )


def _match_platform_descriptor(manifests: list[dict[str, Any]], platform: str) -> Optional[str]:
    parts = platform.split("/", 1)
    want_os = parts[0] if parts else "linux"
    want_arch = parts[1] if len(parts) > 1 else "amd64"
    for item in manifests:
        plat = item.get("platform") or {}
        if plat.get("os") == want_os and plat.get("architecture") == want_arch:
            digest = item.get("digest")
            if isinstance(digest, str) and digest.startswith("sha256:"):
                return digest
    return None


class UpstreamClient:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._cache: dict[str, tuple[float, dict[str, Any]]] = {}
        self._apt_cache: dict[str, tuple[float, list[AptPackageEntry]]] = {}
        self._image_meta_cache: dict[tuple[str, str], tuple[str, OfficialImageInfo]] = {}

    def _github_headers(self) -> dict[str, str]:
        headers = {
            "Accept": "application/vnd.github+json",
            "User-Agent": "netbird-update-tool/2.0",
        }
        if self.settings.github_token:
            headers["Authorization"] = f"Bearer {self.settings.github_token}"
        return headers

    async def fetch_github_release_via_redirect(self, repo: str) -> dict[str, Any]:
        """Resolve latest release tag via github.com 302 redirect (no API rate limit)."""
        latest_url = f"https://github.com/{repo}/releases/latest"
        last_err = ""
        for attempt in range(2):
            try:
                async with httpx.AsyncClient(timeout=20.0, follow_redirects=False) as client:
                    resp = await client.head(
                        latest_url,
                        headers={"User-Agent": "netbird-update-tool/2.0"},
                    )
                    if resp.status_code not in (301, 302, 303, 307, 308):
                        resp = await client.get(
                            latest_url,
                            headers={"User-Agent": "netbird-update-tool/2.0"},
                        )
                location = str(resp.headers.get("location") or "")
                m = re.search(r"/releases/tag/([^/?#]+)", location)
                if not m:
                    raise RuntimeError(f"未从跳转头解析到 tag（status={resp.status_code}, location={location!r}）")
                tag = m.group(1)
                return {
                    "repo": repo,
                    "tag": tag,
                    "version": normalize_version(tag),
                    "url": f"https://github.com/{repo}/releases/tag/{tag}",
                    "published_at": "",
                    "error": "",
                }
            except Exception as exc:
                last_err = str(exc)
                if attempt == 0:
                    await asyncio.sleep(0.6)
        return {
            "repo": repo,
            "tag": "",
            "version": "",
            "url": f"https://github.com/{repo}/releases",
            "published_at": "",
            "error": last_err,
        }

    async def _fetch_github_release_via_api(self, repo: str) -> dict[str, Any]:
        url = f"{GITHUB_API_BASE}/repos/{repo}/releases/latest"
        try:
            async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
                resp = await client.get(url, headers=self._github_headers())
                resp.raise_for_status()
                data = resp.json()
            tag = str(data.get("tag_name") or "")
            return {
                "repo": repo,
                "tag": tag,
                "version": normalize_version(tag),
                "url": str(data.get("html_url") or f"https://github.com/{repo}/releases"),
                "published_at": str(data.get("published_at") or ""),
                "error": "",
            }
        except Exception as exc:
            return {
                "repo": repo,
                "tag": "",
                "version": "",
                "url": f"https://github.com/{repo}/releases",
                "published_at": "",
                "error": str(exc),
            }

    async def fetch_github_release(self, repo: str) -> dict[str, Any]:
        if self.settings.github_token:
            primary = await self._fetch_github_release_via_api(repo)
            if primary["version"]:
                return primary
            fallback = await self.fetch_github_release_via_redirect(repo)
            return fallback if fallback["version"] else primary
        # 无 Token 时优先走 github.com 302 跳转，避免共享出口 IP 触发 api.github.com 限流
        primary = await self.fetch_github_release_via_redirect(repo)
        if primary["version"]:
            return primary
        fallback = await self._fetch_github_release_via_api(repo)
        return fallback if fallback["version"] else primary

    async def inspect_official_image(
        self,
        service: ControlServiceName,
        platform: str = "linux/amd64",
    ) -> OfficialImageInfo:
        repo = f"index.docker.io/netbirdio/{service}"
        try:
            rc, out, err = await _run_cmd(
                ["crane", "digest", "--platform", platform, f"{repo}:latest"],
                timeout=45,
            )
            if rc != 0:
                raise RuntimeError((err or out).strip() or f"crane digest exit {rc}")
            raw_digest = out.strip().splitlines()[-1].strip()
            if not raw_digest.startswith("sha256:"):
                raise RuntimeError(f"异常的 digest 返回: {raw_digest!r}")

            cache_key = (service, platform)
            cached_entry = self._image_meta_cache.get(cache_key)
            if cached_entry is not None:
                cached_raw_digest, cached_info = cached_entry
                if (
                    (raw_digest == cached_raw_digest or raw_digest == cached_info.manifest_digest)
                    and not cached_info.error
                    and cached_info.manifest_digest
                    and cached_info.config_digest
                ):
                    return cached_info

            manifest_digest = raw_digest
            rc, m_out, m_err = await _run_cmd(
                ["crane", "manifest", f"{repo}@{manifest_digest}"],
                timeout=45,
            )
            if rc != 0:
                raise RuntimeError((m_err or m_out).strip() or f"crane manifest exit {rc}")
            manifest = json.loads(m_out)

            # Handle unexpected manifest list / OCI index by resolving the matching child digest
            if isinstance(manifest.get("manifests"), list) and "config" not in manifest:
                child = _match_platform_descriptor(manifest["manifests"], platform)
                if not child:
                    raise RuntimeError(f"未在 manifest list 中找到平台 {platform}")
                manifest_digest = child
                rc, m_out, m_err = await _run_cmd(
                    ["crane", "manifest", f"{repo}@{manifest_digest}"],
                    timeout=45,
                )
                if rc != 0:
                    raise RuntimeError((m_err or m_out).strip() or f"crane manifest exit {rc}")
                manifest = json.loads(m_out)

            config_digest = str((manifest.get("config") or {}).get("digest") or "")
            if not config_digest.startswith("sha256:"):
                raise RuntimeError(f"manifest 中缺少有效的 config.digest: {config_digest!r}")

            rc, c_out, c_err = await _run_cmd(
                ["crane", "config", f"{repo}@{manifest_digest}"],
                timeout=45,
            )
            if rc != 0:
                raise RuntimeError((c_err or c_out).strip() or f"crane config exit {rc}")
            cfg = json.loads(c_out)
            labels = ((cfg.get("config") or {}).get("Labels")) or {}
            version = str(labels.get("org.opencontainers.image.version") or "")
            created = str(cfg.get("created") or labels.get("org.opencontainers.image.created") or "")

            info = OfficialImageInfo(
                service=service,
                platform=platform,
                manifest_digest=manifest_digest,
                config_digest=config_digest,
                version=version,
                created=created,
            )
            self._image_meta_cache[cache_key] = (raw_digest, info)
            return info
        except Exception as exc:
            return OfficialImageInfo(
                service=service,
                platform=platform,
                manifest_digest="",
                config_digest="",
                version="",
                created="",
                error=str(exc),
            )

    async def pull_official_image_tar(
        self,
        service: ControlServiceName,
        manifest_digest: str,
        dest_tar_path: Path,
        *,
        timeout: int = 600,
    ) -> int:
        """Pull a pinned single-arch official image tarball via crane to a real file path."""
        dest_tar_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = dest_tar_path.with_suffix(dest_tar_path.suffix + ".tmp")
        if tmp_path.exists():
            tmp_path.unlink()

        ref = f"index.docker.io/netbirdio/{service}@{manifest_digest}"
        crane_proc = None
        try:
            crane_proc = await asyncio.create_subprocess_exec(
                "crane",
                "pull",
                "--format",
                "tarball",
                ref,
                str(tmp_path),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            _c_out, c_err = await asyncio.wait_for(crane_proc.communicate(), timeout=timeout)
            if crane_proc.returncode != 0:
                msg = c_err.decode("utf-8", errors="replace").strip() or f"crane exit {crane_proc.returncode}"
                raise RuntimeError(f"拉取官方镜像 {ref} 失败: {msg}")
            if not tmp_path.exists() or tmp_path.stat().st_size <= 1024:
                raise RuntimeError("生成的镜像归档为空或异常过小")

            os.replace(tmp_path, dest_tar_path)
            return dest_tar_path.stat().st_size
        except asyncio.TimeoutError as exc:
            if crane_proc and crane_proc.returncode is None:
                crane_proc.kill()
                await crane_proc.wait()
            raise RuntimeError(f"拉取官方镜像超时（{timeout}s）: {service}") from exc
        finally:
            if tmp_path.exists():
                try:
                    tmp_path.unlink()
                except OSError:
                    pass

    async def fetch_apt_packages(
        self,
        arch: str,
        *,
        refresh: bool = False,
        include_prerelease: bool = False,
    ) -> list[AptPackageEntry]:
        if arch not in ("amd64", "arm64"):
            raise ValueError(f"不支持的架构: {arch}")
        cache_key = f"{arch}:{int(include_prerelease)}"
        now = time.monotonic()
        if not refresh and cache_key in self._apt_cache:
            ts, entries = self._apt_cache[cache_key]
            if now - ts < self.settings.upstream_cache_ttl:
                return entries

        url = f"{APT_REPO_BASE}/dists/stable/main/binary-{arch}/Packages"
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=True) as client:
            resp = await client.get(url, headers={"User-Agent": "netbird-update-tool/2.0"})
            resp.raise_for_status()
            text = resp.text

        entries = parse_apt_packages(text, include_prerelease=include_prerelease)
        self._apt_cache[cache_key] = (now, entries)
        return entries

    def _prune_deb_cache(self, arch: str, prefix: str, suffix: str) -> None:
        keep = self.settings.deb_cache_keep_per_arch
        pattern = re.compile(rf"^{re.escape(prefix)}(.+){re.escape(suffix)}$")
        matched: list[tuple[tuple[int, tuple[int, ...], int, str], Path]] = []
        for p in self.settings.cache_deb_dir.iterdir():
            if not p.is_file():
                continue
            m = pattern.match(p.name)
            if m:
                matched.append((version_sort_key(m.group(1)), p))
        matched.sort(key=lambda item: item[0], reverse=True)
        for _key, old_path in matched[keep:]:
            try:
                old_path.unlink()
            except OSError:
                pass

    async def ensure_deb_cached(
        self,
        arch: str,
        version: str,
        *,
        on_log: Optional[Callable[[str], Awaitable[None]]] = None,
    ) -> tuple[Path, AptPackageEntry]:
        self.settings.ensure_dirs()
        entries = await self.fetch_apt_packages(arch, refresh=False, include_prerelease=True)
        entry = next((e for e in entries if e.version == version), None)
        if entry is None:
            entries = await self.fetch_apt_packages(arch, refresh=True, include_prerelease=True)
            entry = next((e for e in entries if e.version == version), None)
        if entry is None:
            raise RuntimeError(f"官方 APT 源中未找到 netbird {version} ({arch})")

        dest = self.settings.cache_deb_dir / f"netbird_{entry.version}_linux_{arch}.deb"
        if dest.exists() and entry.sha256:
            if file_sha256(dest) == entry.sha256:
                if on_log:
                    await on_log(f"命中本地缓存并校验 SHA256 通过: {dest.name}")
                return dest, entry
            dest.unlink()

        url = f"{APT_REPO_BASE}/{entry.filename.lstrip('/')}"
        if on_log:
            await on_log(f"从官方源下载: {url}")

        tmp = dest.with_suffix(".deb.tmp")
        h = hashlib.sha256()
        async with httpx.AsyncClient(timeout=180.0, follow_redirects=True) as client:
            async with client.stream("GET", url, headers={"User-Agent": "netbird-update-tool/2.0"}) as resp:
                resp.raise_for_status()
                with tmp.open("wb") as fh:
                    async for chunk in resp.aiter_bytes(256 * 1024):
                        fh.write(chunk)
                        h.update(chunk)

        digest = h.hexdigest().lower()
        if entry.sha256 and digest != entry.sha256:
            tmp.unlink(missing_ok=True)
            raise RuntimeError(f"DEB SHA256 校验失败: 期望 {entry.sha256}，实际 {digest}")

        os.replace(tmp, dest)
        self._prune_deb_cache(arch, "netbird_", f"_linux_{arch}.deb")
        if on_log:
            await on_log(f"下载完成并校验 SHA256 通过（{dest.stat().st_size / 1048576.0:.1f} MB）")
        return dest, entry

    async def ensure_tarball_cached(
        self,
        arch: str,
        version: str,
        *,
        on_log: Optional[Callable[[str], Awaitable[None]]] = None,
    ) -> tuple[Path, str]:
        self.settings.ensure_dirs()
        ver = normalize_version(version)
        filename = f"netbird_{ver}_linux_{arch}.tar.gz"
        base = f"https://github.com/netbirdio/netbird/releases/download/v{ver}"
        dest = self.settings.cache_deb_dir / filename

        checksum_url = f"{base}/checksums.txt"
        expected_sha = ""
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=True) as client:
            c_resp = await client.get(checksum_url, headers={"User-Agent": "netbird-update-tool/2.0"})
            if c_resp.status_code == 200:
                for line in c_resp.text.splitlines():
                    parts = line.strip().split()
                    if len(parts) >= 2 and parts[1].lstrip("*") == filename:
                        expected_sha = parts[0].lower()
                        break

        if dest.exists() and expected_sha and file_sha256(dest) == expected_sha:
            if on_log:
                await on_log(f"命中本地 tar.gz 缓存并校验 SHA256 通过: {filename}")
            return dest, expected_sha

        url = f"{base}/{filename}"
        if on_log:
            await on_log(f"从 GitHub Releases 下载: {url}")

        tmp = dest.with_suffix(".tar.gz.tmp")
        h = hashlib.sha256()
        async with httpx.AsyncClient(timeout=180.0, follow_redirects=True) as client:
            async with client.stream("GET", url, headers={"User-Agent": "netbird-update-tool/2.0"}) as resp:
                resp.raise_for_status()
                with tmp.open("wb") as fh:
                    async for chunk in resp.aiter_bytes(256 * 1024):
                        fh.write(chunk)
                        h.update(chunk)

        actual_sha = h.hexdigest().lower()
        if expected_sha and actual_sha != expected_sha:
            tmp.unlink(missing_ok=True)
            raise RuntimeError(f"tar.gz SHA256 校验失败: 期望 {expected_sha}，实际 {actual_sha}")

        os.replace(tmp, dest)
        self._prune_deb_cache(arch, "netbird_", f"_linux_{arch}.tar.gz")
        if on_log:
            await on_log(f"下载完成（{dest.stat().st_size / 1048576.0:.1f} MB）")
        return dest, actual_sha

    async def get_upstream_snapshot(
        self,
        *,
        refresh: bool = False,
        platform: str = "linux/amd64",
    ) -> dict[str, Any]:
        now = time.monotonic()
        if not refresh and platform in self._cache:
            ts, snapshot = self._cache[platform]
            has_err = any(
                [
                    snapshot.get("releases", {}).get("netbird", {}).get("error"),
                    snapshot.get("releases", {}).get("dashboard", {}).get("error"),
                    snapshot.get("apt", {}).get("amd64", {}).get("error"),
                    snapshot.get("apt", {}).get("arm64", {}).get("error"),
                    *(info.get("error") for info in snapshot.get("images", {}).values()),
                ]
            )
            ttl = 15 if has_err else self.settings.upstream_cache_ttl
            if now - ts < ttl:
                return snapshot

        async def _safe_apt(arch: str) -> dict[str, Any]:
            try:
                entries = await self.fetch_apt_packages(arch, refresh=refresh)
                return {
                    "latest": entries[0].version if entries else "",
                    "versions": [e.to_dict() for e in entries[:30]],
                    "error": "",
                }
            except Exception as exc:
                return {"latest": "", "versions": [], "error": str(exc)}

        nb_rel, db_rel, apt_amd64, apt_arm64, *img_infos = await asyncio.gather(
            self.fetch_github_release("netbirdio/netbird"),
            self.fetch_github_release("netbirdio/dashboard"),
            _safe_apt("amd64"),
            _safe_apt("arm64"),
            *(self.inspect_official_image(svc, platform) for svc in ALL_CONTROL_SERVICES),
        )

        images_map = {info.service: info.to_dict() for info in img_infos}

        # GitHub 不可达时用 APT / 官方镜像版本兜底展示
        if not nb_rel.get("version"):
            fallback_nb = normalize_version(
                apt_amd64.get("latest") or images_map.get("management", {}).get("version") or ""
            )
            if fallback_nb:
                nb_rel = {
                    **nb_rel,
                    "tag": f"v{fallback_nb}",
                    "version": fallback_nb,
                    "url": f"https://github.com/netbirdio/netbird/releases/tag/v{fallback_nb}",
                    "error": "",
                }

        if not db_rel.get("version"):
            fallback_db = normalize_version(images_map.get("dashboard", {}).get("version") or "")
            if fallback_db:
                db_rel = {
                    **db_rel,
                    "tag": f"v{fallback_db}",
                    "version": fallback_db,
                    "url": f"https://github.com/netbirdio/dashboard/releases/tag/v{fallback_db}",
                    "error": "",
                }

        snapshot = {
            "checked_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "platform": platform,
            "releases": {
                "netbird": nb_rel,
                "dashboard": db_rel,
            },
            "images": images_map,
            "apt": {
                "amd64": apt_amd64,
                "arm64": apt_arm64,
            },
        }
        self._cache[platform] = (now, snapshot)
        return snapshot
