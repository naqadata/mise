"""Verify that a deployment SHA is a tested squash merge on current main."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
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
Requester = Callable[[str, str], Any]
TreeVerifier = Callable[[str, int, str], None]


class VerificationError(RuntimeError):
    pass


def _request_json(url: str, token: str) -> JsonObject | list[Any]:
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
    if not isinstance(value, (dict, list)):
        raise VerificationError("GitHub API returned an invalid response")
    return value


def _repo_name(value: Any) -> str:
    return str(value.get("full_name", "")).casefold() if isinstance(value, dict) else ""


def _git_output(args: list[str]) -> str:
    try:
        result = subprocess.run(
            ["git", *args],
            check=True,
            capture_output=True,
            text=True,
            timeout=30,
        )
    except (OSError, subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
        raise VerificationError("unable to verify deployed squash-merge contents") from error
    return result.stdout.strip()


def verify_squash_merge_tree(merge_sha: str, pr_number: int, head_sha: str) -> None:
    """Confirm the squash commit is the PR head merged onto its actual first parent."""
    pr_ref = f"refs/pull/{pr_number}/head"
    _git_output(["fetch", "--no-tags", "origin", pr_ref])
    fetched_head = _git_output(["rev-parse", "FETCH_HEAD^{commit}"])
    if fetched_head != head_sha:
        raise VerificationError("merged PR head changed since its successful CI run")

    parents = _git_output(["rev-list", "--parents", "-n", "1", merge_sha]).split()
    if len(parents) != 2 or parents[0] != merge_sha:
        raise VerificationError("deployment revision is not a single-parent squash commit")
    base_sha = _git_output(["merge-base", parents[1], head_sha])
    merge_tree_output = _git_output(
        [
            "merge-tree",
            "--write-tree",
            f"--merge-base={base_sha}",
            parents[1],
            head_sha,
        ]
    )
    expected_tree = merge_tree_output.splitlines()[0] if merge_tree_output else ""
    deployed_tree = _git_output(["rev-parse", f"{merge_sha}^{{tree}}"])
    if not expected_tree or expected_tree != deployed_tree:
        raise VerificationError("squash merge does not contain the tested PR content on its merge base")


def _trusted_run(run: JsonObject, *, sha: str, head_branch: str, workflow_id: int, repository: str, pr_number: int) -> bool:
    pull_requests = run.get("pull_requests")
    if isinstance(pull_requests, list) and pull_requests:
        associated_pr = any(
            isinstance(item, dict)
            and item.get("number") == pr_number
            and isinstance(item.get("base"), dict)
            and item["base"].get("ref") == "main"
            and _repo_name(item["base"].get("repo")) == repository.casefold()
            for item in pull_requests
        )
    else:
        associated_pr = True
    return (
        isinstance(run.get("id"), int)
        and run["id"] > 0
        and run.get("workflow_id") == workflow_id
        and run.get("head_sha") == sha
        and run.get("head_branch") == head_branch
        and run.get("event") == "pull_request"
        and run.get("status") == "completed"
        and run.get("conclusion") == "success"
        and _repo_name(run.get("head_repository")) == repository.casefold()
        and associated_pr
    )


def verify_deployment_ci(
    repository: str,
    sha: str,
    token: str,
    *,
    requester: Requester | None = None,
    tree_verifier: TreeVerifier | None = None,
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

    commits_url = f"{API_ROOT}/repos/{repository_path}/commits/{sha}/pulls?per_page=100"
    associated_response = get(commits_url, token)
    associated = (
        associated_response
        if isinstance(associated_response, list)
        else associated_response.get("pull_requests", [])
    )
    candidates = [
        item
        for item in associated
        if isinstance(item, dict)
        and isinstance(item.get("number"), int)
        and item.get("merged_at")
        and item.get("merge_commit_sha") == sha
        and isinstance(item.get("base"), dict)
        and item["base"].get("ref") == "main"
        and _repo_name(item["base"].get("repo")) == repository.casefold()
    ]
    if len(candidates) != 1:
        raise VerificationError("deployment revision is not the squash merge of one trusted main PR")
    pr_number = candidates[0]["number"]
    pr_url = f"{API_ROOT}/repos/{repository_path}/pulls/{pr_number}"
    pr = get(pr_url, token)
    if (
        pr.get("number") != pr_number
        or pr.get("state") != "closed"
        or pr.get("merged") is not True
        or pr.get("merge_commit_sha") != sha
        or not isinstance(pr.get("base"), dict)
        or pr["base"].get("ref") != "main"
        or _repo_name(pr["base"].get("repo")) != repository.casefold()
    ):
        raise VerificationError("deployment revision is not a merged PR into trusted main")
    head = pr.get("head")
    head_sha = head.get("sha") if isinstance(head, dict) else None
    head_branch = head.get("ref") if isinstance(head, dict) else None
    if not isinstance(head, dict) or _repo_name(head.get("repo")) != repository.casefold():
        raise VerificationError("merged PR head does not come from the trusted repository")
    if not isinstance(head_sha, str) or not SHA_PATTERN.fullmatch(head_sha):
        raise VerificationError("merged PR has no valid tested head SHA")
    if not isinstance(head_branch, str) or not head_branch:
        raise VerificationError("merged PR has no valid tested head branch")

    query = urlencode({"head_sha": head_sha, "event": "pull_request", "per_page": 100})
    runs_url = f"{API_ROOT}/repos/{repository_path}/actions/workflows/{workflow_id}/runs?{query}"
    runs = get(runs_url, token).get("workflow_runs", [])
    for run in runs:
        if _trusted_run(
            run,
            sha=head_sha,
            head_branch=head_branch,
            workflow_id=workflow_id,
            repository=repository,
            pr_number=pr_number,
        ):
            (tree_verifier or verify_squash_merge_tree)(sha, pr_number, head_sha)
            return int(run["id"]), current_main
    raise VerificationError("no successful trusted PR CI run exists for the exact tested head SHA")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sha", required=True)
    args = parser.parse_args()
    repository = os.environ.get("GITHUB_REPOSITORY", "")
    token = os.environ.get("GITHUB_TOKEN", "")
    try:
        run_id, current_main = verify_deployment_ci(repository, args.sha, token)
    except VerificationError as error:
        print(f"deployment-ci: {error}", file=sys.stderr)
        return 1
    print(f"trusted_ci_run={run_id}\ndeployment_sha={args.sha}\nmain_sha={current_main}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
