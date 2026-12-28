"""Runtime settings resolved from environment variables."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    bind: str
    port: int
    password: str
    data_dir: Path
    github_token: str
    session_ttl_seconds: int = 30 * 24 * 3600
    upstream_cache_ttl: int = 300
    job_retention: int = 100
    deb_cache_keep_per_arch: int = 5

    @property
    def auth_enabled(self) -> bool:
        return bool(self.password)

    @property
    def nodes_file(self) -> Path:
        return self.data_dir / "nodes.yaml"

    @property
    def keys_dir(self) -> Path:
        return self.data_dir / "keys"

    @property
    def jobs_dir(self) -> Path:
        return self.data_dir / "jobs"

    @property
    def cache_deb_dir(self) -> Path:
        return self.data_dir / "cache" / "deb"

    @property
    def cache_images_dir(self) -> Path:
        return self.data_dir / "cache" / "images"

    @property
    def known_hosts_file(self) -> Path:
        return self.data_dir / "known_hosts"

    @property
    def probe_cache_file(self) -> Path:
        return self.data_dir / "probe_cache.json"

    @property
    def session_secret_file(self) -> Path:
        return self.data_dir / ".session_secret"

    def ensure_dirs(self) -> None:
        for d in (
            self.data_dir,
            self.keys_dir,
            self.jobs_dir,
            self.cache_deb_dir,
            self.cache_images_dir,
        ):
            d.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(self.keys_dir, 0o700)
        except OSError:
            pass


def load_settings() -> Settings:
    raw_port = os.environ.get("NB_PORT", "8770").strip() or "8770"
    try:
        port = int(raw_port)
    except ValueError as exc:
        raise ValueError(f"Invalid NB_PORT: {raw_port!r}") from exc

    password = os.environ.get("NB_COM_PASSWORD") or os.environ.get("NB_PASSWORD") or ""
    data_dir = Path(os.environ.get("NB_DATA_DIR", "/data")).resolve()
    bind = os.environ.get("NB_BIND", "0.0.0.0").strip() or "0.0.0.0"
    github_token = os.environ.get("GITHUB_TOKEN", "").strip()

    return Settings(
        bind=bind,
        port=port,
        password=password,
        data_dir=data_dir,
        github_token=github_token,
    )
