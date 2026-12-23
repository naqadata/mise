"""Validate and unpack untrusted application source into a private staging tree.

This is not a deployment interface or an execution sandbox. The caller must
create an empty staging directory inaccessible to untrusted concurrent writers.
"""

from __future__ import annotations

import shutil
import tarfile
from pathlib import Path, PurePosixPath

MAX_FILES = 10000
MAX_FILE_BYTES = 32 * 1024 * 1024
MAX_TOTAL_BYTES = 256 * 1024 * 1024
ROOT_FILES = {"package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "requirements.lock"}
SOURCE_TREES = {"apps/web", "services/api/mise_api", "contracts"}


class ArchiveError(ValueError):
    pass


def allowed_path(name: str, is_dir: bool) -> bool:
    path = PurePosixPath(name)
    if not name or name.startswith("/") or "\\" in name or any(part in {".", ".."} for part in name.split("/")):
        return False
    normalized = str(path)
    if normalized != name.rstrip("/"):
        return False
    if normalized in ROOT_FILES:
        return not is_dir
    return any(
        normalized == tree or normalized.startswith(tree + "/") or (is_dir and tree.startswith(normalized + "/"))
        for tree in SOURCE_TREES
    )


def unpack(archive: Path, destination: Path) -> None:
    if destination.is_symlink() or not destination.is_dir() or any(destination.iterdir()):
        raise ArchiveError("staging directory must be an empty non-symlink directory")
    count = 0
    total = 0
    seen: set[str] = set()
    try:
        with tarfile.open(archive, mode="r|*") as stream:
            for entry in stream:
                count += 1
                name = entry.name.rstrip("/")
                if count > MAX_FILES or name in seen:
                    raise ArchiveError("too many entries or duplicate path")
                seen.add(name)
                if not (entry.isfile() or entry.isdir()) or not allowed_path(entry.name, entry.isdir()):
                    raise ArchiveError(f"disallowed archive entry: {entry.name!r}")
                if entry.size < 0 or entry.size > MAX_FILE_BYTES:
                    raise ArchiveError("file exceeds staging size limit")
                total += entry.size
                if total > MAX_TOTAL_BYTES:
                    raise ArchiveError("archive exceeds staging size limit")
                target = destination.joinpath(*PurePosixPath(name).parts)
                if entry.isdir():
                    target.mkdir(parents=True, exist_ok=True, mode=0o700)
                else:
                    target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                    source = stream.extractfile(entry)
                    if source is None:
                        raise ArchiveError("unable to read archive member")
                    with target.open("xb") as output:
                        shutil.copyfileobj(source, output, length=1024 * 1024)
                    target.chmod(0o600)
    except (tarfile.TarError, OSError, EOFError) as error:
        raise ArchiveError(f"unable to stage archive: {error}") from error
