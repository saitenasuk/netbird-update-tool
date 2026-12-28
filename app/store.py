"""YAML node inventory, SSH key store, and job record persistence."""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

import yaml

from app.config import Settings
from app.models import KEY_NAME_RE, NodeConfig


def _atomic_write_text(path: Path, content: str, mode: int = 0o644) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(content)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_name, mode)
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _validate_safe_key_name(key_name: str) -> str:
    s = (key_name or "").strip()
    if not KEY_NAME_RE.match(s) or ".." in s or "/" in s or "\\" in s:
        raise ValueError(f"非法的密钥名称: {key_name!r}")
    return s


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class Store:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.settings.ensure_dirs()
        self._lock = threading.RLock()

    # ---------- Nodes (nodes.yaml) ----------

    def _read_nodes_unlocked(self) -> list[NodeConfig]:
        path = self.settings.nodes_file
        if not path.exists():
            return []
        raw = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        items = raw.get("nodes", []) if isinstance(raw, dict) else []
        if not isinstance(items, list):
            return []
        return [NodeConfig.model_validate(item) for item in items]

    def _write_nodes_unlocked(self, nodes: list[NodeConfig]) -> None:
        payload = {"nodes": [n.model_dump(mode="json", exclude_none=True) for n in nodes]}
        dumped = yaml.safe_dump(
            payload,
            allow_unicode=True,
            sort_keys=False,
            default_flow_style=False,
        )
        _atomic_write_text(self.settings.nodes_file, dumped, mode=0o644)

    def list_nodes(self) -> list[NodeConfig]:
        with self._lock:
            return self._read_nodes_unlocked()

    def get_node(self, node_id: str) -> Optional[NodeConfig]:
        with self._lock:
            for node in self._read_nodes_unlocked():
                if node.id == node_id:
                    return node
        return None

    def create_node(self, node: NodeConfig) -> NodeConfig:
        with self._lock:
            nodes = self._read_nodes_unlocked()
            if any(existing.id == node.id for existing in nodes):
                raise ValueError(f"节点 ID 已存在: {node.id}")
            nodes.append(node)
            self._write_nodes_unlocked(nodes)
            return node

    def update_node(self, node_id: str, node: NodeConfig) -> NodeConfig:
        with self._lock:
            nodes = self._read_nodes_unlocked()
            idx = next((i for i, n in enumerate(nodes) if n.id == node_id), None)
            if idx is None:
                raise KeyError(f"找不到节点: {node_id}")
            if node.id != node_id and any(n.id == node.id for n in nodes):
                raise ValueError(f"节点 ID 已存在: {node.id}")
            nodes[idx] = node
            self._write_nodes_unlocked(nodes)
            return node

    def delete_node(self, node_id: str) -> bool:
        with self._lock:
            nodes = self._read_nodes_unlocked()
            new_nodes = [n for n in nodes if n.id != node_id]
            if len(new_nodes) == len(nodes):
                return False
            self._write_nodes_unlocked(new_nodes)
            self.delete_probe_cache(node_id)
            return True

    # ---------- Probe Cache (/data/probe_cache.json) ----------

    def _read_probe_cache_unlocked(self) -> dict[str, dict[str, Any]]:
        path = self.settings.probe_cache_file
        if not path.exists():
            return {}
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {}
        if not isinstance(raw, dict):
            return {}
        return {str(k): v for k, v in raw.items() if isinstance(v, dict)}

    def _write_probe_cache_unlocked(self, cache: dict[str, dict[str, Any]]) -> None:
        _atomic_write_text(
            self.settings.probe_cache_file,
            json.dumps(cache, ensure_ascii=False, indent=2),
            mode=0o644,
        )

    def read_probe_cache(self) -> dict[str, dict[str, Any]]:
        with self._lock:
            return self._read_probe_cache_unlocked()

    @staticmethod
    def _merge_probe_snapshot(
        previous: Optional[dict[str, Any]],
        current: dict[str, Any],
    ) -> dict[str, Any]:
        if not previous or not current.get("error"):
            return current
        merged = dict(current)
        preserved = False
        if merged.get("control_center") is None and previous.get("control_center") is not None:
            merged["control_center"] = previous["control_center"]
            preserved = True
        if merged.get("client") is None and previous.get("client") is not None:
            merged["client"] = previous["client"]
            preserved = True
        if preserved:
            merged["stale_snapshot"] = True
            merged["last_ok_at"] = previous.get("last_ok_at") or previous.get("probed_at") or ""
        return merged

    def save_probe_result(self, node_id: str, probe: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            cache = self._read_probe_cache_unlocked()
            merged = self._merge_probe_snapshot(cache.get(node_id), probe)
            cache[node_id] = merged
            self._write_probe_cache_unlocked(cache)
            return merged

    def save_probe_batch(
        self,
        probes: dict[str, dict[str, Any]],
        *,
        valid_node_ids: Optional[set[str]] = None,
    ) -> dict[str, dict[str, Any]]:
        with self._lock:
            cache = self._read_probe_cache_unlocked()
            merged_map: dict[str, dict[str, Any]] = {}
            for node_id, probe in probes.items():
                merged = self._merge_probe_snapshot(cache.get(node_id), probe)
                cache[node_id] = merged
                merged_map[node_id] = merged
            if valid_node_ids is not None:
                cache = {k: v for k, v in cache.items() if k in valid_node_ids}
            self._write_probe_cache_unlocked(cache)
            return merged_map

    def delete_probe_cache(self, node_id: str) -> None:
        with self._lock:
            cache = self._read_probe_cache_unlocked()
            if node_id in cache:
                cache.pop(node_id, None)
                self._write_probe_cache_unlocked(cache)

    # ---------- SSH Keys (/data/keys) ----------

    def key_path(self, key_name: str) -> Path:
        safe = _validate_safe_key_name(key_name)
        candidate = (self.settings.keys_dir / safe).resolve()
        keys_root = self.settings.keys_dir.resolve()
        if keys_root not in candidate.parents:
            raise ValueError("密钥路径越界")
        return candidate

    def _key_fingerprint(self, path: Path) -> str:
        try:
            proc = subprocess.run(
                ["ssh-keygen", "-lf", str(path)],
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                parts = proc.stdout.strip().split()
                if len(parts) >= 2:
                    return parts[1]
                return proc.stdout.strip()
        except OSError:
            pass
        return ""

    def _derive_pubkey(self, priv_path: Path) -> str:
        proc = subprocess.run(
            ["ssh-keygen", "-y", "-f", str(priv_path)],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        if proc.returncode != 0:
            err = (proc.stderr or proc.stdout or "私钥格式无效").strip()
            raise ValueError(f"私钥校验失败: {err}")
        return proc.stdout.strip()

    def list_keys(self) -> list[dict[str, Any]]:
        self.settings.ensure_dirs()
        nodes = self.list_nodes()
        refs: dict[str, list[str]] = {}
        for node in nodes:
            refs.setdefault(node.ssh.key_name, []).append(node.id)

        result: list[dict[str, Any]] = []
        for entry in sorted(self.settings.keys_dir.iterdir(), key=lambda p: p.name):
            if not entry.is_file() or entry.name.endswith(".pub") or entry.name.startswith("."):
                continue
            pub_file = entry.with_name(entry.name + ".pub")
            pub_text = pub_file.read_text(encoding="utf-8").strip() if pub_file.exists() else ""
            fp = self._key_fingerprint(pub_file if pub_file.exists() else entry)
            stat = entry.stat()
            result.append(
                {
                    "name": entry.name,
                    "public_key": pub_text,
                    "fingerprint": fp,
                    "created_at": datetime.fromtimestamp(
                        stat.st_mtime, tz=timezone.utc
                    ).isoformat(timespec="seconds"),
                    "referenced_by": refs.get(entry.name, []),
                }
            )
        return result

    def generate_key(self, name: str, comment: str = "nbtool") -> dict[str, Any]:
        safe = _validate_safe_key_name(name)
        priv_path = self.key_path(safe)
        pub_path = priv_path.with_name(safe + ".pub")
        if priv_path.exists():
            raise ValueError(f"密钥已存在: {safe}")

        clean_comment = (comment or "nbtool").strip().replace("\n", " ")[:80]
        proc = subprocess.run(
            [
                "ssh-keygen",
                "-t",
                "ed25519",
                "-N",
                "",
                "-C",
                clean_comment,
                "-f",
                str(priv_path),
            ],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"生成 SSH 密钥失败: {(proc.stderr or proc.stdout).strip()}")
        os.chmod(priv_path, 0o600)
        if pub_path.exists():
            os.chmod(pub_path, 0o644)
        pub_text = pub_path.read_text(encoding="utf-8").strip() if pub_path.exists() else ""
        return {
            "name": safe,
            "public_key": pub_text,
            "fingerprint": self._key_fingerprint(pub_path if pub_path.exists() else priv_path),
            "created_at": utc_now_iso(),
            "referenced_by": [],
        }

    def import_key(self, name: str, private_key: str) -> dict[str, Any]:
        safe = _validate_safe_key_name(name)
        priv_path = self.key_path(safe)
        pub_path = priv_path.with_name(safe + ".pub")
        if priv_path.exists():
            raise ValueError(f"密钥已存在: {safe}")

        normalized = private_key.replace("\r\n", "\n").strip() + "\n"
        if "PRIVATE KEY" not in normalized:
            raise ValueError("私钥内容不包含有效的 PRIVATE KEY 标识")

        self.settings.ensure_dirs()
        fd, tmp_name = tempfile.mkstemp(prefix=".import-", dir=str(self.settings.keys_dir))
        tmp_path = Path(tmp_name)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(normalized)
            os.chmod(tmp_path, 0o600)
            pub_text = self._derive_pubkey(tmp_path)
            os.replace(tmp_path, priv_path)
            _atomic_write_text(pub_path, pub_text + "\n", mode=0o644)
        except Exception:
            try:
                tmp_path.unlink()
            except OSError:
                pass
            raise

        return {
            "name": safe,
            "public_key": pub_text,
            "fingerprint": self._key_fingerprint(pub_path),
            "created_at": utc_now_iso(),
            "referenced_by": [],
        }

    def delete_key(self, name: str) -> None:
        safe = _validate_safe_key_name(name)
        priv_path = self.key_path(safe)
        if not priv_path.exists():
            raise KeyError(f"找不到密钥: {safe}")
        used_by = [n.id for n in self.list_nodes() if n.ssh.key_name == safe]
        if used_by:
            raise ValueError(f"密钥正被节点引用，无法删除: {', '.join(used_by)}")
        priv_path.unlink()
        pub_path = priv_path.with_name(safe + ".pub")
        if pub_path.exists():
            pub_path.unlink()

    # ---------- Jobs (/data/jobs) ----------

    def _job_meta_path(self, job_id: str) -> Path:
        return self.settings.jobs_dir / f"{job_id}.json"

    def _job_log_path(self, job_id: str) -> Path:
        return self.settings.jobs_dir / f"{job_id}.log"

    def save_job_meta(self, meta: dict[str, Any]) -> None:
        job_id = meta["id"]
        with self._lock:
            _atomic_write_text(
                self._job_meta_path(job_id),
                json.dumps(meta, ensure_ascii=False, indent=2),
                mode=0o644,
            )

    def append_job_log(self, job_id: str, line: str) -> None:
        path = self._job_log_path(job_id)
        with self._lock:
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("a", encoding="utf-8") as fh:
                fh.write(line + "\n")

    def read_job_meta(self, job_id: str) -> Optional[dict[str, Any]]:
        if not job_id or "/" in job_id or ".." in job_id:
            return None
        path = self._job_meta_path(job_id)
        if not path.exists():
            return None
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None

    def read_job_log(self, job_id: str) -> str:
        if not job_id or "/" in job_id or ".." in job_id:
            return ""
        path = self._job_log_path(job_id)
        if not path.exists():
            return ""
        try:
            return path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return ""

    def list_jobs(self, limit: int = 50) -> list[dict[str, Any]]:
        self.settings.ensure_dirs()
        metas: list[dict[str, Any]] = []
        for path in self.settings.jobs_dir.glob("*.json"):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(data, dict) and "id" in data:
                    metas.append(data)
            except (OSError, json.JSONDecodeError):
                continue
        metas.sort(key=lambda m: m.get("created_at", ""), reverse=True)
        return metas[:limit]

    def prune_jobs(self) -> None:
        with self._lock:
            all_metas = self.list_jobs(limit=10000)
            for old in all_metas[self.settings.job_retention :]:
                jid = old.get("id", "")
                if not jid:
                    continue
                for p in (self._job_meta_path(jid), self._job_log_path(jid)):
                    try:
                        if p.exists():
                            p.unlink()
                    except OSError:
                        pass
