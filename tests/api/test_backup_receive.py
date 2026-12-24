import shutil
import sqlite3
from pathlib import Path

import pytest
from mise_api.backup import BackupConfig, BackupError, BackupManager
from mise_api.backup_bundle import create_bundle
from mise_api.backup_receive import process, publish


def prepared(root: Path) -> tuple[Path, Path, str]:
    db = root / "db" / "db.sqlite3"
    db.parent.mkdir()
    with sqlite3.connect(db) as connection:
        connection.execute("CREATE TABLE receipts(id TEXT)")
        connection.execute("INSERT INTO receipts VALUES ('synthetic')")
    data = root / "data"
    data.mkdir()
    (data / "synthetic.txt").write_text("synthetic asset")
    config = BackupConfig(db, data, root / "snapshots")
    snapshot = BackupManager(config).create()
    bundles = root / "bundles"
    bundles.mkdir()
    bundle = create_bundle(config, snapshot.name, bundles)
    incoming, generations = root / "incoming", root / "generations"
    incoming.mkdir()
    generations.mkdir()
    shutil.copytree(bundle, incoming / snapshot.name)
    (incoming / snapshot.name / "READY").write_text(snapshot.name + "\n")
    return incoming, generations, snapshot.name


def test_publish_verified_generation_read_only(tmp_path: Path) -> None:
    incoming, generations, snapshot = prepared(tmp_path)
    published = publish(incoming, generations, snapshot)
    assert (published / "assets/synthetic.txt").read_text() == "synthetic asset"
    assert published.stat().st_mode & 0o222 == 0
    assert (published / "assets/synthetic.txt").stat().st_mode & 0o222 == 0
    with sqlite3.connect(published / snapshot / "database.sqlite3") as connection:
        assert connection.execute("SELECT id FROM receipts").fetchone() == ("synthetic",)
    # The sender may lose the READY acknowledgement after remote publication.
    # An exact replay is acknowledged without replacing the immutable generation.
    assert publish(incoming, generations, snapshot) == published
    assert (published / "assets/synthetic.txt").read_text() == "synthetic asset"


def test_damaged_bundle_is_not_published(tmp_path: Path) -> None:
    incoming, generations, snapshot = prepared(tmp_path)
    (incoming / snapshot / "assets/synthetic.txt").write_text("damaged")
    with pytest.raises(BackupError, match="checksum mismatch"):
        publish(incoming, generations, snapshot)
    assert not list(generations.iterdir())


def test_verified_replay_with_different_content_cannot_replace_generation(tmp_path: Path) -> None:
    incoming, generations, snapshot = prepared(tmp_path)
    published = publish(incoming, generations, snapshot)

    alternate = tmp_path / "alternate"
    database_dir = alternate / "db"
    database_dir.mkdir(parents=True)
    database = database_dir / "db.sqlite3"
    with sqlite3.connect(database) as connection:
        connection.execute("CREATE TABLE receipts(id TEXT)")
        connection.execute("INSERT INTO receipts VALUES ('different-synthetic-receipt')")
    data = alternate / "data"
    data.mkdir()
    (data / "synthetic.txt").write_text("different verified asset")
    config = BackupConfig(database, data, alternate / "snapshots")
    alternate_id = BackupManager(config).create().name
    alternate_root = alternate / "bundle-root"
    alternate_root.mkdir()
    alternate_bundle = create_bundle(config, alternate_id, alternate_root)
    (alternate_bundle / alternate_id).rename(alternate_bundle / snapshot)

    replay = incoming / snapshot
    shutil.rmtree(replay)
    shutil.copytree(alternate_bundle, replay)
    (replay / "READY").write_text(snapshot + "\n")
    with pytest.raises(BackupError, match="already exists with different content"):
        publish(incoming, generations, snapshot)
    assert (published / "assets/synthetic.txt").read_text() == "synthetic asset"
    with sqlite3.connect(published / snapshot / "database.sqlite3") as connection:
        assert connection.execute("SELECT id FROM receipts").fetchone() == ("synthetic",)


def test_incoming_symlink_is_not_published(tmp_path: Path) -> None:
    incoming, generations, snapshot = prepared(tmp_path)
    asset = incoming / snapshot / "assets/synthetic.txt"
    asset.unlink()
    asset.symlink_to(tmp_path / "other")
    with pytest.raises(BackupError, match="non-regular"):
        publish(incoming, generations, snapshot)
    assert not list(generations.iterdir())


def test_process_claims_verified_input_and_removes_only_received_copy(tmp_path: Path) -> None:
    incoming, generations, snapshot = prepared(tmp_path)
    processing = tmp_path / "processing"
    processing.mkdir()
    assert process(incoming, processing, generations) == 0
    assert not (incoming / snapshot).exists()
    assert not (processing / snapshot).exists()
    assert (generations / snapshot / "assets/synthetic.txt").read_text() == "synthetic asset"


def test_process_quarantines_invalid_input(tmp_path: Path) -> None:
    incoming, generations, snapshot = prepared(tmp_path)
    processing = tmp_path / "processing"
    processing.mkdir()
    (incoming / snapshot / "assets/synthetic.txt").write_text("corrupted")
    assert process(incoming, processing, generations) == 1
    assert (processing / snapshot).is_dir()
    assert not list(generations.iterdir())
