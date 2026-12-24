"""Verify and publish a received bundle into the protected generation directory."""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import os
import shutil
import stat
import tempfile
from pathlib import Path

from mise_api.backup import SNAPSHOT_PATTERN, BackupConfig, BackupError, _sync_directory
from mise_api.backup_bundle import verify_bundle


def _copy_tree(source_fd: int, target: Path) -> None:
    target.mkdir(mode=0o700)
    with os.scandir(source_fd) as entries:
        for entry in entries:
            info = entry.stat(follow_symlinks=False)
            if stat.S_ISDIR(info.st_mode):
                child = os.open(entry.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=source_fd)
                try:
                    _copy_tree(child, target / entry.name)
                finally:
                    os.close(child)
            elif stat.S_ISREG(info.st_mode):
                descriptor = os.open(entry.name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=source_fd)
                with os.fdopen(descriptor, "rb") as input_file:
                    if not stat.S_ISREG(os.fstat(input_file.fileno()).st_mode):
                        raise BackupError("incoming file changed type")
                    with (target / entry.name).open("xb") as output:
                        shutil.copyfileobj(input_file, output, 1024 * 1024)
                        output.flush()
                        os.fsync(output.fileno())
            else:
                raise BackupError("incoming bundle contains a non-regular entry")


def _bundle_digests(root: Path) -> dict[str, tuple[int, str]]:
    result: dict[str, tuple[int, str]] = {}
    for path in root.rglob("*"):
        if path.is_symlink():
            raise BackupError("bundle contains a symbolic link")
        if path.is_dir():
            continue
        if not path.is_file():
            raise BackupError("bundle contains a non-regular entry")
        digest = hashlib.sha256()
        size = 0
        with path.open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(block)
                size += len(block)
        result[path.relative_to(root).as_posix()] = (size, digest.hexdigest())
    return result


def publish(incoming: Path, generations: Path, snapshot_id: str) -> Path:
    if not SNAPSHOT_PATTERN.fullmatch(snapshot_id):
        raise BackupError("invalid snapshot identifier")
    if incoming.is_symlink() or generations.is_symlink() or not incoming.is_dir() or not generations.is_dir():
        raise BackupError("incoming and generation roots must be regular directories")
    target = generations / snapshot_id
    if target.is_symlink() or (target.exists() and not target.is_dir()):
        raise BackupError("existing generation is unsafe")
    incoming_fd = os.open(incoming, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        bundle_fd = os.open(snapshot_id, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=incoming_fd)
    finally:
        os.close(incoming_fd)
    stage = Path(tempfile.mkdtemp(prefix=".mise-publish-", dir=generations))
    try:
        with os.scandir(bundle_fd) as entries:
            if {entry.name for entry in entries} != {snapshot_id, "assets", "READY"}:
                raise BackupError("incoming bundle has an unexpected shape")
        marker_fd = os.open("READY", os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=bundle_fd)
        with os.fdopen(marker_fd, "rb") as marker:
            if not stat.S_ISREG(os.fstat(marker.fileno()).st_mode) or marker.read(128) != f"{snapshot_id}\n".encode():
                raise BackupError("incoming completion marker is invalid")
        for name in (snapshot_id, "assets"):
            child = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=bundle_fd)
            try:
                _copy_tree(child, stage / name)
            finally:
                os.close(child)
        with tempfile.TemporaryDirectory(prefix="mise-verify-") as temporary:
            root = Path(temporary)
            verify_bundle(BackupConfig(root / "db" / "database", root / "data", stage), stage, snapshot_id)
        if target.exists():
            with tempfile.TemporaryDirectory(prefix="mise-verify-existing-") as temporary:
                root = Path(temporary)
                verify_bundle(BackupConfig(root / "db" / "database", root / "data", target), target, snapshot_id)
            if _bundle_digests(stage) != _bundle_digests(target):
                raise BackupError("generation already exists with different content")
            return target
        for path in stage.rglob("*"):
            path.chmod(0o555 if path.is_dir() else 0o444)
        for path in sorted((p for p in stage.rglob("*") if p.is_dir()), key=lambda p: len(p.parts), reverse=True):
            _sync_directory(path)
        stage.chmod(0o555)
        _sync_directory(stage)
        try:
            os.rename(stage, target)
        except OSError:
            if not target.exists():
                raise
            with tempfile.TemporaryDirectory(prefix="mise-verify-existing-") as temporary:
                root = Path(temporary)
                verify_bundle(BackupConfig(root / "db" / "database", root / "data", target), target, snapshot_id)
            if _bundle_digests(stage) != _bundle_digests(target):
                raise BackupError("generation already exists with different content")
            return target
        _sync_directory(generations)
        return target
    finally:
        os.close(bundle_fd)
        if stage.exists():
            stage.chmod(0o700)
            for path in stage.rglob("*"):
                if path.is_dir():
                    path.chmod(0o700)
            shutil.rmtree(stage)


def process(incoming: Path, processing: Path, generations: Path) -> int:
    """Claim complete transfers, then verify, publish and remove only claimed input."""
    if any(path.is_symlink() or not path.is_dir() for path in (incoming, processing, generations)):
        raise BackupError("backup roots must be regular directories")
    lock_fd = os.open(processing / ".publish.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    failures = 0
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        for candidate in incoming.iterdir():
            if not SNAPSHOT_PATTERN.fullmatch(candidate.name) or candidate.is_symlink() or not candidate.is_dir():
                continue
            marker = candidate / "READY"
            claimed = processing / candidate.name
            if marker.is_symlink() or not marker.is_file():
                continue
            if claimed.exists() or claimed.is_symlink():
                failures += 1
                continue
            os.rename(candidate, claimed)
        for candidate in processing.iterdir():
            if not SNAPSHOT_PATTERN.fullmatch(candidate.name) or candidate.is_symlink() or not candidate.is_dir():
                continue
            try:
                publish(processing, generations, candidate.name)
                shutil.rmtree(candidate)
                print(f"published {candidate.name}")
            except (BackupError, OSError, ValueError) as error:
                failures += 1
                print(f"publication failed for {candidate.name}: {error}")
    finally:
        os.close(lock_fd)
    return failures


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("incoming", type=Path)
    parser.add_argument("generations", type=Path)
    parser.add_argument("snapshot", nargs="?")
    parser.add_argument("--processing", type=Path)
    args = parser.parse_args()
    try:
        if args.processing:
            if args.snapshot:
                parser.error("snapshot cannot be combined with --processing")
            return 1 if process(args.incoming, args.processing, args.generations) else 0
        if not args.snapshot:
            parser.error("snapshot or --processing is required")
        print(publish(args.incoming, args.generations, args.snapshot))
    except (BackupError, OSError, ValueError) as error:
        parser.exit(1, f"backup publication failed: {error}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
