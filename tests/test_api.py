from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


def _make_client(tmp_path: Path, password: str = "topsecret") -> TestClient:
    cfg = Settings(bind="127.0.0.1", port=8770, password=password, data_dir=tmp_path, github_token="")
    return TestClient(create_app(cfg))


def test_auth_protection_and_login_flow(tmp_path: Path) -> None:
    client = _make_client(tmp_path, password="my-test-password")

    # Public endpoints
    assert client.get("/api/health").json()["status"] == "ok"
    assert client.get("/").status_code == 200
    assert client.get("/api/auth/status").json()["authenticated"] is False

    # Protected endpoints reject unauthenticated calls
    assert client.get("/api/nodes").status_code == 401
    assert client.get("/api/keys").status_code == 401

    # Wrong password rejected
    assert client.post("/api/auth/login", json={"password": "wrong"}).status_code == 401

    # Correct password grants session cookie
    ok = client.post("/api/auth/login", json={"password": "my-test-password"})
    assert ok.status_code == 200
    assert client.get("/api/auth/status").json()["authenticated"] is True
    assert client.get("/api/nodes").json() == {"nodes": []}

    # Node CRUD
    payload = {
        "id": "node-client",
        "name": "客户端示例",
        "ssh": {"host": "127.0.0.1", "port": 22, "user": "ubuntu", "key_name": "nbtool-ed25519", "sudo": True},
        "roles": ["client"],
        "client": {"download_mode": "direct", "install_mode": "auto", "detach": True},
    }
    res = client.post("/api/nodes", json=payload)
    assert res.status_code == 201
    assert len(client.get("/api/nodes").json()["nodes"]) == 1

    # Duplicate rejected
    assert client.post("/api/nodes", json=payload).status_code == 409

    # Update & delete
    payload["name"] = "海外客户端"
    assert client.put("/api/nodes/node-client", json=payload).status_code == 200
    assert client.get("/api/nodes").json()["nodes"][0]["name"] == "海外客户端"
    assert client.delete("/api/nodes/node-client").status_code == 200
    assert client.get("/api/nodes").json()["nodes"] == []

    # Logout clears session
    assert client.post("/api/auth/logout").status_code == 200
    assert client.get("/api/nodes").status_code == 401


def test_rate_limit_after_repeated_failures(tmp_path: Path) -> None:
    client = _make_client(tmp_path, password="correct-password")
    for _ in range(5):
        assert client.post("/api/auth/login", json={"password": "bad"}).status_code == 401
    assert client.post("/api/auth/login", json={"password": "correct-password"}).status_code == 429
