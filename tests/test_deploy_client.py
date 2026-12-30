from __future__ import annotations

import shlex
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import deploy


def test_default_revision_fetches_main_only_after_remote_and_clean_tree_checks(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MISE_DEPLOY_REMOTE", "git@example.test:owner/mise.git")
    calls: list[list[str]] = []

    def fake_run(args: list[str], *, capture: bool = False) -> str:
        calls.append(args)
        if args[:3] == ["git", "remote", "get-url"]:
            return "git@example.test:owner/mise.git"
        if args[:2] == ["git", "status"]:
            return ""
        if args[:3] == ["git", "rev-parse", "--verify"]:
            return "a" * 40
        return ""

    monkeypatch.setattr(deploy, "run", fake_run)
    assert deploy.revision(None) == "a" * 40
    assert ["git", "fetch", "--no-tags", "origin", "main"] in calls


def test_dirty_checkout_stops_before_fetch(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MISE_DEPLOY_REMOTE", "git@example.test:owner/mise.git")
    calls: list[list[str]] = []

    def fake_run(args: list[str], *, capture: bool = False) -> str:
        calls.append(args)
        return "git@example.test:owner/mise.git" if args[:3] == ["git", "remote", "get-url"] else " M README.md"

    monkeypatch.setattr(deploy, "run", fake_run)
    with pytest.raises(deploy.DeployError, match="working tree is not clean"):
        deploy.revision(None)
    assert len(calls) == 2


def test_explicit_revision_rejects_option_injection_before_git_fetch(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MISE_DEPLOY_REMOTE", "git@example.test:owner/mise.git")
    calls: list[list[str]] = []

    def fake_run(args: list[str], *, capture: bool = False) -> str:
        calls.append(args)
        return "git@example.test:owner/mise.git" if args[:3] == ["git", "remote", "get-url"] else ""

    monkeypatch.setattr(deploy, "run", fake_run)
    with pytest.raises(deploy.DeployError, match="Git tag, branch, or commit"):
        deploy.revision("--upload-pack=malicious")
    assert len(calls) == 2


def test_revision_requires_matching_explicit_remote(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("MISE_DEPLOY_REMOTE", raising=False)
    with pytest.raises(deploy.DeployError, match="set MISE_DEPLOY_REMOTE"):
        deploy.revision(None)
    monkeypatch.setenv("MISE_DEPLOY_REMOTE", "git@example.test:owner/mise.git")
    monkeypatch.setattr(deploy, "run", lambda *_args, **_kwargs: "git@example.test:other/mise.git")
    with pytest.raises(deploy.DeployError, match="does not match"):
        deploy.revision(None)


def test_host_alias_rejects_shell_metacharacters() -> None:
    with pytest.raises(deploy.DeployError, match="SSH config alias"):
        deploy.validate_host("host;echo-bad")
    deploy.validate_host("private-lan_01")


def test_release_archive_includes_backup_sender_programs() -> None:
    assert {
        "scripts/backup-transfer.sh",
        "scripts/backup-transfer-run.sh",
        "scripts/backup-transfer-lock.py",
    }.issubset(deploy.RELEASE_PATHS)


def test_release_archive_includes_shared_core_used_by_web_build() -> None:
    assert "packages/core" in deploy.RELEASE_PATHS


def test_upload_uses_sha_only_in_remote_shell_and_copies_tar_first(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    calls: list[list[str]] = []

    def fake_run(args: list[str], *, capture: bool = False) -> str:
        calls.append(args)
        return ""

    def fake_subprocess(args: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        calls.append(args)
        return subprocess.CompletedProcess(args, 0)

    monkeypatch.setattr(deploy, "run", fake_run)
    monkeypatch.setattr(deploy.subprocess, "run", fake_subprocess)
    archive = tmp_path / "source.tar"
    archive.write_bytes(b"synthetic")
    sha = "a" * 40
    operator = tmp_path / "private-release-remote.sh"
    operator.write_text("#!/bin/sh\n", encoding="utf-8")
    deploy.remote("lan-box", "deploy", sha, archive, "b" * 40, operator)
    assert calls[0] == ["scp", "-q", str(archive), f"lan-box:/tmp/mise-release-{sha}.tar"]
    assert calls[1] == ["scp", "-q", str(operator), f"lan-box:/tmp/mise-operator-{'b' * 40}.tar"]
    assert calls[2][0] == "ssh"
    assert calls[2][3] == "lan-box"
    assert f"/opt/mise/releases/{sha}" in calls[2][-1]
    assert "/opt/mise/deploy-tools/" + "b" * 40 in calls[2][-1]
    assert "sudo -n" in calls[2][-1]
    assert "MISE_CONFIG_FILE" not in calls[2][-1]
    payload = shlex.split(calls[2][-1])[-1]
    syntax = subprocess.run(["sh", "-n", "-c", payload], capture_output=True, text=True, check=False)
    assert syntax.returncode == 0, syntax.stderr


def test_remote_uses_explicit_ephemeral_ssh_config_when_configured(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls: list[list[str]] = []

    def fake_run(args: list[str], *, capture: bool = False) -> str:
        calls.append(args)
        return ""

    def fake_subprocess(args: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        calls.append(args)
        return subprocess.CompletedProcess(args, 0)

    config = tmp_path / "ssh_config"
    config.write_text("Host mise-production\n", encoding="utf-8")
    monkeypatch.setenv("MISE_SSH_CONFIG", str(config))
    monkeypatch.setattr(deploy, "run", fake_run)
    monkeypatch.setattr(deploy.subprocess, "run", fake_subprocess)
    archive = tmp_path / "source.tar"
    archive.write_bytes(b"synthetic")
    operator = tmp_path / "private-release-remote.sh"
    operator.write_text("#!/bin/sh\n", encoding="utf-8")

    deploy.remote("mise-production", "deploy", "a" * 40, archive, "b" * 40, operator)

    assert calls[0][:3] == ["scp", "-F", str(config)]
    assert calls[1][:3] == ["scp", "-F", str(config)]
    assert calls[2][:3] == ["ssh", "-F", str(config)]


def test_remote_rejects_symlinked_ssh_config(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    target = tmp_path / "target"
    target.write_text("Host mise-production\n", encoding="utf-8")
    link = tmp_path / "ssh_config"
    link.symlink_to(target)
    monkeypatch.setenv("MISE_SSH_CONFIG", str(link))
    with pytest.raises(deploy.DeployError, match="absolute regular file"):
        deploy.remote("mise-production", "status")
