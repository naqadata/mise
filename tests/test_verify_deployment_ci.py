from __future__ import annotations

import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.verify_deployment_ci import (
    VerificationError,
    verify_deployment_ci,
    verify_squash_merge_tree,
)

MERGE_SHA = "a" * 40
HEAD_SHA = "b" * 40
REPOSITORY = "naqadata/mise"
WORKFLOW_ID = 42
RUN_ID = 123
PR_NUMBER = 17


def successful_run(**overrides: Any) -> dict[str, Any]:
    return {
        "id": RUN_ID,
        "workflow_id": WORKFLOW_ID,
        "head_sha": HEAD_SHA,
        "head_branch": "topic",
        "event": "pull_request",
        "status": "completed",
        "conclusion": "success",
        "head_repository": {"full_name": REPOSITORY},
        "pull_requests": [{"number": PR_NUMBER, "base": {"ref": "main", "repo": {"full_name": REPOSITORY}}}],
        **overrides,
    }


def merged_pr(**overrides: Any) -> dict[str, Any]:
    return {
        "number": PR_NUMBER,
        "state": "closed",
        "merged": True,
        "merged_at": "2026-12-25T20:00:00Z",
        "merge_commit_sha": MERGE_SHA,
        "base": {"ref": "main", "repo": {"full_name": REPOSITORY}},
        "head": {"sha": HEAD_SHA, "ref": "topic", "repo": {"full_name": REPOSITORY}},
        "user": {"login": "author"},
        **overrides,
    }


def requester_for(
    *,
    main_sha: str = MERGE_SHA,
    pr: dict[str, Any] | None = None,
    run: dict[str, Any] | None = None,
) -> tuple[Callable[[str, str], dict[str, Any]], list[str]]:
    calls: list[str] = []

    def request(url: str, token: str) -> Any:
        assert token == "token"
        calls.append(url)
        if url.endswith("/actions/workflows?per_page=100"):
            return {"workflows": [{"id": WORKFLOW_ID, "path": ".github/workflows/ci.yaml"}]}
        if url.endswith("/git/ref/heads/main"):
            return {"object": {"sha": main_sha}}
        if url.endswith(f"/commits/{MERGE_SHA}/pulls?per_page=100"):
            return [merged_pr() if pr is None else pr]
        if url.endswith(f"/pulls/{PR_NUMBER}"):
            return pr or merged_pr()
        if f"/actions/workflows/{WORKFLOW_ID}/runs?" in url:
            query = parse_qs(urlparse(url).query)
            assert query["head_sha"] == [HEAD_SHA]
            assert query["event"] == ["pull_request"]
            return {"workflow_runs": [run or successful_run()]}
        raise AssertionError(f"unexpected API URL: {url}")

    return request, calls


def verify(requester: Callable[[str, str], Any], sha: str = MERGE_SHA) -> tuple[int, str]:
    return verify_deployment_ci(
        REPOSITORY,
        sha,
        "token",
        requester=requester,
        tree_verifier=lambda _merge_sha, _pr_number, _head_sha: None,
    )


def test_squash_merge_accepts_exact_current_main_with_successful_pr_ci_and_no_formal_reviews() -> None:
    request, calls = requester_for()
    run_id, main_sha = verify(request)
    assert run_id == RUN_ID
    assert main_sha == MERGE_SHA
    assert f"/commits/{MERGE_SHA}/pulls?per_page=100" in calls[2]
    assert calls[-1].startswith(f"https://api.github.com/repos/{REPOSITORY}/actions/workflows/{WORKFLOW_ID}/runs?")


def test_manual_verification_uses_same_exact_pr_ci_lookup_without_review_api_calls() -> None:
    request, calls = requester_for()
    verify(request)
    assert not any("/reviews" in call for call in calls)
    assert any("event=pull_request" in call for call in calls)


def test_stale_main_sha_is_rejected() -> None:
    request, calls = requester_for(main_sha="c" * 40)
    with pytest.raises(VerificationError, match="stale"):
        verify(request)
    assert len(calls) == 2


def test_current_main_sha_without_a_merged_pr_is_rejected() -> None:
    request, _ = requester_for()

    def direct_push(url: str, token: str) -> Any:
        if f"/commits/{MERGE_SHA}/pulls?per_page=100" in url:
            return []
        return request(url, token)

    with pytest.raises(VerificationError, match="not the squash merge"):
        verify(direct_push)


@pytest.mark.parametrize(
    "run",
    [
        successful_run(conclusion="failure"),
        successful_run(status="in_progress", conclusion=None),
        successful_run(event="push"),
        successful_run(head_repository={"full_name": "contributor/mise"}),
        successful_run(head_sha="c" * 40),
        successful_run(workflow_id=WORKFLOW_ID + 1),
        successful_run(head_branch="other"),
        successful_run(pull_requests=[{"number": PR_NUMBER + 1, "base": {"ref": "main", "repo": {"full_name": REPOSITORY}}}]),
    ],
)
def test_failed_or_untrusted_pr_ci_is_rejected(run: dict[str, Any]) -> None:
    request, _ = requester_for(run=run)
    with pytest.raises(VerificationError, match="no successful trusted PR CI"):
        verify(request)


def test_successful_pr_ci_without_optional_pull_request_metadata_is_accepted() -> None:
    request, _ = requester_for(run=successful_run(pull_requests=[]))
    assert verify(request) == (RUN_ID, MERGE_SHA)


def test_squash_tree_check_preserves_pr_content_when_main_changes_after_pr_head(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)

    def git(*args: str) -> str:
        result = subprocess.run(["git", *args], check=True, capture_output=True, text=True)
        return result.stdout.strip()

    git("init", "--quiet", "--initial-branch=main")
    git("config", "user.name", "Mise test")
    git("config", "user.email", "mise-test@example.invalid")
    (tmp_path / "shared.txt").write_text("original line\n", encoding="utf-8")
    (tmp_path / "base.txt").write_text("old base content\n", encoding="utf-8")
    git("add", "shared.txt", "base.txt")
    git("commit", "--quiet", "-m", "base")
    initial_base = git("rev-parse", "HEAD")

    git("switch", "--quiet", "-c", "pr")
    (tmp_path / "shared.txt").write_text("PR line\n", encoding="utf-8")
    (tmp_path / "pr.txt").write_text("tested PR content\n", encoding="utf-8")
    git("add", "shared.txt", "pr.txt")
    git("commit", "--quiet", "-m", "PR changes")
    head_sha = git("rev-parse", "HEAD")

    git("switch", "--quiet", "main")
    (tmp_path / "base.txt").write_text("new base content\n", encoding="utf-8")
    git("add", "base.txt")
    git("commit", "--quiet", "-m", "base changed after PR head")
    merge_parent = git("rev-parse", "HEAD")
    expected_tree = git(
        "merge-tree",
        "--write-tree",
        f"--merge-base={initial_base}",
        merge_parent,
        head_sha,
    ).splitlines()[0]
    merge_sha = git("commit-tree", expected_tree, "-p", merge_parent, "-m", "squash merge")
    git("update-ref", "refs/heads/main", merge_sha)
    git("update-ref", "refs/pull/7/head", head_sha)
    git("remote", "add", "origin", ".")

    verify_squash_merge_tree(merge_sha, 7, head_sha)

    missing_pr_content_tree = git("rev-parse", f"{merge_parent}^{{tree}}")
    invalid_merge_sha = git("commit-tree", missing_pr_content_tree, "-p", merge_parent, "-m", "invalid squash")
    with pytest.raises(VerificationError, match="does not contain the tested PR content"):
        verify_squash_merge_tree(invalid_merge_sha, 7, head_sha)


@pytest.mark.parametrize(
    "pr",
    [
        merged_pr(merged=False),
        merged_pr(merge_commit_sha="c" * 40),
        merged_pr(base={"ref": "other", "repo": {"full_name": REPOSITORY}}),
        merged_pr(head={"sha": HEAD_SHA, "repo": {"full_name": "contributor/mise"}}),
    ],
)
def test_arbitrary_fork_or_non_main_revisions_are_rejected(pr: dict[str, Any]) -> None:
    request, _ = requester_for(pr=pr)
    with pytest.raises(VerificationError, match="not the squash merge|not a merged PR|trusted repository|no valid tested head branch"):
        verify(request)


@pytest.mark.parametrize("sha", ["main", "A" * 40, "a" * 39, "a" * 41])
def test_verification_requires_full_lowercase_commit_sha(sha: str) -> None:
    request, calls = requester_for()
    with pytest.raises(VerificationError, match="full lowercase commit SHA"):
        verify_deployment_ci(REPOSITORY, sha, "token", requester=request, tree_verifier=lambda *_: None)
    assert calls == []


def test_verification_rejects_unknown_ci_workflow_path() -> None:
    def request(url: str, _token: str) -> dict[str, Any]:
        if url.endswith("/actions/workflows?per_page=100"):
            return {"workflows": [{"id": WORKFLOW_ID, "path": ".github/workflows/other.yaml"}]}
        raise AssertionError("untrusted workflow lookup should stop before more API calls")

    with pytest.raises(VerificationError, match="identify the repository CI workflow"):
        verify_deployment_ci(REPOSITORY, MERGE_SHA, "token", requester=request, tree_verifier=lambda *_: None)
