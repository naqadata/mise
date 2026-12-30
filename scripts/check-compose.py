from __future__ import annotations

import ipaddress
import json
import re
import subprocess
import sys

OVERLAYS = {"dev": "compose.dev.yaml", "prod": "compose.prod.yaml"}


def fail(message: str) -> None:
    raise SystemExit(message)


def main() -> int:
    if len(sys.argv) != 2 or sys.argv[1] not in OVERLAYS:
        fail("usage: check-compose.py dev|prod")
    overlay = OVERLAYS[sys.argv[1]]
    result = subprocess.run(
        [
            "docker",
            "compose",
            "-f",
            "compose.yaml",
            "-f",
            overlay,
            "config",
            "--format",
            "json",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    config = json.loads(result.stdout)
    services = config.get("services", {})
    project_name = config.get("name", "")
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", project_name) or set(services) != {"api"}:
        fail("Compose must use a valid dedicated project name with only the API service")
    api = services["api"]
    user = str(api.get("user", ""))
    try:
        uid = int(user.split(":", 1)[0])
    except ValueError:
        fail("API container user must be a numeric non-root UID")
    if uid == 0 or not api.get("read_only"):
        fail("API container must run non-root with a read-only root filesystem")
    if "ALL" not in api.get("cap_drop", []):
        fail("API container must drop all Linux capabilities")
    if "no-new-privileges:true" not in api.get("security_opt", []):
        fail("API container must disable privilege escalation")

    ports = api.get("ports", [])
    if len(ports) != 1 or ports[0].get("target") != 8000:
        fail("only the API port may be published; no database listener is allowed")
    try:
        address = ipaddress.ip_address(ports[0].get("host_ip", ""))
    except ValueError:
        fail("published API port must bind to a specific IP address")
    if address.is_unspecified or not (address.is_loopback or address.is_private):
        fail(
            "published API port must bind to loopback or a specific private LAN address"
        )

    mounts = {mount.get("target"): mount for mount in api.get("volumes", [])}
    for target in ("/var/lib/mise/db", "/var/lib/mise/data", "/var/lib/mise/backups"):
        if target not in mounts or mounts[target].get("type") != "bind":
            fail(f"required local bind path is missing: {target}")
    if any("secret" in target.lower() for target in mounts):
        fail("the API must not receive the future worker's secret mount")

    environment = api.get("environment", {})
    hosts = str(environment.get("MISE_ALLOWED_HOSTS", "")).split(",")
    origins = str(environment.get("MISE_ALLOWED_ORIGINS", "")).split(",")
    if not hosts or not origins or any("*" in item for item in hosts + origins):
        fail("Host and Origin configuration must use exact non-wildcard allowlists")
    try:
        retention = int(environment.get("MISE_BACKUP_RETENTION", 0))
    except (TypeError, ValueError):
        fail("backup retention must be an integer")
    if retention < 1:
        fail("backup retention must keep at least one complete snapshot")
    print(f"{sys.argv[1]} Compose configuration passed local boundary checks")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
