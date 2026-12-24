import sqlite3
from pathlib import Path

import pytest
from mise_api.backup import BackupConfig, BackupError, BackupManager
from mise_api.backup_bundle import create_bundle, verify_bundle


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
    assert not list(destination.iterdir())


def test_asset_symlink_prevents_publication(tmp_path: Path) -> None:
    config, snapshot, destination = setup_snapshot(tmp_path)
    asset = config.data_dir / "synthetic/asset.txt"
    asset.unlink()
    asset.symlink_to(tmp_path / "outside")
    with pytest.raises(OSError):
        create_bundle(config, snapshot, destination)
    assert not list(destination.iterdir())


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
