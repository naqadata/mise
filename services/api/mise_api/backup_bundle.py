"""Stage a verified SQLite snapshot together with its inventoried assets."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import stat
import tempfile
from pathlib import Path

from mise_api.backup import BackupConfig, BackupError, BackupManager, operation_lock

SNAPSHOT_PATTERN = re.compile(r"snapshot-[0-9]{8}T[0-9]{12}Z-[0-9a-f]{12}\Z")


def _copy_asset(source: Path, relative: str, destination: Path, size: int, digest: str) -> None:
    parts = Path(relative).parts
    if not parts or Path(relative).as_posix() != relative or any(p in {".", ".."} for p in parts):
        raise BackupError("asset path is not canonical")
    directory = os.open(source, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for part in parts[:-1]:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            os.close(directory)
            directory = child
        target = destination.joinpath(*parts)
        target.parent.mkdir(parents=True, exist_ok=True)
        descriptor = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        hasher = hashlib.sha256()
        count = 0
        with os.fdopen(descriptor, "rb") as source_file:
            if not stat.S_ISREG(os.fstat(source_file.fileno()).st_mode):
                raise BackupError(f"asset is not a regular file: {relative}")
            with target.open("xb") as output:
                while block := source_file.read(1024 * 1024):
                    output.write(block)
                    hasher.update(block)
                    count += len(block)
                output.flush()
                os.fsync(output.fileno())
        if count != size or hasher.hexdigest() != digest:
            raise BackupError(f"asset no longer matches the snapshot: {relative}")
    finally:
        os.close(directory)


def verify_bundle(config: BackupConfig, bundle: Path, snapshot_id: str) -> None:
    """Verify the snapshot and require exactly the inventoried, unmodified asset files."""
    if bundle.is_symlink() or not bundle.is_dir():
        raise BackupError("bundle must be a regular directory")
    snapshot = BackupManager(BackupConfig(config.database_path, config.data_dir, bundle)).verify(snapshot_id)
    if {item.name for item in bundle.iterdir()} != {snapshot_id, "assets"}:
        raise BackupError("bundle contains unexpected files")
    assets = bundle / "assets"
    if assets.is_symlink() or not assets.is_dir():
        raise BackupError("bundle asset directory is missing or unsafe")
    entries = json.loads((snapshot / "assets.json").read_text())["assets"]
    expected = {entry["path"]: entry for entry in entries}
    found: set[str] = set()
    for path in assets.rglob("*"):
        if path.is_symlink():
            raise BackupError("bundle contains a symbolic link")
        if path.is_dir():
            continue
        name = path.relative_to(assets).as_posix()
        entry = expected.get(name)
        if entry is None or not path.is_file():
            raise BackupError("bundle contains an unexpected asset")
        digest = hashlib.sha256()
        with path.open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(block)
        if path.stat().st_size != entry["size"] or digest.hexdigest() != entry["sha256"]:
            raise BackupError(f"bundle asset checksum mismatch: {name}")
        found.add(name)
    if found != set(expected):
        raise BackupError("bundle is missing an inventoried asset")


def _tree_size(root: Path) -> int:
    total = 0
    for path in root.rglob("*"):
        if path.is_symlink():
            raise BackupError("retained bundle contains a symbolic link")
        if path.is_file():
            total += path.stat().st_size
        elif not path.is_dir():
            raise BackupError("retained bundle contains a special file")
    return total


def prune_bundles(root: Path, *, keep: int, max_bytes: int) -> list[str]:
    """Keep newest complete bundles within count and byte limits."""
    if keep < 1 or max_bytes < 1:
        raise BackupError("bundle retention limits must be positive")
    if root.is_symlink() or not root.is_dir():
        raise BackupError("bundle retention root must be a regular directory")
    candidates = sorted(
        (path for path in root.iterdir() if SNAPSHOT_PATTERN.fullmatch(path.name) and path.is_dir() and not path.is_symlink()),
        key=lambda path: path.name,
        reverse=True,
    )
    retained: list[Path] = []
    removed: list[str] = []
    retained_bytes = 0
    for bundle in candidates:
        size = _tree_size(bundle)
        if len(retained) < keep and retained_bytes + size <= max_bytes:
            retained.append(bundle)
            retained_bytes += size
            continue
        for child in bundle.rglob("*"):
            if child.is_dir() and not child.is_symlink():
                child.chmod(0o700)
            elif child.is_file() and not child.is_symlink():
                child.chmod(0o600)
        bundle.chmod(0o700)
        shutil.rmtree(bundle)
        removed.append(bundle.name)
    return removed


def create_bundle(
    config: BackupConfig, snapshot_id: str, destination: Path, *, keep: int = 2, max_bytes: int = 2 * 1024**3
) -> Path:
    """Publish a bundle only after its asset bytes match the immutable inventory."""
    manager = BackupManager(config)
    snapshot = manager.verify(snapshot_id)
    if destination.is_symlink() or not destination.is_dir():
        raise BackupError("bundle destination must be an existing regular directory")
    root = destination.resolve()
    for protected in (config.data_dir.resolve(), config.database_path.resolve().parent, config.backup_dir.resolve()):
        if root == protected or root in protected.parents or protected in root.parents:
            raise BackupError("bundle destination must not overlap production data or snapshots")
    published = root / snapshot_id
    if published.exists() or published.is_symlink():
        raise BackupError("bundle already exists")
    stage = Path(tempfile.mkdtemp(prefix=".mise-bundle-", dir=root))
    try:
        with operation_lock(config.database_path):
            snapshot = manager.verify(snapshot_id)
            entries = json.loads((snapshot / "assets.json").read_text())["assets"]
            shutil.copytree(snapshot, stage / snapshot_id)
            (stage / snapshot_id).chmod(0o700)
            assets = stage / "assets"
            assets.mkdir(mode=0o700)
            for entry in entries:
                _copy_asset(config.data_dir, entry["path"], assets, entry["size"], entry["sha256"])
            verify_bundle(config, stage, snapshot_id)
            if _tree_size(stage) > max_bytes:
                raise BackupError("new bundle exceeds the configured local storage limit")
            if published.exists() or published.is_symlink():
                raise BackupError("bundle already exists")
            os.rename(stage, published)
            prune_bundles(root, keep=keep, max_bytes=max_bytes)
        return published
    finally:
        if stage.exists():
            shutil.rmtree(stage)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("create", "verify"))
    parser.add_argument("snapshot")
    parser.add_argument("destination", type=Path)
    parser.add_argument("--keep", type=int, default=int(os.environ.get("MISE_BACKUP_BUNDLE_RETENTION", "2")))
    parser.add_argument("--max-bytes", type=int, default=int(os.environ.get("MISE_BACKUP_BUNDLE_MAX_BYTES", str(2 * 1024**3))))
    args = parser.parse_args()
    try:
        config = BackupConfig.from_environment()
        if args.command == "create":
            print(create_bundle(config, args.snapshot, args.destination, keep=args.keep, max_bytes=args.max_bytes))
        else:
            verify_bundle(config, args.destination, args.snapshot)
            print("bundle verified")
    except (BackupError, OSError, ValueError) as error:
        parser.exit(1, f"backup bundle failed: {error}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
