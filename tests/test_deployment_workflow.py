from __future__ import annotations

from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
CI_WORKFLOW = ROOT / ".github/workflows/ci.yaml"
DEPLOY_WORKFLOW = ROOT / ".github/workflows/deploy.yaml"


def read_workflow(path: Path) -> dict[str, object]:
    return yaml.load(path.read_text(encoding="utf-8"), Loader=yaml.BaseLoader)


def test_ci_workflow_contains_only_quality_and_regression_checks() -> None:
    workflow = read_workflow(CI_WORKFLOW)
    assert set(workflow["jobs"]) == {"quality", "guest-listener-regression"}
    triggers = workflow["on"]
    assert "pull_request" in triggers
    assert triggers["push"]["branches"] == ["main"]
    assert "workflow_dispatch" not in triggers


def test_deploy_uses_successful_main_ci_or_manual_dispatch() -> None:
    workflow = read_workflow(DEPLOY_WORKFLOW)
    triggers = workflow["on"]
    assert triggers["workflow_run"]["workflows"] == ["CI"]
    assert triggers["workflow_run"]["types"] == ["completed"]
    assert triggers["workflow_run"]["branches"] == ["main"]
    manual_input = triggers["workflow_dispatch"]["inputs"]["sha"]
    assert manual_input["required"] == "true"
    assert manual_input["type"] == "string"

    deploy = workflow["jobs"]["deploy"]
    guard = deploy["if"]
    assert "github.event.workflow_run.conclusion == 'success'" in guard
    assert "github.event.workflow_run.event == 'push'" in guard
    assert "github.event.workflow_run.head_branch == 'main'" in guard
    assert "github.event.workflow_run.head_repository.full_name == github.repository" in guard
    assert "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'" in guard
    assert "vars.MISE_47_RECOVERY_ACCEPTED == 'true'" in guard
    assert "vars.MISE_AUTO_DEPLOY_ENABLED == 'true'" in guard
    assert "vars.MISE_SELF_HOSTED_ENABLED == 'true'" in guard


def test_deploy_verifies_ci_before_target_checkout_and_keeps_serialized_production_guards() -> None:
    workflow = read_workflow(DEPLOY_WORKFLOW)
    assert workflow["permissions"] == {"actions": "read", "contents": "read"}
    assert workflow["concurrency"] == {"group": "mise-production-deploy", "cancel-in-progress": "false"}
    deploy = workflow["jobs"]["deploy"]
    assert deploy["runs-on"] == ["self-hosted", "Linux", "X64", "mise-ci"]

    steps = deploy["steps"]
    verification = next(step for step in steps if step["name"] == "Verify successful trusted CI and current main SHA")
    assert "verify_deployment_ci.py" in verification["run"]
    target_checkout = next(step for step in steps if step["name"] == "Check out the verified deployment revision")
    assert "github.event.workflow_run.head_sha" in target_checkout["with"]["ref"]
    assert "inputs.sha" in target_checkout["with"]["ref"]
    assert steps.index(verification) < steps.index(target_checkout)
    deployment = next(step for step in steps if step["name"] == "Deploy the verified revision")
    assert '"$MISE_TARGET_SHA"' in deployment["run"]
