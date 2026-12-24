from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path


def fake_iptables(directory: Path, initial_rules: list[str] | None = None) -> tuple[Path, Path]:
    binary = directory / "iptables"
    state = directory / "firewall-rules.json"
    log = directory / "firewall-calls"
    state.write_text(json.dumps(initial_rules or []))
    binary.write_text(
        "#!/usr/bin/env python3\n"
        "import json, os, sys\n"
        "args=sys.argv[1:]\n"
        "with open(os.environ['FIREWALL_TEST_LOG'], 'a') as f: f.write(' '.join(args) + '\\n')\n"
        "if args[:2] == ['-nL', 'DOCKER-USER']: raise SystemExit(0)\n"
        "state=os.environ['FIREWALL_TEST_STATE']\n"
        "rules=json.load(open(state))\n"
        "action=args[0]\n"
        "rule=' '.join(args[3:] if action == '-I' else args[2:])\n"
        "if action == '-C': raise SystemExit(0 if rule in rules else 1)\n"
        "if action == '-I':\n"
        "    if os.environ.get('FIREWALL_TEST_DROP_INSERT') != '1': rules.insert(0, rule)\n"
        "elif action == '-D':\n"
        "    if rule in rules: rules.remove(rule)\n"
        "else: raise SystemExit(2)\n"
        "json.dump(rules, open(state, 'w'))\n"
    )
    binary.chmod(0o755)
    return state, log


def config_file(directory: Path, retired: str = "") -> Path:
    config = directory / "config"
    config.write_text(
        "MISE_BIND_ADDRESS=192.168.10.2\nMISE_HTTP_PORT=8080\n"
        f"MISE_RETIRED_LISTENER_PORTS='{retired}'\n"
        "MISE_TRUSTED_CIDR=192.168.10.0/24\nMISE_LAN_INTERFACE=eth0\n"
    )
    return config


def run_firewall(directory: Path, config: Path, state: Path, log: Path, **extra: str) -> subprocess.CompletedProcess[str]:
    env = {
        **os.environ,
        "PATH": f"{directory}:{os.environ['PATH']}",
        "MISE_CONFIG_FILE": str(config),
        "FIREWALL_TEST_STATE": str(state),
        "FIREWALL_TEST_LOG": str(log),
        **extra,
    }
    return subprocess.run(["sh", "scripts/private-firewall.sh"], check=False, env=env, capture_output=True, text=True)


def test_firewall_installs_and_verifies_lan_rules_with_empty_retired_default(tmp_path: Path) -> None:
    state, log = fake_iptables(tmp_path, ["-p tcp --dport 9090 -j ACCEPT"])
    result = run_firewall(tmp_path, config_file(tmp_path), state, log)
    assert result.returncode == 0, result.stderr
    rules = json.loads(state.read_text())
    assert "-p tcp --dport 9090 -j ACCEPT" in rules
    assert sum("--ctorigdstport 8080" in rule for rule in rules) == 2
    calls = log.read_text().splitlines()
    assert sum(line.startswith("-C DOCKER-USER ") and "--ctorigdstport 8080" in line for line in calls) >= 4
    assert not any("--ctorigdstport 8443" in line for line in calls)


def test_firewall_removes_only_intentionally_retired_port_rules(tmp_path: Path) -> None:
    retired = [
        "-p tcp -m conntrack --ctorigdst 192.168.10.2 --ctorigdstport 8443 ! -s 192.168.10.0/24 -j DROP",
        "-p tcp -m conntrack --ctorigdst 192.168.10.2 --ctorigdstport 8443 ! -i eth0 -j DROP",
        "-p tcp --dport 9090 -j ACCEPT",
    ]
    state, log = fake_iptables(tmp_path, retired)
    result = run_firewall(tmp_path, config_file(tmp_path, "8443"), state, log)
    assert result.returncode == 0, result.stderr
    rules = json.loads(state.read_text())
    assert "-p tcp --dport 9090 -j ACCEPT" in rules
    assert not any("--ctorigdstport 8443" in rule for rule in rules)
    assert sum("--ctorigdstport 8080" in rule for rule in rules) == 2


def test_active_listener_cannot_also_be_retired_and_firewall_is_unchanged(tmp_path: Path) -> None:
    state, log = fake_iptables(tmp_path, ["-p tcp --dport 9090 -j ACCEPT"])
    before = state.read_text()
    result = run_firewall(tmp_path, config_file(tmp_path, "8080"), state, log)
    assert result.returncode != 0
    assert "retired listener port" in result.stderr
    assert state.read_text() == before
    calls = log.read_text().splitlines() if log.exists() else []
    assert not any(line.startswith(("-I ", "-D ")) for line in calls)


def test_firewall_verification_failure_prevents_success(tmp_path: Path) -> None:
    state, log = fake_iptables(tmp_path)
    result = run_firewall(tmp_path, config_file(tmp_path), state, log, FIREWALL_TEST_DROP_INSERT="1")
    assert result.returncode != 0
    assert "Required Docker forwarding restriction is missing" in result.stderr


def test_firewall_allows_a_separate_single_host_proxy_source(tmp_path: Path) -> None:
    state, log = fake_iptables(tmp_path)
    config = config_file(tmp_path)
    config.write_text(config.read_text().replace("192.168.10.0/24", "192.168.10.1/32"))
    result = run_firewall(tmp_path, config, state, log)
    assert result.returncode == 0, result.stderr
    assert any("! -s 192.168.10.1/32 -j DROP" in rule for rule in json.loads(state.read_text()))
