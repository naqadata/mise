from __future__ import annotations

import copy
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.deploy_eligibility import EligibilityError, validate

SHA = "a" * 40
REPO = {"full_name": "naqadata/mise"}
RUN = {
    "path": ".github/workflows/ci.yaml",
    "event": "push",
    "head_branch": "main",
    "status": "completed",
    "conclusion": "success",
    "head_sha": SHA,
    "repository": REPO,
    "head_repository": REPO,
}
PULL = {
    "merged_at": "2026-12-23T00:00:00Z",
    "merge_commit_sha": SHA,
    "base": {"ref": "main", "repo": REPO},
}


def test_accepts_successful_main_ci_for_merged_main_head() -> None:
    validate(RUN, SHA, [PULL], SHA)


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("path", ".github/workflows/other.yaml"),
        ("event", "pull_request"),
        ("head_branch", "feature"),
        ("status", "in_progress"),
        ("conclusion", "failure"),
        ("conclusion", "cancelled"),
        ("head_sha", "b" * 40),
        ("repository", {"full_name": "other/mise"}),
        ("head_repository", {"full_name": "fork/mise"}),
    ],
)
def test_rejects_untrusted_or_unsuccessful_run(field: str, value: object) -> None:
    run = copy.deepcopy(RUN)
    run[field] = value
    with pytest.raises(EligibilityError):
        validate(run, SHA, [PULL], SHA)


def test_rejects_stale_main_and_unmerged_revisions() -> None:
    with pytest.raises(EligibilityError, match="no longer"):
        validate(RUN, "b" * 40, [PULL], SHA)
    with pytest.raises(EligibilityError, match="merged pull request"):
        validate(RUN, SHA, [], SHA)
    with pytest.raises(EligibilityError, match="merged pull request"):
        validate(RUN, SHA, [{**PULL, "merged_at": None}], SHA)


def test_rejects_noncanonical_sha() -> None:
    with pytest.raises(EligibilityError, match="full lowercase"):
        validate(RUN, SHA, [PULL], "a" * 12)


def test_uses_main_merge_commit_not_pull_request_head() -> None:
    # Mise currently merges PRs with a distinct two-parent merge commit.
    pull = {**PULL, "head": {"sha": "b" * 40}}
    validate(RUN, SHA, [pull], SHA)
    with pytest.raises(EligibilityError, match="merged pull request"):
        validate(RUN, SHA, [{**pull, "merge_commit_sha": "b" * 40}], SHA)
