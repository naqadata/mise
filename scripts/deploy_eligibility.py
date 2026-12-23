"""Verify a specific main CI run before a deployment is considered.

This is only a preflight: it does not authorize or perform a deployment, and
must be repeated at activation under the production deployment lock.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request
from typing import Any

REPOSITORY = "naqadata/mise"
WORKFLOW = ".github/workflows/ci.yaml"
SHA = re.compile(r"[0-9a-f]{40}")


class EligibilityError(ValueError):
    pass


def validate(run: dict[str, Any], main_sha: str, pulls: list[dict[str, Any]], requested: str) -> None:
    if not SHA.fullmatch(requested) or not SHA.fullmatch(main_sha):
        raise EligibilityError("expected full lowercase Git commit SHAs")
    if requested != main_sha:
        raise EligibilityError("revision is no longer the current main head")
    expected = {
        "path": WORKFLOW,
        "event": "push",
        "head_branch": "main",
        "status": "completed",
        "conclusion": "success",
        "head_sha": requested,
    }
    if any(run.get(key) != value for key, value in expected.items()):
        raise EligibilityError("run is not a successful main push of the requested revision")
    if any((run.get(key) or {}).get("full_name") != REPOSITORY for key in ("repository", "head_repository")):
        raise EligibilityError("run did not originate in the trusted repository")
    if not any(
        pull.get("merged_at")
        and pull.get("merge_commit_sha") == requested
        and (pull.get("base") or {}).get("ref") == "main"
        and ((pull.get("base") or {}).get("repo") or {}).get("full_name") == REPOSITORY
        for pull in pulls
    ):
        raise EligibilityError("revision is not a merged pull request to trusted main")


def get(path: str, token: str) -> Any:
    request = urllib.request.Request(
        f"https://api.github.com/repos/{REPOSITORY}/{path}",
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "mise-deploy-eligibility",
        },
    )
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.load(response)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run_id", type=int)
    parser.add_argument("sha", help="full commit SHA tested by the CI run")
    args = parser.parse_args()
    token = os.environ.get("GH_TOKEN", "")
    if not token or args.run_id <= 0 or not SHA.fullmatch(args.sha):
        parser.error("GH_TOKEN, a positive run ID, and a full lowercase SHA are required")
    try:
        run = get(f"actions/runs/{args.run_id}", token)
        main_sha = get("git/ref/heads/main", token)["object"]["sha"]
        pulls = get(f"commits/{args.sha}/pulls?per_page=100", token)
        validate(run, main_sha, pulls, args.sha)
    except (EligibilityError, OSError, urllib.error.URLError, ValueError, KeyError, TypeError) as error:
        print(f"deployment preflight failed: {error}", file=sys.stderr)
        return 1
    print(f"eligible CI run {args.run_id} for main revision {args.sha}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
