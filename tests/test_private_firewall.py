from __future__ import annotations

import os
import subprocess
from pathlib import Path


def test_forwarding_rules_preserve_reply_traffic(tmp_path: Path) -> None:
    fake = tmp_path / "iptables"
    log = tmp_path / "calls"
    fake.write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$FIREWALL_TEST_LOG"\n[ "$1" != "-C" ]\n')
    fake.chmod(0o755)
    config = tmp_path / "config"
    config.write_text(
        "MISE_BIND_ADDRESS=192.168.10.2\nMISE_HTTPS_PORT=8443\n"
        "MISE_TRUSTED_CIDR=192.168.10.0/24\nMISE_LAN_INTERFACE=eth0\n"
    )
    env = {**os.environ, "PATH": f"{tmp_path}:{os.environ['PATH']}",
           "MISE_CONFIG_FILE": str(config), "FIREWALL_TEST_LOG": str(log)}
    subprocess.run(["sh", "scripts/private-firewall.sh"], env=env, check=True)
    inserted = [line for line in log.read_text().splitlines() if line.startswith("-I ")]
    assert len(inserted) == 2
    assert all("--ctdir ORIGINAL" in line and "--ctorigdstport 8443" in line for line in inserted)
    assert any("! -s 192.168.10.0/24" in line for line in inserted)
    assert any("! -i eth0" in line for line in inserted)
