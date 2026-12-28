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


def test_probe_cache_and_stream_endpoints(tmp_path: Path, monkeypatch) -> None:
    import asyncio
    import json
    import app.probe as probe_mod

    client = _make_client(tmp_path, password="pw")

    assert client.get("/api/probe/cached").status_code == 401
    assert client.get("/api/probe/stream").status_code == 401

    assert client.post("/api/auth/login", json={"password": "pw"}).status_code == 200

    for nid in ("slow-node", "fast-node"):
        res = client.post(
            "/api/nodes",
            json={
                "id": nid,
                "name": nid,
                "ssh": {"host": "127.0.0.1", "port": 22, "user": "root", "key_name": "nbtool-ed25519"},
                "roles": ["client"],
            },
        )
        assert res.status_code == 201

    async def fake_probe_node(_ssh, node):
        await asyncio.sleep(0.05 if node.id == "slow-node" else 0.0)
        return {
            "node_id": node.id,
            "name": node.name,
            "roles": list(node.roles),
            "online": True,
            "error": "",
            "control_center": None,
            "client": {"cli_version": "0.86.1", "service_active": "active", "arch": "amd64"},
            "probed_at": "2026-12-28T15:00:00+00:00",
        }

    monkeypatch.setattr(probe_mod, "probe_node", fake_probe_node)

    events = []
    with client.stream("GET", "/api/probe/stream") as resp:
        assert resp.status_code == 200
        for line in resp.iter_lines():
            if line.startswith("data: "):
                events.append(json.loads(line[6:]))

    assert events[0]["type"] == "start"
    assert events[0]["total"] == 2
    probe_events = [e for e in events if e["type"] == "probe"]
    assert [e["node_id"] for e in probe_events] == ["fast-node", "slow-node"]
    assert events[-1]["type"] == "done"

    cached = client.get("/api/probe/cached")
    assert cached.status_code == 200
    assert set(cached.json()["probes"].keys()) == {"fast-node", "slow-node"}

    # Subset streaming via node_ids query param
    subset_events = []
    with client.stream("GET", "/api/probe/stream?node_ids=fast-node") as resp:
        assert resp.status_code == 200
        for line in resp.iter_lines():
            if line.startswith("data: "):
                subset_events.append(json.loads(line[6:]))
    assert subset_events[0]["total"] == 1
    assert [e["node_id"] for e in subset_events if e["type"] == "probe"] == ["fast-node"]
