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
    project_recipe_method,
    resolve_quantity_reference,
    submission_digest,
    validate_envelope,
    validate_recipe,
)

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = json.loads((ROOT / "contracts/recipe-v1.schema.json").read_text())
SCHEMA_V2 = json.loads((ROOT / "contracts/recipe-v2.schema.json").read_text())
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
V2_FIXTURE = json.loads((ROOT / "contracts/fixture-v2-synthetic.json").read_text())
V2_ENVELOPE = json.loads((ROOT / "contracts/fixture-envelope-v2-synthetic.json").read_text())
V2_NEGATIVE = json.loads((ROOT / "contracts/v2-negative-cases.json").read_text())
V3_FIXTURE = json.loads((ROOT / "contracts/fixture-v3-synthetic.json").read_text())
UPDATE_ENVELOPE = json.loads((ROOT / "contracts/fixture-envelope-update-synthetic.json").read_text())


def test_v3_shared_and_method_content_validate_and_project_deterministically() -> None:
    assert validate_recipe(copy.deepcopy(V3_FIXTURE)) == V3_FIXTURE
    oven = project_recipe_method(V3_FIXTURE)
    smoked = project_recipe_method(V3_FIXTURE, "smoked")
    assert [item["id"] for group in oven["ingredientGroups"] for item in group["items"]] == ["tomato", "flour", "salt", "oil"]
    assert [item["id"] for group in smoked["ingredientGroups"] for item in group["items"]][-1] == "pecan-chips"
    assert [step["id"] for group in oven["instructionGroups"] for step in group["steps"]] == ["prep", "cook-oven", "rest"]
    assert [step["id"] for group in smoked["instructionGroups"] for step in group["steps"]] == ["prep", "cook-smoked", "rest"]
    assert "smoker box" not in oven["equipment"] and "smoker box" in smoked["equipment"]


def test_v3_rejects_invalid_default_and_cross_method_ingredient_reference() -> None:
    candidate = copy.deepcopy(V3_FIXTURE)
    candidate["recipe"]["defaultMethodId"] = "missing"
    with pytest.raises(ContractError, match="defaultMethodId"):
        validate_recipe(candidate)
    candidate = copy.deepcopy(V3_FIXTURE)
    step = candidate["recipe"]["instructionSequence"][1]["methods"][0]["instructionGroups"][0]["steps"][0]
    step["ingredientIds"].append("pecan-chips")
    with pytest.raises(ContractError, match="ingredient references"):
        validate_recipe(candidate)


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


def test_submission_v2_schema_tracks_authoritative_v2_step_definition() -> None:
    submission = json.loads((ROOT / "contracts/submission-v1.schema.json").read_text())
    def namespaced(value: object) -> object:
        if isinstance(value, dict):
            result = {key: namespaced(item) for key, item in value.items()}
            ref = result.get("$ref")
            if isinstance(ref, str) and ref.startswith("#/$defs/"):
                result["$ref"] = ref + "V2"
            return result
        if isinstance(value, list):
            return [namespaced(item) for item in value]
        return value

    for name, definition in SCHEMA_V2["$defs"].items():
        assert submission["$defs"][f"{name}V2"] == namespaced(definition), name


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


def test_update_envelope_is_valid_and_digest_binds_revision_and_changed_fields() -> None:
    assert validate_envelope(UPDATE_ENVELOPE) == UPDATE_ENVELOPE
    original = submission_digest(UPDATE_ENVELOPE)
    assert original == "f83f72247130fe5443b1b8b8d12c657c7c44f9a555d6377e20ac1957e0b16cf6"
    for field, value in (("expectedRevision", 5), ("changedFields", ["tags"])):
        candidate = copy.deepcopy(UPDATE_ENVELOPE)
        candidate[field] = value
        assert submission_digest(candidate) != original


@pytest.mark.parametrize("field,value", [
    ("recipeId", "not-a-uuid"),
    ("expectedRevision", 0),
    ("changedFields", ["provenance"]),
    ("changedFields", ["title", "title"]),
    ("payload.schemaVersion", 4),
])
def test_update_envelope_rejects_invalid_target_revision_or_mask(field: str, value: object) -> None:
    candidate = copy.deepcopy(UPDATE_ENVELOPE)
    _set_path(candidate, field, value)
    with pytest.raises(ContractError):
        validate_envelope(candidate)


def test_shared_v2_conformance_fixture_validates_and_allows_repeated_references() -> None:
    assert validate_recipe(V2_FIXTURE) == V2_FIXTURE
    assert validate_envelope(V2_ENVELOPE) == V2_ENVELOPE
    candidate = copy.deepcopy(V2_FIXTURE)
    step = candidate["recipe"]["instructionGroups"][0]["steps"][0]
    reference = next(part for part in step["content"] if part["kind"] == "ingredient_quantity")
    duplicate = copy.deepcopy(reference)
    duplicate["id"] = "ref-tomato-repeat"
    step["content"].extend([{"kind": "text", "text": " and "}, duplicate])
    step["text"] = "".join(part.get("text", part.get("original", "")) for part in step["content"])
    assert validate_recipe(candidate) == candidate
    references = [part for part in step["content"] if part["kind"] == "ingredient_quantity"]
    resolved = resolve_quantity_reference(V2_FIXTURE, references[0])
    assert resolved["quantity"] == {"kind": "exact", "value": {"n": 1, "d": 2}}
    ranged = resolve_quantity_reference(V2_FIXTURE, references[1])
    assert ranged["quantity"] == {"kind": "range", "min": {"n": 30, "d": 1}, "max": {"n": 40, "d": 1}}


@pytest.mark.parametrize("version", [[], {}, True, False])
def test_malformed_schema_versions_are_controlled_contract_errors(version: object) -> None:
    candidate = copy.deepcopy(V2_FIXTURE)
    candidate["schemaVersion"] = version
    with pytest.raises(ContractError):
        validate_recipe(candidate)


@pytest.mark.parametrize(("fixture", "version"), [(FIXTURE, 1), (V2_FIXTURE, 2)])
def test_integral_decimal_schema_versions_match_javascript_json_number_semantics(
    fixture: dict, version: int
) -> None:
    candidate = copy.deepcopy(fixture)
    candidate["schemaVersion"] = float(version)
    parsed = parse_json(json.dumps(candidate))
    assert parsed["schemaVersion"] == float(version)
    assert validate_recipe(parsed) == parsed


def test_integer_valued_float_rational_matches_javascript_integer_semantics() -> None:
    candidate = copy.deepcopy(V2_FIXTURE)
    candidate["recipe"]["ingredientGroups"][0]["items"][0]["measurement"]["quantity"]["value"]["n"] = 1.0
    assert validate_recipe(candidate) == candidate


@pytest.mark.parametrize("case", V2_NEGATIVE["cases"], ids=lambda case: case["name"])
def test_shared_v2_negative_conformance_cases(case: dict) -> None:
    candidate = copy.deepcopy(V2_FIXTURE)
    _set_path(candidate, case["path"], case["value"], case.get("op") == "remove")
    with pytest.raises(ContractError):
        validate_recipe(candidate)


def test_quantity_resolution_falls_back_identically_when_fraction_exceeds_contract_bounds() -> None:
    candidate = copy.deepcopy(V2_FIXTURE)
    ingredient = next(item for group in candidate["recipe"]["ingredientGroups"] for item in group["items"] if item["id"] == "tomato")
    ingredient["measurement"]["quantity"]["value"] = {"n": 1, "d": 999999929}
    step = candidate["recipe"]["instructionGroups"][0]["steps"][0]
    reference = next(part for part in step["content"] if part["kind"] == "ingredient_quantity")
    reference["quantity"]["value"] = {"n": 1, "d": 999999937}
    assert resolve_quantity_reference(candidate, reference) == {"resolved": False, "original": reference["original"]}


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
