"""Package a clean reviewed Git revision and deploy it to a private SSH host."""

from __future__ import annotations

import argparse
import os
import re
import shlex
import subprocess
import sys
import tempfile
from pathlib import Path

SHA = re.compile(r"^[0-9a-f]{40,64}$")
HOST = re.compile(r"^[A-Za-z0-9_.-]+$")
RELEASE_PATHS = (
    "deploy/Dockerfile",
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "apps/web",
    "packages/core",
    "services/api/mise_api",
    "requirements.lock",
    "contracts/recipe-v1.schema.json",
    "contracts/recipe-v2.schema.json",
    "contracts/recipe-v3.schema.json",
    "contracts/submission-v1.schema.json",
    "contracts/submission-v2.schema.json",
    "scripts/backup-transfer.sh",
    "scripts/backup-transfer-run.sh",
    "scripts/backup-transfer-lock.py",
    "compose.private.yaml",
    "compose.importer.yaml",
)


class DeployError(RuntimeError):
    pass


def validate_host(host: str) -> None:
    if not HOST.fullmatch(host) or host.startswith("-"):
        raise DeployError("host must be a valid SSH config alias or hostname")


def run(args: list[str], *, capture: bool = False) -> str:
    result = subprocess.run(args, text=True, capture_output=capture, check=False)
    if result.returncode:
        detail = (result.stderr or result.stdout or "").strip() if capture else ""
        raise DeployError(f"command failed ({result.returncode}): {shlex.join(args)}" + (f"\n{detail}" if detail else ""))
    return result.stdout.strip() if capture else ""


def revision(explicit: str | None) -> str:
    expected_remote = os.environ.get("MISE_DEPLOY_REMOTE", "")
    if not expected_remote or expected_remote != expected_remote.strip() or "\n" in expected_remote:
        raise DeployError("set MISE_DEPLOY_REMOTE to the exact trusted origin URL")
    remote = run(["git", "remote", "get-url", "origin"], capture=True)
    if remote != expected_remote:
        raise DeployError("origin does not match the trusted MISE_DEPLOY_REMOTE")
    if run(["git", "status", "--porcelain"], capture=True):
        raise DeployError("working tree is not clean; commit or remove local changes before deployment")
    if explicit:
        if not re.fullmatch(r"[A-Za-z0-9._/-]+", explicit) or explicit.startswith("-") or ".." in explicit:
            raise DeployError("version must be a Git tag, branch, or commit identifier")
        # Revisions are resolved by Git, never interpolated into a shell command.
        run(["git", "fetch", "--no-tags", "origin", explicit])
        value = run(["git", "rev-parse", "--verify", f"{explicit}^{{commit}}"], capture=True)
    else:
        run(["git", "fetch", "--no-tags", "origin", "main"])
        value = run(["git", "rev-parse", "--verify", "FETCH_HEAD^{commit}"], capture=True)
    if not SHA.fullmatch(value):
        raise DeployError("Git did not resolve the requested revision to an immutable commit SHA")
    return value


def remote(
    host: str,
    action: str,
    sha: str | None = None,
    archive: Path | None = None,
    operator_sha: str | None = None,
    operator_file: Path | None = None,
) -> None:
    validate_host(host)
    ssh_config = os.environ.get("MISE_SSH_CONFIG")
    if ssh_config:
        config_path = Path(ssh_config)
        if not config_path.is_absolute() or not config_path.is_file() or config_path.is_symlink():
            raise DeployError("MISE_SSH_CONFIG must name an absolute regular file")
        ssh_options = ["-F", str(config_path)]
    else:
        ssh_options = []
    if action == "deploy":
        assert sha and archive and operator_sha and operator_file
        if not SHA.fullmatch(operator_sha):
            raise DeployError("unable to resolve the committed deployment operator revision")
        remote_archive = f"/tmp/mise-release-{sha}.tar"
        operator_archive = f"/tmp/mise-operator-{operator_sha}.tar"
        run(["scp", *ssh_options, "-q", str(archive), f"{host}:{remote_archive}"])
        run(["scp", *ssh_options, "-q", str(operator_file), f"{host}:{operator_archive}"])
        # Both paths are tracked release/operator inputs; recipe data and configuration are excluded.
        command = (
            f"sudo -n sh -c 'set -eu; mkdir -p /opt/mise/releases /opt/mise/deploy-tools/{operator_sha}; "
            f"tar -xf {operator_archive} -C /opt/mise/deploy-tools/{operator_sha}; "
            f"chmod 0700 /opt/mise/deploy-tools/{operator_sha}/scripts/private-release-remote.sh; "
            f"rm -f {operator_archive}; ln -sfn {operator_sha} /opt/mise/deploy-tools/current; "
            f"stage=/opt/mise/releases/.incoming-{sha}; "
            f"if test ! -d /opt/mise/releases/{sha}; then test ! -e \"$stage\"; "
            f"mkdir \"$stage\"; if ! tar -xf {remote_archive} -C \"$stage\"; then "
            f"rm -rf \"$stage\"; rm -f {remote_archive}; exit 1; fi; "
            f"mv \"$stage\" /opt/mise/releases/{sha}; fi; rm -f {remote_archive}; "
            f"sh /opt/mise/deploy-tools/{operator_sha}/scripts/private-release-remote.sh deploy {sha}'"
        )
    else:
        command = f"sudo -n sh /opt/mise/deploy-tools/current/scripts/private-release-remote.sh {action}"
    result = subprocess.run(["ssh", *ssh_options, "-o", "BatchMode=yes", host, command], text=True, check=False)
    if result.returncode:
        raise DeployError(f"Deployment host {host} {action} failed with exit code {result.returncode}")


def deploy(host: str, explicit: str | None) -> None:
    validate_host(host)
    sha = revision(explicit)
    operator_sha = run(["git", "rev-parse", "--verify", "HEAD^{commit}"], capture=True)
    if not SHA.fullmatch(operator_sha):
        raise DeployError("unable to resolve the committed deployment operator revision")
    print(f"Deploying tracked release {sha} to {host}", flush=True)
    with tempfile.TemporaryDirectory(prefix="mise-release-") as temporary:
        archive = Path(temporary) / f"mise-{sha}.tar"
        operator_file = Path(temporary) / "private-release-remote.sh"
        with archive.open("wb") as output:
            subprocess.run(
                ["git", "archive", "--format=tar", sha, *RELEASE_PATHS],
                stdout=output,
                check=True,
            )
        with operator_file.open("wb") as output:
            subprocess.run(
                [
                    "git",
                    "archive",
                    "--format=tar",
                    operator_sha,
                    "scripts/private-release-remote.sh",
                    "scripts/private-deploy.sh",
                    "scripts/private-firewall.sh",
                    "scripts/refresh-prod-address.py",
                    "scripts/check-private-config.py",
                ],
                stdout=output,
                check=True,
            )
        remote(host, "deploy", sha, archive, operator_sha, operator_file)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("deploy", "status", "rollback"))
    parser.add_argument("host", nargs="?", help="SSH host alias; defaults to MISE_DEPLOY_HOST")
    parser.add_argument("version", nargs="?", help="reviewed Git revision for deploy")
    args = parser.parse_args()
    version = args.version
    host = args.host or os.environ.get("MISE_DEPLOY_HOST", "")
    if not host:
        parser.error("provide HOST or set MISE_DEPLOY_HOST")
    if args.action != "deploy" and version:
        parser.error("version is accepted only for deploy")
    try:
        if args.action == "deploy":
            deploy(host, version)
        else:
            remote(host, args.action)
    except (DeployError, OSError, subprocess.CalledProcessError) as error:
        print(f"deploy: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
