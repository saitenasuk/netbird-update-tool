"""Async OpenSSH wrapper supporting streaming line logs and file piping."""

from __future__ import annotations

import asyncio
import hashlib
import os
import shlex
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Awaitable, Callable, Optional

from app.models import SSHConfig
from app.store import Store

LogCallback = Callable[[str], Optional[Awaitable[None]]]


class SSHError(RuntimeError):
    """Raised when an SSH invocation fails or times out."""


@dataclass(frozen=True)
class SSHResult:
    returncode: int
    stdout: str
    stderr: str


def sudo_prefix(ssh_cfg: SSHConfig) -> str:
    return "sudo -n " if ssh_cfg.sudo and ssh_cfg.user != "root" else ""


_NON_RETRYABLE_SSH_ERRORS = (
    "permission denied",
    "could not resolve hostname",
    "name or service not known",
    "host key verification failed",
    "connection refused",
    "no route to host",
    "network is unreachable",
    "host is unreachable",
)


def _is_non_retryable_ssh_stderr(stderr: str) -> bool:
    low = (stderr or "").lower()
    return any(pat in low for pat in _NON_RETRYABLE_SSH_ERRORS)


def format_ssh_failure(res: SSHResult, ssh_cfg: SSHConfig) -> str:
    """Turn an SSHResult into a concise, actionable error message."""
    lines = [
        ln.strip()
        for ln in (res.stderr or "").splitlines()
        if ln.strip() and not ln.strip().startswith("Warning: Permanently added ")
    ]
    if lines:
        return " | ".join(lines)
    stdout = (res.stdout or "").strip()
    if stdout:
        return stdout
    if res.returncode == 255:
        return f"SSH 握手阶段连接被远端或中间网络重置（{ssh_cfg.host}:{ssh_cfg.port}，exit 255）"
    return f"exit {res.returncode}"


async def _emit(cb: Optional[LogCallback], line: str) -> None:
    if cb is None:
        return
    res = cb(line)
    if asyncio.iscoroutine(res):
        await res


class SSHClient:
    def __init__(self, store: Store) -> None:
        self.store = store

    def _mux_socket_path(self, ssh_cfg: SSHConfig) -> Path:
        mux_dir = Path(tempfile.gettempdir()) / f"nbtool-ssh-mux-{os.getuid()}"
        mux_dir.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(mux_dir, 0o700)
        except OSError:
            pass
        key = f"{ssh_cfg.user}@{ssh_cfg.host}:{ssh_cfg.port}:{ssh_cfg.key_name}".encode("utf-8")
        digest = hashlib.sha256(key).hexdigest()[:16]
        return mux_dir / f"c-{digest}.sock"

    def _clear_mux_socket(self, ssh_cfg: SSHConfig) -> None:
        try:
            sock = self._mux_socket_path(ssh_cfg)
            if sock.exists():
                sock.unlink()
        except OSError:
            pass

    def _base_args(
        self,
        ssh_cfg: SSHConfig,
        *,
        no_stdin: bool = False,
        connect_timeout: int = 20,
        connection_attempts: int = 2,
        use_mux: bool = False,
        log_level: str = "INFO",
    ) -> list[str]:
        key_file = self.store.key_path(ssh_cfg.key_name)
        if not key_file.exists():
            raise SSHError(f"找不到 SSH 私钥文件: {ssh_cfg.key_name}")

        args = [
            "ssh",
            "-i",
            str(key_file),
            "-p",
            str(ssh_cfg.port),
            "-o",
            "BatchMode=yes",
            "-o",
            "IPQoS=none",
            "-o",
            f"ConnectTimeout={max(1, int(connect_timeout))}",
            "-o",
            f"ConnectionAttempts={max(1, int(connection_attempts))}",
            "-o",
            "ServerAliveInterval=15",
            "-o",
            "ServerAliveCountMax=3",
            "-o",
            "StrictHostKeyChecking=accept-new",
            "-o",
            f"UserKnownHostsFile={self.store.settings.known_hosts_file}",
            "-o",
            f"LogLevel={log_level}",
        ]
        if use_mux:
            sock = self._mux_socket_path(ssh_cfg)
            args.extend(
                [
                    "-o",
                    "ControlMaster=auto",
                    "-o",
                    f"ControlPath={sock}",
                    "-o",
                    "ControlPersist=90s",
                ]
            )
        if no_stdin:
            args.append("-n")
        args.append(f"{ssh_cfg.user}@{ssh_cfg.host}")
        return args

    async def _run_command_once(
        self,
        ssh_cfg: SSHConfig,
        cmd: str,
        *,
        stdin_bytes: Optional[bytes] = None,
        timeout: int = 60,
        on_line: Optional[LogCallback] = None,
        connect_timeout: int = 20,
        connection_attempts: int = 2,
        use_mux: bool = False,
        log_level: str = "INFO",
    ) -> SSHResult:
        args = self._base_args(
            ssh_cfg,
            no_stdin=stdin_bytes is None,
            connect_timeout=connect_timeout,
            connection_attempts=connection_attempts,
            use_mux=use_mux,
            log_level=log_level,
        )
        args.append(cmd)

        proc = await asyncio.create_subprocess_exec(
            *args,
            stdin=asyncio.subprocess.PIPE if stdin_bytes is not None else asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )

        stdout_lines: list[str] = []
        stderr_lines: list[str] = []

        async def _pump(stream: Optional[asyncio.StreamReader], bucket: list[str], is_err: bool) -> None:
            if stream is None:
                return
            while True:
                raw = await stream.readline()
                if not raw:
                    break
                text = raw.decode("utf-8", errors="replace").rstrip("\r\n")
                bucket.append(text)
                if on_line is not None:
                    if is_err and not text:
                        continue
                    await _emit(on_line, f"[stderr] {text}" if is_err else text)

        async def _feed() -> None:
            if stdin_bytes is not None and proc.stdin is not None:
                try:
                    proc.stdin.write(stdin_bytes)
                    await proc.stdin.drain()
                except (BrokenPipeError, ConnectionResetError):
                    pass
                finally:
                    proc.stdin.close()

        try:
            await asyncio.wait_for(
                asyncio.gather(
                    _feed(),
                    _pump(proc.stdout, stdout_lines, False),
                    _pump(proc.stderr, stderr_lines, True),
                    proc.wait(),
                ),
                timeout=timeout,
            )
        except asyncio.TimeoutError as exc:
            proc.kill()
            await proc.wait()
            raise SSHError(f"SSH 命令超时（{timeout}s）: {ssh_cfg.user}@{ssh_cfg.host}") from exc

        return SSHResult(
            returncode=proc.returncode or 0,
            stdout="\n".join(stdout_lines),
            stderr="\n".join(stderr_lines),
        )

    async def run_command(
        self,
        ssh_cfg: SSHConfig,
        cmd: str,
        *,
        stdin_bytes: Optional[bytes] = None,
        timeout: int = 60,
        on_line: Optional[LogCallback] = None,
        check: bool = False,
        retries: int = 0,
        connect_timeout: int = 20,
        connection_attempts: int = 2,
        retry_delay: float = 1.5,
        use_mux: bool = False,
        log_level: str = "INFO",
    ) -> SSHResult:
        attempts = max(0, int(retries)) + 1
        last_exc: Optional[Exception] = None
        result: Optional[SSHResult] = None

        for idx in range(attempts):
            attempt_mux = use_mux and (idx + 1 < attempts)
            try:
                result = await self._run_command_once(
                    ssh_cfg,
                    cmd,
                    stdin_bytes=stdin_bytes,
                    timeout=timeout,
                    on_line=on_line,
                    connect_timeout=connect_timeout,
                    connection_attempts=connection_attempts,
                    use_mux=attempt_mux,
                    log_level=log_level,
                )
            except SSHError as exc:
                last_exc = exc
                if use_mux:
                    self._clear_mux_socket(ssh_cfg)
                if idx + 1 < attempts:
                    await asyncio.sleep(retry_delay)
                    continue
                raise

            if (
                result.returncode == 255
                and idx + 1 < attempts
                and not _is_non_retryable_ssh_stderr(result.stderr)
            ):
                if use_mux:
                    self._clear_mux_socket(ssh_cfg)
                await asyncio.sleep(retry_delay)
                continue
            break

        if result is None:
            raise last_exc or SSHError(f"SSH 命令执行失败: {ssh_cfg.user}@{ssh_cfg.host}")

        if check and result.returncode != 0:
            msg = format_ssh_failure(result, ssh_cfg)
            raise SSHError(f"SSH 命令失败（{result.returncode}）: {msg}")
        return result

    async def stream_file_to_command(
        self,
        ssh_cfg: SSHConfig,
        local_path: Path,
        remote_cmd: str,
        *,
        timeout: int = 600,
        on_progress: Optional[LogCallback] = None,
    ) -> SSHResult:
        total_bytes = local_path.stat().st_size
        args = self._base_args(ssh_cfg, no_stdin=False)
        args.append(remote_cmd)

        proc = await asyncio.create_subprocess_exec(
            *args,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )

        stdout_lines: list[str] = []
        stderr_lines: list[str] = []

        async def _writer() -> None:
            assert proc.stdin is not None
            sent = 0
            last_report = time.monotonic()
            last_pct = -10
            started = last_report
            chunk_size = 256 * 1024
            try:
                with local_path.open("rb") as fh:
                    while True:
                        chunk = fh.read(chunk_size)
                        if not chunk:
                            break
                        proc.stdin.write(chunk)
                        await proc.stdin.drain()
                        sent += len(chunk)
                        if on_progress and total_bytes > 0:
                            now = time.monotonic()
                            pct = int(sent * 100 / total_bytes)
                            if (pct - last_pct >= 15) or (now - last_report >= 3.0) or sent == total_bytes:
                                elapsed = max(now - started, 0.001)
                                speed_mb = (sent / 1048576.0) / elapsed
                                await _emit(
                                    on_progress,
                                    f"  传输进度: {sent / 1048576.0:.1f} / {total_bytes / 1048576.0:.1f} MB ({pct}%, {speed_mb:.1f} MB/s)",
                                )
                                last_pct = pct
                                last_report = now
            except (BrokenPipeError, ConnectionResetError):
                pass
            finally:
                try:
                    proc.stdin.close()
                except Exception:
                    pass

        async def _reader(stream: Optional[asyncio.StreamReader], bucket: list[str]) -> None:
            if stream is None:
                return
            while True:
                raw = await stream.readline()
                if not raw:
                    break
                bucket.append(raw.decode("utf-8", errors="replace").rstrip("\r\n"))

        try:
            await asyncio.wait_for(
                asyncio.gather(
                    _writer(),
                    _reader(proc.stdout, stdout_lines),
                    _reader(proc.stderr, stderr_lines),
                    proc.wait(),
                ),
                timeout=timeout,
            )
        except asyncio.TimeoutError as exc:
            proc.kill()
            await proc.wait()
            raise SSHError(f"SSH 流式传输超时（{timeout}s）") from exc

        return SSHResult(
            returncode=proc.returncode or 0,
            stdout="\n".join(stdout_lines),
            stderr="\n".join(stderr_lines),
        )

    async def upload_file(
        self,
        ssh_cfg: SSHConfig,
        local_path: Path,
        remote_path: str,
        *,
        mode: Optional[str] = None,
        timeout: int = 300,
        on_progress: Optional[LogCallback] = None,
    ) -> None:
        q_remote = shlex.quote(remote_path)
        remote_cmd = f"umask 077 && cat > {q_remote}"
        if mode:
            remote_cmd += f" && chmod {shlex.quote(mode)} {q_remote}"
        res = await self.stream_file_to_command(
            ssh_cfg,
            local_path,
            remote_cmd,
            timeout=timeout,
            on_progress=on_progress,
        )
        if res.returncode != 0:
            err = res.stderr.strip() or res.stdout.strip() or f"exit {res.returncode}"
            raise SSHError(f"上传文件到 {remote_path} 失败: {err}")
