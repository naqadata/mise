"""Create missing leaf directories without changing existing ownership or permissions."""
import os
import stat
from pathlib import Path


def required(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise SystemExit(f"{name} is required")
    return value


try:
    uid, gid = int(required("MISE_UID")), int(required("MISE_GID"))
except ValueError as error:
    raise SystemExit("MISE_UID and MISE_GID must be numeric") from error
if uid <= 0 or gid <= 0:
    raise SystemExit("MISE_UID and MISE_GID must be non-root")
specs = [
    ("MISE_DB_HOST_DIR", uid, gid, 0o750),
    ("MISE_DATA_HOST_DIR", uid, gid, 0o750),
    ("MISE_BACKUP_HOST_DIR", uid, gid, 0o700),
    ("MISE_SECRET_HOST_DIR", os.geteuid(), gid, 0o750),
    ("MISE_CADDY_DATA_DIR", os.geteuid(), os.getegid(), 0o700),
    ("MISE_CADDY_CONFIG_DIR", os.geteuid(), os.getegid(), 0o700),
]
paths = []
for key, owner, group, mode in specs:
    path = Path(required(key))
    if not path.is_absolute() or path.is_symlink() or not path.parent.is_dir() or path.parent.resolve() != path.parent:
        raise SystemExit(f"{key} requires an absolute leaf under an existing non-symlink parent")
    if any(path == other or path in other.parents or other in path.parents for other in paths):
        raise SystemExit("Deployment paths must not overlap")
    paths.append(path)
    if not path.exists():
        path.mkdir(mode=mode)
        os.chown(path, owner, group)
        os.chmod(path, mode)
    info = path.stat()
    actual_mode = stat.S_IMODE(info.st_mode)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != owner or info.st_gid != group or actual_mode & ~mode or actual_mode & 0o700 != 0o700:
        raise SystemExit(f"{key} has unexpected ownership or permissions; inspect it manually")
print("Private deployment directories are ready")
