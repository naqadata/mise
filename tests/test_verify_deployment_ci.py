from __future__ import annotations

import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.verify_deployment_ci import VerificationError, verify_deployment_ci

SHA = "a" * 40
REPOSITORY = "naqadata/mise"
WORKFLOW_ID = 42
RUN_ID = 123


def successful_run(**overrides: Any) -> dict[str, Any]:
    return {
        "id": RUN_ID,
        "workflow_id": WORKFLOW_ID,
        "head_sha": SHA,
        "head_branch": "main",
        "event": "push",
        "status": "completed",
        "conclusion": "success",
        "head_repository": {"full_name": REPOSITORY},
        **overrides,
    }


def requester_for(
    *, main_sha: str = SHA, run: dict[str, Any] | None = None
) -> tuple[Callable[[str, str], dict[str, Any]], list[str]]:
    calls: list[str] = []

    def request(url: str, token: str) -> dict[str, Any]:
        assert token == "token"
        calls.append(url)
        if url.endswith("/actions/workflows?per_page=100"):
            return {"workflows": [{"id": WORKFLOW_ID, "path": ".github/workflows/ci.yaml"}]}
        if url.endswith("/git/ref/heads/main"):
            return {"object": {"sha": main_sha}}
        if url.endswith(f"/actions/runs/{RUN_ID}"):
            return run or successful_run()
        if "/actions/workflows/42/runs?" in url:
            return {"workflow_runs": [run or successful_run()]}
        raise AssertionError(f"unexpected API URL: {url}")

    return request, calls


def test_automatic_trigger_accepts_only_its_exact_successful_ci_run() -> None:
    request, calls = requester_for()
    run_id, main_sha = verify_deployment_ci(REPOSITORY, SHA, "token", run_id=RUN_ID, requester=request)
    assert run_id == RUN_ID
    assert main_sha == SHA
    assert calls[-1].endswith(f"/actions/runs/{RUN_ID}")


def test_automatic_trigger_rejects_a_different_run_id_from_the_api() -> None:
    request, _ = requester_for(run=successful_run(id=RUN_ID + 1))
    with pytest.raises(VerificationError, match="different CI run ID"):
        verify_deployment_ci(REPOSITORY, SHA, "token", run_id=RUN_ID, requester=request)


def test_manual_verification_finds_existing_ci_without_creating_another_run() -> None:
    request, calls = requester_for()
    run_id, main_sha = verify_deployment_ci(REPOSITORY, SHA, "token", requester=request)
    assert run_id == RUN_ID
    assert main_sha == SHA
    assert "/actions/workflows/42/runs?" in calls[-1]
    assert "event=push" in calls[-1]
    assert "branch=main" in calls[-1]
    assert f"head_sha={SHA}" in calls[-1]


@pytest.mark.parametrize(
    "overrides",
    [
        {"conclusion": "failure"},
        {"status": "in_progress", "conclusion": None},
        {"event": "pull_request"},
        {"head_branch": "feature"},
        {"head_repository": {"full_name": "contributor/mise"}},
        {"head_sha": "b" * 40},
        {"workflow_id": WORKFLOW_ID + 1},
    ],
)
def test_untrusted_or_unsuccessful_ci_runs_are_rejected(overrides: dict[str, Any]) -> None:
    request, _ = requester_for(run=successful_run(**overrides))
    with pytest.raises(VerificationError, match="no successful trusted main CI run"):
        verify_deployment_ci(REPOSITORY, SHA, "token", run_id=RUN_ID, requester=request)


def test_manual_verification_rejects_stale_sha_even_when_it_has_successful_ci() -> None:
    request, _ = requester_for(main_sha="b" * 40)
    with pytest.raises(VerificationError, match="stale"):
        verify_deployment_ci(REPOSITORY, SHA, "token", requester=request)


@pytest.mark.parametrize("sha", ["main", "A" * 40, "a" * 39, "a" * 41])
def test_verification_requires_a_full_lowercase_commit_sha(sha: str) -> None:
    request, calls = requester_for()
    with pytest.raises(VerificationError, match="full lowercase commit SHA"):
        verify_deployment_ci(REPOSITORY, sha, "token", requester=request)
    assert calls == []


def test_verification_rejects_unknown_ci_workflow_path() -> None:
    def request(url: str, _token: str) -> dict[str, Any]:
        if url.endswith("/actions/workflows?per_page=100"):
            return {"workflows": [{"id": WORKFLOW_ID, "path": ".github/workflows/other.yaml"}]}
        raise AssertionError("untrusted workflow lookup should stop before more API calls")

    with pytest.raises(VerificationError, match="identify the repository CI workflow"):
        verify_deployment_ci(REPOSITORY, SHA, "token", requester=request)
