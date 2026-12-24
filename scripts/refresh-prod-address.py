#!/usr/bin/env python3
"""Refresh the guest listener and proxy source from its default route."""

import ipaddress
import json
import os
import shlex
import subprocess
import sys
import tempfile
from pathlib import Path


def refresh(path: Path, route: list[dict[str, str]]) -> bool:
    if path.is_symlink() or not path.is_file():
        raise ValueError("Expected a regular guest-local config")
    if len(route) != 1 or route[0].get("dev") != "eth0":
        raise ValueError("Unexpected default route; no configuration changed")
    address = ipaddress.ip_address(route[0].get("prefsrc", ""))
    gateway = ipaddress.ip_address(route[0].get("gateway", ""))
    if any(
        value.version != 4 or not value.is_private or value.is_loopback or value.is_link_local
        or value.is_multicast or value.is_unspecified
        for value in (address, gateway)
    ) or address == gateway:
        raise ValueError("Expected private IPv4 guest and gateway addresses")
    lines = path.read_text().splitlines()
    replacements = {"MISE_BIND_ADDRESS": str(address), "MISE_TRUSTED_CIDR": f"{gateway}/32"}
    for key, value in replacements.items():
        matches = [i for i, line in enumerate(lines) if line.startswith(key + "=")]
        if len(matches) != 1:
            raise ValueError(f"Expected exactly one {key} assignment")
        lines[matches[0]] = f"{key}={shlex.quote(value)}"
    contents = "\n".join(lines) + "\n"
    if contents == path.read_text():
        return False
    descriptor, name = tempfile.mkstemp(prefix=".private.env.", dir=path.parent)
    try:
        os.fchmod(descriptor, 0o600)
        with os.fdopen(descriptor, "w") as output:
            output.write(contents)
            output.flush()
            os.fsync(output.fileno())
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)
    return True


def apply_current_route(path: Path) -> bool:
    if os.geteuid() != 0:
        raise SystemExit("Run as root")
    route = json.loads(subprocess.check_output(["ip", "-j", "-4", "route", "get", "1.1.1.1"], text=True))
    return refresh(path, route)


def main() -> None:
    path = Path(os.environ.get("MISE_CONFIG_FILE", "/opt/mise/private.env"))
    if sys.argv[1:] == ["--apply"]:
        changed = apply_current_route(path)
        print("Guest address configuration updated" if changed else "Guest address configuration is current")
        return
    if sys.argv[1:]:
        raise ValueError("usage: refresh-prod-address.py [--apply]")
    subprocess.run(
        ["sh", "/opt/mise/deploy-tools/current/scripts/private-release-remote.sh", "refresh"],
        env={**os.environ, "MISE_CONFIG_FILE": str(path)},
        check=True,
    )


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        print(f"Address refresh failed: {error}", file=sys.stderr)
        raise SystemExit(1) from error
