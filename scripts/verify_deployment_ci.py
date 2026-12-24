"""Verify that a deployment SHA is current main and passed trusted CI."""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from collections.abc import Callable
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

API_ROOT = "https://api.github.com"
CI_WORKFLOW_PATH = ".github/workflows/ci.yaml"
SHA_PATTERN = re.compile(r"^[0-9a-f]{40}$")
REPOSITORY_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
JsonObject = dict[str, Any]
Requester = Callable[[str, str], JsonObject]


class VerificationError(RuntimeError):
    pass


def _request_json(url: str, token: str) -> JsonObject:
    request = Request(
        url,
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "mise-deploy-ci-verifier",
        },
    )
    try:
        with urlopen(request, timeout=15) as response:
            value = json.load(response)
    except (HTTPError, URLError, TimeoutError, OSError, ValueError) as error:
        raise VerificationError("GitHub API request failed while verifying CI") from error
    if not isinstance(value, dict):
        raise VerificationError("GitHub API returned an invalid response")
    return value


def _trusted_run(run: JsonObject, *, sha: str, workflow_id: int, repository: str) -> bool:
    head_repository = run.get("head_repository")
    if not isinstance(head_repository, dict):
        return False
    return (
        isinstance(run.get("id"), int)
        and run["id"] > 0
        and run.get("workflow_id") == workflow_id
        and run.get("head_sha") == sha
        and run.get("head_branch") == "main"
        and run.get("event") == "push"
        and run.get("status") == "completed"
        and run.get("conclusion") == "success"
        and str(head_repository.get("full_name", "")).casefold() == repository.casefold()
    )


def verify_deployment_ci(
    repository: str,
    sha: str,
    token: str,
    *,
    run_id: int | None = None,
    requester: Requester | None = None,
) -> tuple[int, str]:
    if not REPOSITORY_PATTERN.fullmatch(repository):
        raise VerificationError("GITHUB_REPOSITORY must be owner/name")
    if not SHA_PATTERN.fullmatch(sha):
        raise VerificationError("deployment revision must be a full lowercase commit SHA")
    if not token:
        raise VerificationError("GITHUB_TOKEN is required to verify CI")
    get = requester or _request_json
    repository_path = quote(repository, safe="/")
    workflows_url = f"{API_ROOT}/repos/{repository_path}/actions/workflows?per_page=100"
    workflows = get(workflows_url, token).get("workflows", [])
    matches = [workflow for workflow in workflows if workflow.get("path") == CI_WORKFLOW_PATH]
    if len(matches) != 1 or not isinstance(matches[0].get("id"), int):
        raise VerificationError("unable to identify the repository CI workflow")
    workflow_id = matches[0]["id"]

    main_ref = get(f"{API_ROOT}/repos/{repository_path}/git/ref/heads/main", token)
    current_main = main_ref.get("object", {}).get("sha")
    if current_main != sha:
        raise VerificationError("deployment revision is stale; it must equal the current main SHA")

    if run_id is not None:
        if run_id < 1:
            raise VerificationError("CI run ID must be positive")
        run = get(f"{API_ROOT}/repos/{repository_path}/actions/runs/{run_id}", token)
        if run.get("id") != run_id:
            raise VerificationError("GitHub returned a different CI run ID")
        candidates = [run]
    else:
        query = urlencode({"head_sha": sha, "event": "push", "branch": "main", "per_page": 100})
        runs_url = f"{API_ROOT}/repos/{repository_path}/actions/workflows/{workflow_id}/runs?{query}"
        candidates = get(runs_url, token).get("workflow_runs", [])

    for run in candidates:
        if _trusted_run(run, sha=sha, workflow_id=workflow_id, repository=repository):
            return int(run["id"]), current_main
    raise VerificationError("no successful trusted main CI run exists for the exact deployment SHA")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sha", required=True)
    parser.add_argument("--run-id", type=int)
    args = parser.parse_args()
    repository = os.environ.get("GITHUB_REPOSITORY", "")
    token = os.environ.get("GITHUB_TOKEN", "")
    try:
        run_id, current_main = verify_deployment_ci(repository, args.sha, token, run_id=args.run_id)
    except VerificationError as error:
        print(f"deployment-ci: {error}", file=sys.stderr)
        return 1
    print(f"trusted_ci_run={run_id}\ndeployment_sha={args.sha}\nmain_sha={current_main}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
