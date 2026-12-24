from __future__ import annotations

from pathlib import Path

import yaml

WORKFLOW = Path(__file__).resolve().parents[1] / ".github/workflows/ci.yaml"


def test_production_deploy_waits_for_all_quality_jobs_and_main_dispatch_only() -> None:
    workflow = yaml.load(WORKFLOW.read_text(encoding="utf-8"), Loader=yaml.BaseLoader)
    deploy = workflow["jobs"]["deploy"]
    assert set(deploy["needs"]) == {"quality", "guest-listener-regression"}
    guard = deploy["if"]
    assert "github.event_name == 'push'" in guard
    assert "github.event_name == 'workflow_dispatch'" in guard
    assert "github.ref == 'refs/heads/main'" in guard
    assert "vars.MISE_47_RECOVERY_ACCEPTED == 'true'" in guard
    assert "vars.MISE_AUTO_DEPLOY_ENABLED == 'true'" in guard
    assert "vars.MISE_SELF_HOSTED_ENABLED == 'true'" in guard
    assert "pull_request" not in guard


def test_deploy_is_serialized_non_cancelling_and_uses_the_tested_sha() -> None:
    workflow = yaml.load(WORKFLOW.read_text(encoding="utf-8"), Loader=yaml.BaseLoader)
    deploy = workflow["jobs"]["deploy"]
    assert deploy["concurrency"] == {"group": "mise-production-deploy", "cancel-in-progress": "false"}
    checkout = next(step for step in deploy["steps"] if step["name"] == "Check out the exact CI-tested revision")
    assert checkout["with"]["ref"] == "${{ github.sha }}"
    command = next(step["run"] for step in deploy["steps"] if step["name"] == "Deploy the tested revision")
    assert '"$GITHUB_SHA"' in command
