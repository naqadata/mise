import copy
import json
import subprocess
import sys
from pathlib import Path

import pytest
from jsonschema import Draft202012Validator, FormatChecker
from mise_api.contract import (
    ContractError,
    canonical_digest,
    normalize_rationals,
    parse_json,
    validate_envelope,
    validate_recipe,
)

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = json.loads((ROOT / "contracts/recipe-v1.schema.json").read_text())
FIXTURE = json.loads((ROOT / "contracts/fixture-synthetic-a.json").read_text())
POC_DIR = ROOT / "research/m0/poc/mise6-local-importer"
POC_SCHEMA = json.loads((POC_DIR / "recipe.schema.json").read_text())
POC_FIXTURE = json.loads((POC_DIR / "fixtures/recipe-v1-synthetic.json").read_text())
ENVELOPE = json.loads((ROOT / "contracts/fixture-envelope-synthetic.json").read_text())
NEGATIVE = json.loads((ROOT / "contracts/negative-cases.json").read_text())
VECTORS = json.loads((ROOT / "contracts/golden-digests.json").read_text())
POSITIVE = [json.loads((ROOT / "contracts" / name).read_text()) for name in (
    "fixture-synthetic-a.json",
    "fixture-synthetic-b.json",
    "fixture-synthetic-c.json",
)]


def test_sanitized_synthetic_fixture_matches_m0_schema() -> None:
    Draft202012Validator.check_schema(SCHEMA)
    errors = list(Draft202012Validator(SCHEMA, format_checker=FormatChecker()).iter_errors(FIXTURE))

    assert not errors, "\n".join(error.message for error in errors)


def test_preserved_poc_schema_and_fixture_match_contract() -> None:
    assert POC_SCHEMA == SCHEMA
    errors = list(
        Draft202012Validator(POC_SCHEMA, format_checker=FormatChecker()).iter_errors(POC_FIXTURE)
    )

    assert not errors, "\n".join(error.message for error in errors)


def test_poc_harness_requires_explicit_network_opt_in() -> None:
    result = subprocess.run(
        [sys.executable, str(POC_DIR / "poll.py"), "receipt-example"],
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 2
    assert "network access is disabled" in result.stderr


def _set_path(value: dict, path: str, replacement: object, remove: bool = False) -> None:
    parts = path.split(".")
    target = value
    for part in parts[:-1]:
        key = int(part) if isinstance(target, list) else part
        if isinstance(target, dict) and key not in target:
            target[key] = {}
        target = target[key]
    key = int(parts[-1]) if isinstance(target, list) else parts[-1]
    if remove:
        del target[key]
    else:
        target[key] = replacement


def test_submission_envelope_is_valid() -> None:
    assert validate_envelope(ENVELOPE) == ENVELOPE


@pytest.mark.parametrize("field,value", [("submissionId", "not-a-uuid"), ("payload.provenance.extractedAt", "2026-13-45T25:61:00Z")])
def test_envelope_rejects_invalid_uuid_and_date_time(field: str, value: str) -> None:
    candidate = copy.deepcopy(ENVELOPE)
    _set_path(candidate, field, value)
    with pytest.raises(ContractError):
        validate_envelope(candidate)


@pytest.mark.parametrize("fixture", POSITIVE, ids=lambda item: item["recipe"]["title"])
def test_all_mise4_positive_fixtures_validate(fixture: dict) -> None:
    assert validate_recipe(fixture) == fixture


def test_step_ids_must_be_unique() -> None:
    candidate = copy.deepcopy(FIXTURE)
    step = copy.deepcopy(candidate["recipe"]["instructionGroups"][0]["steps"][0])
    candidate["recipe"]["instructionGroups"][0]["steps"].append(step)
    with pytest.raises(ContractError, match="step IDs"):
        validate_recipe(candidate)


def test_safe_https_metadata_is_preserved_without_fetching() -> None:
    candidate = copy.deepcopy(FIXTURE)
    source_url = "https://example.test/recipe?id=synthetic"
    photo_url = "https://example.test/synthetic.jpg"
    candidate["provenance"]["sourceUrl"] = source_url
    candidate["recipe"]["photos"] = [{"kind": "external_url", "reference": photo_url}]
    validated = validate_recipe(candidate)
    assert validated["provenance"]["sourceUrl"] == source_url
    assert validated["recipe"]["photos"][0]["reference"] == photo_url


@pytest.mark.parametrize("case", NEGATIVE["cases"], ids=lambda case: case["name"])
def test_semantic_negative_fixtures_are_rejected(case: dict) -> None:
    candidate = copy.deepcopy(FIXTURE)
    _set_path(candidate, case["path"], case.get("value"), case.get("op") == "remove")
    with pytest.raises(ContractError):
        validate_recipe(candidate)


@pytest.mark.parametrize("case", NEGATIVE["rawJsonCases"], ids=lambda case: case["name"])
def test_strict_json_negative_fixtures_are_rejected(case: dict) -> None:
    with pytest.raises(ContractError):
        parse_json(case["json"])


def test_depth_and_utf8_byte_bounds_are_enforced() -> None:
    with pytest.raises(ContractError, match="100 KiB"):
        parse_json('"' + "é" * 51_200 + '"')
    with pytest.raises(ContractError, match="nesting"):
        parse_json("[" * 33 + "0" + "]" * 33)


@pytest.mark.parametrize("collection,limit", [("ingredientGroups", 500), ("instructionGroups", 500)])
def test_aggregate_recipe_array_bounds_are_enforced(collection: str, limit: int) -> None:
    candidate = copy.deepcopy(FIXTURE)
    group_key = "items" if collection == "ingredientGroups" else "steps"
    example = (
        {"id": "i", "name": "x", "display": "1 x", "measurement": {"quantity": {"kind": "exact", "value": {"n": 1, "d": 1}}, "unit": "item", "approximate": False}, "optional": False}
        if collection == "ingredientGroups"
        else {"id": "s", "text": "x"}
    )
    candidate["recipe"][collection] = [
        {group_key: [copy.deepcopy(example) for _ in range(size)]}
        for size in (200, 200, 101)
    ]
    with pytest.raises(ContractError, match="500 aggregate"):
        validate_recipe(candidate)


def test_rational_normalizer_returns_a_copy_and_validator_requires_reduced_values() -> None:
    candidate = copy.deepcopy(FIXTURE)
    candidate["recipe"]["ingredientGroups"][0]["items"][0]["measurement"]["quantity"]["value"] = {"n": 2, "d": 4}
    normalized = normalize_rationals(candidate)
    assert candidate["recipe"]["ingredientGroups"][0]["items"][0]["measurement"]["quantity"]["value"] == {"n": 2, "d": 4}
    assert normalized["recipe"]["ingredientGroups"][0]["items"][0]["measurement"]["quantity"]["value"] == {"n": 1, "d": 2}
    with pytest.raises(ContractError, match="reduced"):
        validate_recipe(candidate)


def test_golden_digest_matches_rfc8785_sha256() -> None:
    for vector in VECTORS["vectors"]:
        payload = json.loads((ROOT / "contracts" / vector["payload"]).read_text())
        assert canonical_digest(payload) == vector["digest"]
