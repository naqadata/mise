import sqlite3
from pathlib import Path

import pytest
from mise_api.backup import BackupConfig, BackupError, BackupManager
from mise_api.backup_bundle import (
    create_bundle,
    preflight_capacity,
    prune_bundles,
    retryable_bundles,
    set_bundle_state,
    verify_bundle,
)


def setup_snapshot(root: Path) -> tuple[BackupConfig, str, Path]:
    database = root / "db" / "mise.sqlite3"
    database.parent.mkdir()
    with sqlite3.connect(database) as connection:
        connection.execute("CREATE TABLE receipts (id TEXT)")
        connection.execute("INSERT INTO receipts VALUES ('synthetic-receipt')")
    data = root / "data"
    (data / "synthetic").mkdir(parents=True)
    (data / "synthetic" / "asset.txt").write_text("synthetic asset")
    config = BackupConfig(database, data, root / "snapshots")
    snapshot = BackupManager(config).create()
    destination = root / "bundles"
    destination.mkdir()
    return config, snapshot.name, destination


def test_bundle_contains_verified_database_receipts_and_assets(tmp_path: Path) -> None:
    config, snapshot, destination = setup_snapshot(tmp_path)
    bundle = create_bundle(config, snapshot, destination)
    assert (bundle / "assets/synthetic/asset.txt").read_text() == "synthetic asset"
    with sqlite3.connect(bundle / snapshot / "database.sqlite3") as connection:
        assert connection.execute("SELECT id FROM receipts").fetchall() == [("synthetic-receipt",)]
        assert connection.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert connection.execute("PRAGMA foreign_key_check").fetchall() == []
    assert not list(destination.glob(".mise-bundle-*"))


def test_changed_asset_prevents_publication(tmp_path: Path) -> None:
    config, snapshot, destination = setup_snapshot(tmp_path)
    (config.data_dir / "synthetic/asset.txt").write_text("changed")
    with pytest.raises(BackupError, match="no longer matches"):
        create_bundle(config, snapshot, destination)
    assert not list(destination.glob("snapshot-*"))


def test_asset_symlink_prevents_publication(tmp_path: Path) -> None:
    config, snapshot, destination = setup_snapshot(tmp_path)
    asset = config.data_dir / "synthetic/asset.txt"
    asset.unlink()
    asset.symlink_to(tmp_path / "outside")
    with pytest.raises(OSError):
        create_bundle(config, snapshot, destination)
    assert not list(destination.glob("snapshot-*"))


def test_existing_bundle_is_never_replaced(tmp_path: Path) -> None:
    config, snapshot, destination = setup_snapshot(tmp_path)
    bundle = create_bundle(config, snapshot, destination)
    with pytest.raises(BackupError, match="already exists"):
        create_bundle(config, snapshot, destination)
    assert (bundle / "assets/synthetic/asset.txt").read_text() == "synthetic asset"


def test_bundle_verification_rejects_damaged_and_extra_assets(tmp_path: Path) -> None:
    config, snapshot, destination = setup_snapshot(tmp_path)
    bundle = create_bundle(config, snapshot, destination)
    verify_bundle(config, bundle, snapshot)
    asset = bundle / "assets/synthetic/asset.txt"
    asset.write_text("corrupted")
    with pytest.raises(BackupError, match="checksum mismatch"):
        verify_bundle(config, bundle, snapshot)
    asset.write_text("synthetic asset")
    (bundle / "assets/extra.txt").write_text("extra")
    with pytest.raises(BackupError, match="unexpected asset"):
        verify_bundle(config, bundle, snapshot)


def test_bundle_retention_bounds_count_and_bytes_and_preserves_unrelated_files(tmp_path: Path) -> None:
    root = tmp_path / "bundles"
    root.mkdir()
    names = [f"snapshot-20261224T01010{i}000000Z-123456abcdef" for i in range(4)]
    for name in names:
        (root / name).mkdir()
        (root / name / "asset.bin").write_bytes(b"x" * 4)
        set_bundle_state(root, name, "transferred")
    unrelated = root / "operator-note.txt"
    unrelated.write_text("keep")
    removed = prune_bundles(root, keep=2, max_bytes=8)
    assert removed == names[:2]
    assert sorted(path.name for path in root.iterdir() if path.is_dir() and path.name.startswith("snapshot-")) == names[2:]
    assert unrelated.read_text() == "keep"


def test_pending_and_active_bundles_are_never_pruned(tmp_path: Path) -> None:
    root = tmp_path / "bundles"
    root.mkdir()
    ids = [f"snapshot-20261224T01020{i}000000Z-123456abcdef" for i in range(3)]
    for snapshot in ids:
        (root / snapshot).mkdir()
        (root / snapshot / "asset.bin").write_bytes(b"x" * 4)
    set_bundle_state(root, ids[0], "transferred")
    set_bundle_state(root, ids[1], "active")
    set_bundle_state(root, ids[2], "pending")
    removed = prune_bundles(root, keep=1, max_bytes=4)
    assert removed == [ids[0]]
    assert (root / ids[1]).is_dir()
    assert (root / ids[2]).is_dir()


def test_retry_recovers_active_bundle_and_returns_pending_oldest_first(tmp_path: Path) -> None:
    config, first_id, destination = setup_snapshot(tmp_path)
    create_bundle(config, first_id, destination)
    set_bundle_state(destination, first_id, "active")
    second_id = BackupManager(config).create().name
    create_bundle(config, second_id, destination)
    assert retryable_bundles(config, destination) == [first_id, second_id]
    assert (destination / ".bundle-state" / f"{first_id}.state").read_text().strip() == "pending"


def test_retry_refuses_to_send_a_damaged_pending_bundle(tmp_path: Path) -> None:
    config, snapshot, destination = setup_snapshot(tmp_path)
    bundle = create_bundle(config, snapshot, destination)
    (bundle / "assets/synthetic/asset.txt").write_text("damaged")
    with pytest.raises(BackupError, match="checksum mismatch"):
        retryable_bundles(config, destination)


def test_preflight_refuses_low_free_space_before_any_staging(tmp_path: Path) -> None:
    root = tmp_path / "bundles"
    root.mkdir()
    with pytest.raises(BackupError, match="insufficient free disk capacity"):
        preflight_capacity(root, estimated_bytes=100, keep=2, max_bytes=1000,
                           reserve_bytes=50, free_bytes=149)
    assert list(root.iterdir()) == []


def test_preflight_does_not_delete_last_copy_to_make_room(tmp_path: Path) -> None:
    root = tmp_path / "bundles"
    root.mkdir()
    snapshot = "snapshot-20261224T010300000000Z-123456abcdef"
    bundle = root / snapshot
    bundle.mkdir()
    (bundle / "asset.bin").write_bytes(b"x" * 8)
    set_bundle_state(root, snapshot, "transferred")
    with pytest.raises(BackupError, match="retention limit is occupied"):
        preflight_capacity(root, estimated_bytes=8, keep=1, max_bytes=16,
                           reserve_bytes=0, free_bytes=100)
    assert (bundle / "asset.bin").read_bytes() == b"x" * 8


def test_successive_backups_prune_transferred_bundles_before_staging(tmp_path: Path) -> None:
    config, first_id, destination = setup_snapshot(tmp_path)
    first = create_bundle(config, first_id, destination, keep=2)
    set_bundle_state(destination, first_id, "transferred")

    second_id = BackupManager(config).create().name
    second = create_bundle(config, second_id, destination, keep=2)
    set_bundle_state(destination, second_id, "transferred")

    third_id = BackupManager(config).create().name
    third = create_bundle(config, third_id, destination, keep=2)
    set_bundle_state(destination, third_id, "transferred")

    assert not first.exists()
    assert second.is_dir()
    assert third.is_dir()
    assert (destination / ".bundle-state" / f"{third_id}.state").read_text().strip() == "transferred"
    verify_bundle(config, third, third_id)
    assert sorted(path.name for path in destination.iterdir()
                  if path.is_dir() and path.name.startswith("snapshot-")) == [second_id, third_id]


def test_bundle_retention_rejects_oversized_new_bundle(tmp_path: Path) -> None:
    config, snapshot, destination = setup_snapshot(tmp_path)
    with pytest.raises(BackupError, match="exceeds the configured local storage limit"):
        create_bundle(config, snapshot, destination, keep=2, max_bytes=1)
    assert not list(destination.glob("snapshot-*"))
