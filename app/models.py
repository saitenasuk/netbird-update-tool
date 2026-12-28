"""Pydantic models and validation helpers for nodes, keys, and API requests."""

from __future__ import annotations

import re
from typing import Literal, Optional
from urllib.parse import urlparse

from pydantic import BaseModel, Field, field_validator, model_validator

ControlServiceName = Literal["management", "dashboard", "signal", "relay"]
NodeRole = Literal["control_center", "client"]
ImageMode = Literal["controller_push", "registry_proxy"]
DownloadMode = Literal["relay_push", "direct"]
InstallMode = Literal["auto", "apt", "script"]

ALL_CONTROL_SERVICES: tuple[ControlServiceName, ...] = (
    "management",
    "dashboard",
    "signal",
    "relay",
)
CORE_CONTROL_SERVICES: tuple[ControlServiceName, ...] = (
    "management",
    "signal",
    "relay",
)

NODE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,40}$")
KEY_NAME_RE = re.compile(r"^[a-zA-Z0-9._-]{1,64}$")
SSH_USER_RE = re.compile(r"^[a-zA-Z0-9._-]{1,32}$")
STACK_NAME_RE = re.compile(r"^[a-zA-Z0-9._-]{1,64}$")
TIMESTAMP_RE = re.compile(r"^\d{8}-\d{6}$")
VERSION_RE = re.compile(r"^[0-9][a-zA-Z0-9.+~_-]{0,40}$")
REGISTRY_PROXY_RE = re.compile(r"^[a-zA-Z0-9.-]+(?::[0-9]{1,5})?(?:/[a-zA-Z0-9._-]+)*$")


def normalize_registry_proxy(value: str) -> str:
    raw = (value or "").strip()
    if not raw:
        return ""
    if "://" in raw:
        parsed = urlparse(raw)
        host = parsed.netloc
        path = parsed.path.strip("/")
        raw = f"{host}/{path}" if path else host
    raw = raw.strip("/")
    if not REGISTRY_PROXY_RE.match(raw):
        raise ValueError(
            "registry_proxy 格式无效，请填写如 127.0.0.1:5000 或 hub.example.com"
        )
    return raw


class SSHConfig(BaseModel):
    host: str = Field(..., min_length=1, max_length=253)
    port: int = Field(default=22, ge=1, le=65535)
    user: str = Field(default="root", min_length=1, max_length=32)
    key_name: str = Field(default="nbtool-ed25519", min_length=1, max_length=64)
    sudo: bool = False

    @field_validator("host")
    @classmethod
    def validate_host(cls, v: str) -> str:
        s = v.strip()
        if not s or s.startswith("-") or any(ch.isspace() or ord(ch) < 32 for ch in s):
            raise ValueError("SSH 主机地址格式无效")
        if any(ch in s for ch in ";|&$`\\'\"()<>"):
            raise ValueError("SSH 主机地址包含非法字符")
        return s

    @field_validator("user")
    @classmethod
    def validate_user(cls, v: str) -> str:
        s = v.strip()
        if not SSH_USER_RE.match(s):
            raise ValueError("SSH 用户名格式无效")
        return s

    @field_validator("key_name")
    @classmethod
    def validate_key_name(cls, v: str) -> str:
        s = v.strip()
        if not KEY_NAME_RE.match(s) or ".." in s or "/" in s or "\\" in s:
            raise ValueError("SSH 密钥名格式无效")
        return s


class ControlCenterConfig(BaseModel):
    compose_dir: str = Field(default="/opt/netbird", min_length=1, max_length=256)
    stack_name: str = Field(default="netbird", min_length=1, max_length=64)
    data_dir: str = Field(default="/opt/netbird/management", min_length=1, max_length=256)
    backup_dir: str = Field(default="/opt/netbird/backups", min_length=1, max_length=256)
    backup_keep: int = Field(default=7, ge=1, le=100)
    services: list[ControlServiceName] = Field(
        default_factory=lambda: list(ALL_CONTROL_SERVICES)
    )
    platform: Literal["linux/amd64", "linux/arm64"] = "linux/amd64"
    image_mode: ImageMode = "controller_push"
    registry_proxy: str = ""

    @field_validator("compose_dir", "data_dir", "backup_dir")
    @classmethod
    def validate_abs_path(cls, v: str) -> str:
        s = v.strip().rstrip("/")
        if not s or not s.startswith("/") or "\n" in s or "\x00" in s:
            raise ValueError("路径必须是绝对路径")
        return s

    @field_validator("stack_name")
    @classmethod
    def validate_stack_name(cls, v: str) -> str:
        s = v.strip()
        if not STACK_NAME_RE.match(s):
            raise ValueError("Compose 项目名格式无效")
        return s

    @field_validator("services")
    @classmethod
    def validate_services(cls, v: list[ControlServiceName]) -> list[ControlServiceName]:
        deduped: list[ControlServiceName] = []
        for svc in v:
            if svc not in deduped:
                deduped.append(svc)
        if not deduped:
            raise ValueError("至少选择一个控制中心组件")
        return deduped

    @field_validator("registry_proxy")
    @classmethod
    def validate_proxy(cls, v: str) -> str:
        return normalize_registry_proxy(v)

    @model_validator(mode="after")
    def check_proxy_mode(self) -> "ControlCenterConfig":
        if self.image_mode == "registry_proxy" and not self.registry_proxy:
            raise ValueError("使用 Registry 反代模式时必须填写 registry_proxy 地址")
        return self


class ClientConfig(BaseModel):
    download_mode: DownloadMode = "relay_push"
    install_mode: InstallMode = "auto"
    detach: bool = True


class NodeConfig(BaseModel):
    id: str = Field(..., min_length=1, max_length=40)
    name: str = Field(..., min_length=1, max_length=80)
    ssh: SSHConfig
    roles: list[NodeRole] = Field(default_factory=lambda: ["client"])
    control_center: Optional[ControlCenterConfig] = None
    client: Optional[ClientConfig] = None
    note: str = Field(default="", max_length=240)

    @field_validator("id")
    @classmethod
    def validate_id(cls, v: str) -> str:
        s = v.strip()
        if not NODE_ID_RE.match(s):
            raise ValueError("节点 ID 仅允许字母、数字、下划线和短横线（1-40 位）")
        return s

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        s = v.strip()
        if not s:
            raise ValueError("节点名称不能为空")
        return s

    @field_validator("roles")
    @classmethod
    def validate_roles(cls, v: list[NodeRole]) -> list[NodeRole]:
        deduped: list[NodeRole] = []
        for role in v:
            if role not in deduped:
                deduped.append(role)
        if not deduped:
            raise ValueError("至少选择一个节点角色")
        return deduped

    @model_validator(mode="after")
    def ensure_role_configs(self) -> "NodeConfig":
        if "control_center" in self.roles and self.control_center is None:
            self.control_center = ControlCenterConfig()
        if "client" in self.roles and self.client is None:
            self.client = ClientConfig()
        return self


class LoginRequest(BaseModel):
    password: str = Field(..., min_length=1, max_length=256)


class KeyGenerateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=64)
    comment: str = Field(default="nbtool", max_length=80)

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        s = v.strip()
        if not KEY_NAME_RE.match(s) or ".." in s or "/" in s or "\\" in s:
            raise ValueError("密钥名仅允许字母、数字、点、下划线和短横线")
        return s


class KeyImportRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=64)
    private_key: str = Field(..., min_length=20, max_length=16384)

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        s = v.strip()
        if not KEY_NAME_RE.match(s) or ".." in s or "/" in s or "\\" in s:
            raise ValueError("密钥名仅允许字母、数字、点、下划线和短横线")
        return s


class UpgradeControlRequest(BaseModel):
    node_id: Optional[str] = None
    services: Optional[list[ControlServiceName]] = None
    allow_skew: bool = False
    force: bool = False


class RollbackControlRequest(BaseModel):
    node_id: str
    timestamp: str
    restore_data: bool = False

    @field_validator("timestamp")
    @classmethod
    def validate_ts(cls, v: str) -> str:
        s = v.strip()
        if not TIMESTAMP_RE.match(s):
            raise ValueError("备份时间戳格式无效（应为 YYYYMMDD-HHMMSS）")
        return s


class UpgradeClientRequest(BaseModel):
    node_ids: list[str] = Field(..., min_length=1)
    target_version: Optional[str] = None
    force: bool = False

    @field_validator("target_version")
    @classmethod
    def validate_ver(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        s = v.strip().lstrip("v")
        if not s:
            return None
        if not VERSION_RE.match(s):
            raise ValueError("目标版本号格式无效")
        return s


class UpgradeAllRequest(BaseModel):
    allow_skew: bool = False
    force: bool = False
    control_services: Optional[list[ControlServiceName]] = None
    client_node_ids: Optional[list[str]] = None
