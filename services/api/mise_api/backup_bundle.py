"""Stage a verified SQLite snapshot together with its inventoried assets."""

from __future__ import annotations

import argparse
import fcntl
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
STATE_DIR = ".bundle-state"
DEFAULT_RESERVE_BYTES = 128 * 1024**2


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


def _state_path(root: Path, snapshot_id: str) -> Path:
    return root / STATE_DIR / f"{snapshot_id}.state"


def _set_bundle_state_unlocked(root: Path, snapshot_id: str, state: str) -> None:
    if not SNAPSHOT_PATTERN.fullmatch(snapshot_id) or state not in {"pending", "active", "transferred"}:
        raise BackupError("invalid bundle state")
    state_dir = root / STATE_DIR
    state_dir.mkdir(mode=0o700, exist_ok=True)
    if state_dir.is_symlink() or not state_dir.is_dir():
        raise BackupError("bundle state directory is unsafe")
    target = _state_path(root, snapshot_id)
    temporary = state_dir / f".{snapshot_id}.{os.getpid()}.tmp"
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, "w") as output:
        output.write(state + "\n")
        output.flush()
        os.fsync(output.fileno())
    os.replace(temporary, target)


def set_bundle_state(root: Path, snapshot_id: str, state: str) -> None:
    if root.is_symlink() or not root.is_dir():
        raise BackupError("bundle state root must be a regular directory")
    descriptor = os.open(root / ".bundle-retention.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX)
        _set_bundle_state_unlocked(root, snapshot_id, state)
    finally:
        fcntl.flock(descriptor, fcntl.LOCK_UN)
        os.close(descriptor)


def _bundle_state(root: Path, snapshot_id: str) -> str:
    state = _state_path(root, snapshot_id)
    if state.is_symlink():
        raise BackupError("bundle state is unsafe")
    if not state.is_file():
        return "unknown"
    value = state.read_text().strip()
    return value if value in {"pending", "active", "transferred"} else "unknown"


def retryable_bundles(config: BackupConfig, root: Path) -> list[str]:
    """Recover interrupted transfers and return verified pending bundles oldest first."""
    if root.is_symlink() or not root.is_dir():
        raise BackupError("bundle retry root must be a regular directory")
    descriptor = os.open(root / ".bundle-retention.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX)
        candidates = sorted(
            (path for path in root.iterdir()
             if SNAPSHOT_PATTERN.fullmatch(path.name) and path.is_dir() and not path.is_symlink()),
            key=lambda path: path.name,
        )
        for bundle in candidates:
            if _bundle_state(root, bundle.name) == "active":
                _set_bundle_state_unlocked(root, bundle.name, "pending")
        pending = [bundle for bundle in candidates if _bundle_state(root, bundle.name) == "pending"]
        for bundle in pending:
            verify_bundle(config, bundle, bundle.name)
        return [bundle.name for bundle in pending]
    finally:
        fcntl.flock(descriptor, fcntl.LOCK_UN)
        os.close(descriptor)


def prune_bundles(root: Path, *, keep: int, max_bytes: int) -> list[str]:
    """Prune only older transferred bundles; keep the last recoverable copy."""
    if keep < 1 or max_bytes < 1:
        raise BackupError("bundle retention limits must be positive")
    if root.is_symlink() or not root.is_dir():
        raise BackupError("bundle retention root must be a regular directory")
    candidates = sorted(
        (path for path in root.iterdir() if SNAPSHOT_PATTERN.fullmatch(path.name) and path.is_dir() and not path.is_symlink()),
        key=lambda path: path.name,
        reverse=True,
    )
    latest = candidates[0] if candidates else None
    total_bytes = sum(_tree_size(path) for path in candidates)
    removed: list[str] = []
    count = len(candidates)
    for bundle in reversed(candidates):
        if count <= keep and total_bytes <= max_bytes:
            break
        if bundle == latest or _bundle_state(root, bundle.name) != "transferred":
            continue
        size = _tree_size(bundle)
        for child in bundle.rglob("*"):
            if child.is_dir() and not child.is_symlink():
                child.chmod(0o700)
            elif child.is_file() and not child.is_symlink():
                child.chmod(0o600)
        bundle.chmod(0o700)
        shutil.rmtree(bundle)
        _state_path(root, bundle.name).unlink(missing_ok=True)
        removed.append(bundle.name)
        count -= 1
        total_bytes -= size
    return removed


def preflight_capacity(root: Path, *, estimated_bytes: int, keep: int, max_bytes: int,
                       reserve_bytes: int = DEFAULT_RESERVE_BYTES, free_bytes: int | None = None) -> None:
    if estimated_bytes < 1 or reserve_bytes < 0:
        raise BackupError("invalid bundle size estimate or free-space reserve")
    if estimated_bytes > max_bytes:
        raise BackupError("new bundle exceeds the configured local storage limit")
    if free_bytes is None:
        free_bytes = shutil.disk_usage(root).free
    if estimated_bytes + reserve_bytes > free_bytes:
        raise BackupError("insufficient free disk capacity for the estimated bundle")
    current = [path for path in root.iterdir() if SNAPSHOT_PATTERN.fullmatch(path.name)
               and path.is_dir() and not path.is_symlink()]
    if keep == 1 and current:
        raise BackupError("retention limit is occupied by pending or protected recovery bundles")
    remaining_bytes = max_bytes - estimated_bytes
    if remaining_bytes > 0:
        prune_bundles(root, keep=max(1, keep - 1), max_bytes=remaining_bytes)
    current = [path for path in root.iterdir() if SNAPSHOT_PATTERN.fullmatch(path.name)
               and path.is_dir() and not path.is_symlink()]
    if len(current) + 1 > keep or sum(_tree_size(path) for path in current) + estimated_bytes > max_bytes:
        raise BackupError("retention limit is occupied by pending or protected recovery bundles")


def create_bundle(
    config: BackupConfig, snapshot_id: str, destination: Path, *, keep: int = 2, max_bytes: int = 2 * 1024**3,
    reserve_bytes: int = DEFAULT_RESERVE_BYTES,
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
    lock_fd = os.open(root / ".bundle-retention.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX)
        with operation_lock(config.database_path):
            snapshot = manager.verify(snapshot_id)
            entries = json.loads((snapshot / "assets.json").read_text())["assets"]
            estimate = _tree_size(snapshot) + sum(entry["size"] for entry in entries) + 1024 * 1024
            preflight_capacity(root, estimated_bytes=estimate, keep=keep, max_bytes=max_bytes,
                               reserve_bytes=reserve_bytes)
            stage = Path(tempfile.mkdtemp(prefix=".mise-bundle-", dir=root))
            try:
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
                _set_bundle_state_unlocked(root, snapshot_id, "pending")
            finally:
                if stage.exists():
                    shutil.rmtree(stage)
        return published
    finally:
        fcntl.flock(lock_fd, fcntl.LOCK_UN)
        os.close(lock_fd)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("create", "verify", "set-state", "prune", "retry-pending"))
    parser.add_argument("snapshot", nargs="?")
    parser.add_argument("destination", nargs="?", type=Path)
    parser.add_argument("--keep", type=int, default=int(os.environ.get("MISE_BACKUP_BUNDLE_RETENTION", "2")))
    parser.add_argument("--max-bytes", type=int, default=int(os.environ.get("MISE_BACKUP_BUNDLE_MAX_BYTES", str(2 * 1024**3))))
    parser.add_argument("--reserve-bytes", type=int, default=int(os.environ.get("MISE_BACKUP_BUNDLE_RESERVE_BYTES", str(DEFAULT_RESERVE_BYTES))))
    parser.add_argument("state", nargs="?", choices=("pending", "active", "transferred"))
    args = parser.parse_args()
    try:
        config = BackupConfig.from_environment()
        if args.command == "retry-pending":
            if not args.snapshot or args.destination or args.state:
                parser.error("retry-pending requires only a destination")
            for snapshot_id in retryable_bundles(config, Path(args.snapshot)):
                print(snapshot_id)
        elif args.command == "set-state":
            if not args.snapshot or not args.destination:
                parser.error("set-state requires a snapshot and destination")
            if not args.state:
                parser.error("set-state requires a state")
            set_bundle_state(args.destination, args.snapshot, args.state)
        elif args.command == "prune":
            if not args.snapshot or not args.destination:
                parser.error("prune requires a snapshot and destination")
            print("removed=" + ",".join(prune_bundles(args.destination, keep=args.keep, max_bytes=args.max_bytes)))
        elif args.command == "create":
            if not args.snapshot or not args.destination:
                parser.error("create requires a snapshot and destination")
            if args.state:
                set_bundle_state(args.destination, args.snapshot, args.state)
            else:
                print(create_bundle(config, args.snapshot, args.destination, keep=args.keep,
                                    max_bytes=args.max_bytes, reserve_bytes=args.reserve_bytes))
        else:
            if not args.snapshot or not args.destination:
                parser.error("verify requires a snapshot and destination")
            verify_bundle(config, args.destination, args.snapshot)
            print("bundle verified")
    except (BackupError, OSError, ValueError) as error:
        parser.exit(1, f"backup bundle failed: {error}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
