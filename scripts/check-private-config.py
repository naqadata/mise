"""Validate host-local production configuration before starting Compose."""
import ipaddress
import os
from pathlib import Path
from urllib.parse import urlsplit


def required(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise SystemExit(f"{name} is required")
    return value


for key in ("MISE_PROJECT_NAME", "MISE_IMAGE", "MISE_CADDY_IMAGE", "MISE_TLS_HOST"):
    required(key)
for key in ("MISE_UID", "MISE_GID", "MISE_BACKUP_RETENTION", "MISE_HTTPS_PORT"):
    value = required(key)
    if not value.isdecimal() or int(value) < 1 or (key == "MISE_HTTPS_PORT" and int(value) > 65535):
        raise SystemExit(f"{key} must be a valid positive integer")
try:
    address = ipaddress.ip_address(required("MISE_BIND_ADDRESS"))
except ValueError as error:
    raise SystemExit("MISE_BIND_ADDRESS must be an IP address") from error
if address.is_unspecified or not (address.is_private or address.is_loopback):
    raise SystemExit("MISE_BIND_ADDRESS must be a specific private or loopback address")
host = required("MISE_TLS_HOST").lower()
hosts = [item.strip().lower() for item in required("MISE_ALLOWED_HOSTS").split(",")]
origins = [item.strip() for item in required("MISE_ALLOWED_ORIGINS").split(",")]
if host not in hosts or any(not item or "*" in item or "/" in item for item in hosts):
    raise SystemExit("MISE_ALLOWED_HOSTS must contain the exact TLS hostname")
for origin in origins:
    parsed = urlsplit(origin)
    if parsed.scheme != "https" or parsed.hostname not in hosts or parsed.username or parsed.password or parsed.path or parsed.query or parsed.fragment or "*" in origin or parsed.port != int(os.environ["MISE_HTTPS_PORT"]):
        raise SystemExit("MISE_ALLOWED_ORIGINS must contain exact HTTPS origins")
relay = urlsplit(required("MISE_RELAY_ORIGIN"))
if relay.scheme != "https" or not relay.hostname or relay.username or relay.password or relay.path or relay.query or relay.fragment:
    raise SystemExit("MISE_RELAY_ORIGIN must be an HTTPS origin")
paths = []
for key in ("MISE_DB_HOST_DIR", "MISE_DATA_HOST_DIR", "MISE_BACKUP_HOST_DIR", "MISE_CADDYFILE", "MISE_CADDY_DATA_DIR", "MISE_CADDY_CONFIG_DIR", "MISE_SECRET_HOST_DIR"):
    path = Path(required(key))
    if not path.is_absolute() or not path.exists() or path.is_symlink():
        raise SystemExit(f"{key} must be an existing absolute non-symlink path")
    paths.append(path.resolve())
for index, path in enumerate(paths):
    for other in paths[index + 1:]:
        if path == other or path in other.parents or other in path.parents:
            raise SystemExit("Deployment paths must not overlap")
for name in ("siwc", "importer-token"):
    path = Path(os.environ["MISE_SECRET_HOST_DIR"]) / name
    if path.is_symlink() or not path.is_file() or path.stat().st_mode & 0o022:
        raise SystemExit(f"Secret file {name} must be a non-symlink regular file without group/other write access")
print("Private deployment configuration passed preflight validation")
