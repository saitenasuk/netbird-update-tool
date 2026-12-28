"""Cookie-based session authentication with brute-force cooldown."""

from __future__ import annotations

import hmac
import os
import secrets
import time
from collections import defaultdict
from typing import Optional

from fastapi import HTTPException, Request, Response
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer

from app.config import Settings

SESSION_COOKIE = "nbtool_session"
MAX_FAILED_ATTEMPTS = 5
COOLDOWN_SECONDS = 60


class AuthManager:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._secret = self._load_or_create_secret()
        self._serializer = URLSafeTimedSerializer(self._secret, salt="nbtool-auth-v2")
        self._failures: dict[str, list[float]] = defaultdict(list)

    def _load_or_create_secret(self) -> str:
        path = self.settings.session_secret_file
        if path.exists():
            data = path.read_text(encoding="utf-8").strip()
            if len(data) >= 32:
                return data
        self.settings.ensure_dirs()
        secret = secrets.token_hex(32)
        tmp = path.with_suffix(".tmp")
        fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(secret)
        except Exception:
            try:
                tmp.unlink()
            except OSError:
                pass
            raise
        os.replace(tmp, path)
        return secret

    def _client_ip(self, request: Request) -> str:
        return request.client.host if request.client else "unknown"

    def _prune_failures(self, ip: str, now: float) -> list[float]:
        recent = [ts for ts in self._failures.get(ip, []) if now - ts < COOLDOWN_SECONDS]
        if recent:
            self._failures[ip] = recent
        else:
            self._failures.pop(ip, None)
        return recent

    def check_rate_limit(self, request: Request) -> None:
        ip = self._client_ip(request)
        now = time.monotonic()
        recent = self._prune_failures(ip, now)
        if len(recent) >= MAX_FAILED_ATTEMPTS:
            wait = int(COOLDOWN_SECONDS - (now - recent[0])) + 1
            raise HTTPException(
                status_code=429,
                detail=f"密码错误次数过多，请 {max(wait, 1)} 秒后再试",
            )

    def verify_password(self, request: Request, candidate: str) -> bool:
        if not self.settings.auth_enabled:
            return True
        self.check_rate_limit(request)
        ok = hmac.compare_digest(
            candidate.encode("utf-8"),
            self.settings.password.encode("utf-8"),
        )
        ip = self._client_ip(request)
        if ok:
            self._failures.pop(ip, None)
            return True
        self._failures[ip].append(time.monotonic())
        return False

    def create_session_cookie(self, response: Response) -> None:
        token = self._serializer.dumps({"u": "admin", "n": secrets.token_hex(8)})
        response.set_cookie(
            key=SESSION_COOKIE,
            value=token,
            httponly=True,
            samesite="lax",
            max_age=self.settings.session_ttl_seconds,
            path="/",
        )

    def clear_session_cookie(self, response: Response) -> None:
        response.delete_cookie(key=SESSION_COOKIE, path="/")

    def is_authenticated(self, request: Request) -> bool:
        if not self.settings.auth_enabled:
            return True
        token = request.cookies.get(SESSION_COOKIE)
        if not token:
            return False
        try:
            payload = self._serializer.loads(token, max_age=self.settings.session_ttl_seconds)
            return isinstance(payload, dict) and payload.get("u") == "admin"
        except (BadSignature, SignatureExpired):
            return False

    def require_auth(self, request: Request) -> None:
        if not self.is_authenticated(request):
            raise HTTPException(status_code=401, detail="请先登录控制台")


def get_auth_manager(request: Request) -> AuthManager:
    auth: Optional[AuthManager] = getattr(request.app.state, "auth", None)
    if auth is None:
        raise RuntimeError("AuthManager not initialized")
    return auth
