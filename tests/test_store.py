from __future__ import annotations

from pathlib import Path

import pytest

from app.config import Settings
from app.models import NodeConfig, normalize_registry_proxy
from app.store import Store


def _make_store(tmp_path: Path) -> Store:
    cfg = Settings(bind="127.0.0.1", port=8770, password="secret", data_dir=tmp_path, github_token="")
    return Store(cfg)


def test_node_crud_and_persistence(tmp_path: Path) -> None:
    store = _make_store(tmp_path)
    node = NodeConfig(
        id="node-control",
        name="控制中心示例",
        ssh={"host": "127.0.0.1", "port": 22, "user": "root", "key_name": "nbtool-ed25519"},
        roles=["control_center", "client"],
    )
    store.create_node(node)
    loaded = store.list_nodes()
    assert len(loaded) == 1
    assert loaded[0].id == "node-control"
    assert loaded[0].control_center is not None
    assert loaded[0].control_center.image_mode == "controller_push"
    assert loaded[0].client is not None
    assert loaded[0].client.download_mode == "relay_push"

    with pytest.raises(ValueError, match="已存在"):
        store.create_node(node)

    updated = node.model_copy(update={"name": "控制中心节点"})
    store.update_node("node-control", updated)
    assert store.get_node("node-control").name == "控制中心节点"

    assert store.delete_node("node-control") is True
    assert store.delete_node("node-control") is False
    assert store.list_nodes() == []


def test_validation_rejects_traversal_and_bad_proxy() -> None:
    with pytest.raises(ValueError):
        NodeConfig(
            id="bad/id",
            name="Bad",
            ssh={"host": "1.2.3.4"},
            roles=["client"],
        )
    with pytest.raises(ValueError):
        NodeConfig(
            id="ok-id",
            name="Bad key",
            ssh={"host": "1.2.3.4", "key_name": "../etc/passwd"},
            roles=["client"],
        )
    with pytest.raises(ValueError):
        NodeConfig(
            id="ok-proxy",
            name="Missing proxy",
            ssh={"host": "1.2.3.4"},
            roles=["control_center"],
            control_center={"image_mode": "registry_proxy", "registry_proxy": ""},
        )
    assert normalize_registry_proxy("https://127.0.0.1:5000/") == "127.0.0.1:5000"
    assert normalize_registry_proxy("hub.example.com/mirror/") == "hub.example.com/mirror"


def test_key_generate_and_delete_protection(tmp_path: Path) -> None:
    store = _make_store(tmp_path)
    meta = store.generate_key("test-ed25519", "ci-test")
    assert meta["name"] == "test-ed25519"
    assert meta["public_key"].startswith("ssh-ed25519 ")
    assert (store.key_path("test-ed25519")).stat().st_mode & 0o777 == 0o600

    store.create_node(
        NodeConfig(
            id="n1",
            name="Node 1",
            ssh={"host": "10.0.0.1", "key_name": "test-ed25519"},
            roles=["client"],
        )
    )
    keys = store.list_keys()
    assert keys[0]["referenced_by"] == ["n1"]

    with pytest.raises(ValueError, match="正被节点引用"):
        store.delete_key("test-ed25519")

    store.delete_node("n1")
    store.delete_key("test-ed25519")
    assert store.list_keys() == []


def test_probe_cache_persistence_and_delete_cleanup(tmp_path: Path) -> None:
    store = _make_store(tmp_path)
    store.create_node(
        NodeConfig(
            id="n1",
            name="Node 1",
            ssh={"host": "10.0.0.1", "key_name": "nbtool-ed25519"},
            roles=["client"],
        )
    )
    store.create_node(
        NodeConfig(
            id="n2",
            name="Node 2",
            ssh={"host": "10.0.0.2", "key_name": "nbtool-ed25519"},
            roles=["client"],
        )
    )

    assert store.read_probe_cache() == {}
    store.save_probe_result("n1", {"node_id": "n1", "online": True})
    assert store.read_probe_cache() == {"n1": {"node_id": "n1", "online": True}}

    store.save_probe_batch(
        {
            "n2": {"node_id": "n2", "online": False},
            "stale": {"node_id": "stale", "online": False},
        },
        valid_node_ids={"n1", "n2"},
    )
    cached = store.read_probe_cache()
    assert set(cached.keys()) == {"n1", "n2"}

    store.delete_node("n1")
    assert set(store.read_probe_cache().keys()) == {"n2"}


def test_probe_cache_preserves_last_good_snapshot_on_error(tmp_path: Path) -> None:
    store = _make_store(tmp_path)
    store.create_node(
        NodeConfig(
            id="sg",
            name="Singapore",
            ssh={"host": "10.0.0.3", "key_name": "nbtool-ed25519"},
            roles=["client"],
        )
    )

    good = {
        "node_id": "sg",
        "name": "Singapore",
        "roles": ["client"],
        "online": True,
        "error": "",
        "control_center": None,
        "client": {"cli_version": "0.86.1", "netbird_ip": "100.75.0.185/16", "service_active": "active"},
        "probed_at": "2026-12-28T16:00:00+00:00",
    }
    store.save_probe_result("sg", good)

    failed = {
        "node_id": "sg",
        "name": "Singapore",
        "roles": ["client"],
        "online": False,
        "error": "客户端探测失败: SSH 握手阶段连接被远端或中间网络重置（10.0.0.3:22，exit 255）",
        "control_center": None,
        "client": None,
        "probed_at": "2026-12-28T16:15:00+00:00",
    }
    merged = store.save_probe_result("sg", failed)
    assert merged["online"] is False
    assert "exit 255" in merged["error"]
    assert merged["stale_snapshot"] is True
    assert merged["last_ok_at"] == "2026-12-28T16:00:00+00:00"
    assert merged["client"] == good["client"]

    # Subsequent healthy probe replaces snapshot and clears stale_snapshot
    recovered = store.save_probe_result("sg", {**good, "probed_at": "2026-12-28T16:20:00+00:00"})
    assert "stale_snapshot" not in recovered
    assert recovered["online"] is True
