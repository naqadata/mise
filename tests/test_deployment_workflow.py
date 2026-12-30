from __future__ import annotations

from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
CI_WORKFLOW = ROOT / ".github/workflows/ci.yaml"
DEPLOY_WORKFLOW = ROOT / ".github/workflows/deploy.yaml"


def read_workflow(path: Path) -> dict[str, object]:
    return yaml.load(path.read_text(encoding="utf-8"), Loader=yaml.BaseLoader)


def test_ci_workflow_runs_full_quality_only_for_pull_requests() -> None:
    workflow = read_workflow(CI_WORKFLOW)
    assert set(workflow["jobs"]) == {"quality", "guest-listener-regression"}
    triggers = workflow["on"]
    assert set(triggers) == {"pull_request"}
    assert "workflow_dispatch" not in triggers


def test_deploy_runs_on_main_push_or_manual_dispatch() -> None:
    workflow = read_workflow(DEPLOY_WORKFLOW)
    triggers = workflow["on"]
    assert triggers["push"]["branches"] == ["main"]
    assert "workflow_run" not in triggers
    manual_input = triggers["workflow_dispatch"]["inputs"]["sha"]
    assert manual_input["required"] == "true"
    assert manual_input["type"] == "string"

    deploy = workflow["jobs"]["deploy"]
    guard = deploy["if"]
    assert "github.event_name == 'push'" in guard
    assert "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'" in guard
    assert "vars.MISE_47_RECOVERY_ACCEPTED == 'true'" in guard
    assert "vars.MISE_AUTO_DEPLOY_ENABLED == 'true'" in guard
    assert "vars.MISE_SELF_HOSTED_ENABLED == 'true'" in guard


def test_deploy_verifies_ci_before_target_checkout_and_keeps_serialized_production_guards() -> None:
    workflow = read_workflow(DEPLOY_WORKFLOW)
    assert workflow["permissions"] == {"actions": "read", "contents": "read", "pull-requests": "read"}
    assert workflow["concurrency"] == {"group": "mise-production-deploy", "cancel-in-progress": "false"}
    deploy = workflow["jobs"]["deploy"]
    assert deploy["runs-on"] == ["self-hosted", "Linux", "X64", "mise-ci"]

    steps = deploy["steps"]
    verification = next(step for step in steps if step["name"] == "Verify successful trusted CI and current main SHA")
    assert "verify_deployment_ci.py" in verification["run"]
    trusted_checkout = next(step for step in steps if step["name"] == "Check out trusted Deploy workflow source")
    assert trusted_checkout["with"]["fetch-depth"] == "0"
    recheck = next(step for step in steps if step["name"] == "Recheck current main immediately before deployment")
    target_checkout = next(step for step in steps if step["name"] == "Check out the verified deployment revision")
    assert "env.MISE_TARGET_SHA" in target_checkout["with"]["ref"]
    assert "inputs.sha" in deploy["env"]["MISE_TARGET_SHA"]
    assert steps.index(verification) < steps.index(target_checkout)
    deployment = next(step for step in steps if step["name"] == "Deploy the verified revision")
    assert deployment["env"]["MISE_DEPLOY_REMOTE"] == "${{ github.server_url }}/${{ github.repository }}"
    assert '"$MISE_TARGET_SHA"' in deployment["run"]
    assert steps.index(target_checkout) < steps.index(recheck) < steps.index(deployment)
