"""Strict v1 recipe and submission validation shared by API callers."""

from __future__ import annotations

import copy
import hashlib
import json
import math
import re
from datetime import datetime
from fractions import Fraction
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID

import rfc8785
from jsonschema import Draft202012Validator, FormatChecker

ROOT = next(parent for parent in Path(__file__).resolve().parents if (parent / "contracts").is_dir())
MAX_JSON_BYTES = 100 * 1024
MAX_JSON_DEPTH = 32
MAX_INGREDIENTS = 500
MAX_STEPS = 500
MAX_SAFE_INTEGER = 2**53 - 1
SCHEMAS = {
    1: json.loads((ROOT / "contracts/recipe-v1.schema.json").read_text(encoding="utf-8")),
    2: json.loads((ROOT / "contracts/recipe-v2.schema.json").read_text(encoding="utf-8")),
    3: json.loads((ROOT / "contracts/recipe-v3.schema.json").read_text(encoding="utf-8")),
}
ENVELOPE_SCHEMA = json.loads((ROOT / "contracts/submission-v1.schema.json").read_text(encoding="utf-8"))
UPDATE_ENVELOPE_SCHEMA = json.loads((ROOT / "contracts/submission-v2.schema.json").read_text(encoding="utf-8"))
_format_checker = FormatChecker()


@_format_checker.checks("date-time")
def _is_rfc3339(value: Any) -> bool:
    if not isinstance(value, str):
        return True
    if not re.fullmatch(
        r"\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])[Tt](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)",
        value,
    ):
        return False
    try:
        datetime.fromisoformat(value[:-1] + "+00:00" if value[-1:].lower() == "z" else value)
    except ValueError:
        return False
    return True


_recipe_validators = {version: Draft202012Validator(schema, format_checker=_format_checker) for version, schema in SCHEMAS.items()}
_envelope_validator = Draft202012Validator(ENVELOPE_SCHEMA, format_checker=_format_checker)
_update_envelope_validator = Draft202012Validator(UPDATE_ENVELOPE_SCHEMA, format_checker=_format_checker)
for schema in SCHEMAS.values():
    Draft202012Validator.check_schema(schema)
Draft202012Validator.check_schema(ENVELOPE_SCHEMA)
Draft202012Validator.check_schema(UPDATE_ENVELOPE_SCHEMA)


class ContractError(ValueError):
    """Input fails a structural, semantic, or resource bound."""


def _object_without_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ContractError(f"duplicate JSON key: {key}")
        result[key] = value
    return result


def _reject_constant(value: str) -> None:
    raise ContractError(f"non-finite JSON number: {value}")


def parse_json(data: bytes | str, max_bytes: int = MAX_JSON_BYTES,
               max_depth: int = MAX_JSON_DEPTH) -> Any:
    """Parse bounded UTF-8 JSON while rejecting duplicate keys and invalid scalars."""
    if isinstance(data, str):
        try:
            raw = data.encode("utf-8", errors="strict")
        except UnicodeEncodeError as error:
            raise ContractError("invalid Unicode scalar") from error
    else:
        raw = data
    if not isinstance(max_bytes, int) or max_bytes < 1:
        raise ContractError("invalid JSON byte limit")
    if len(raw) > max_bytes:
        raise ContractError("JSON exceeds 100 KiB" if max_bytes == MAX_JSON_BYTES else "JSON exceeds byte limit")
    try:
        text = raw.decode("utf-8", errors="strict")
        value = json.loads(
            text,
            object_pairs_hook=_object_without_duplicate_keys,
            parse_constant=_reject_constant,
        )
    except (UnicodeDecodeError, json.JSONDecodeError, RecursionError) as error:
        raise ContractError("invalid UTF-8 JSON") from error
    _check_tree(value, max_depth=max_depth)
    return value


def _check_tree(value: Any, depth: int = 0, max_depth: int = MAX_JSON_DEPTH) -> None:
    if depth > max_depth:
        raise ContractError("JSON nesting exceeds 32 levels")
    if isinstance(value, str):
        if any(0xD800 <= ord(char) <= 0xDFFF for char in value):
            raise ContractError("invalid Unicode surrogate")
    elif isinstance(value, float) and not math.isfinite(value):
        raise ContractError("non-finite JSON number")
    elif isinstance(value, int) and abs(value) > MAX_SAFE_INTEGER:
        raise ContractError("integer exceeds the interoperable safe range")
    elif isinstance(value, list):
        for item in value:
            _check_tree(item, depth + 1, max_depth)
    elif isinstance(value, dict):
        for key, item in value.items():
            _check_tree(key, depth + 1, max_depth)
            _check_tree(item, depth + 1, max_depth)


def _check_encoded_size(value: Any) -> None:
    try:
        encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    except (UnicodeEncodeError, ValueError, TypeError) as error:
        raise ContractError("payload is not valid interoperable JSON") from error
    if len(encoded) > MAX_JSON_BYTES:
        raise ContractError("JSON exceeds 100 KiB")


def _walk_rationals(value: Any):
    if isinstance(value, dict):
        if set(value) == {"n", "d"} and all(_integer_number(value[k]) for k in ("n", "d")):
            yield value
        for child in value.values():
            yield from _walk_rationals(child)
    elif isinstance(value, list):
        for child in value:
            yield from _walk_rationals(child)


def normalize_rationals(payload: dict[str, Any]) -> dict[str, Any]:
    """Return an explicit draft copy with each rational reduced by its GCD."""
    result = copy.deepcopy(payload)
    for rational in _walk_rationals(result):
        if not all(_integer_number(rational[key]) for key in ("n", "d")):
            raise ContractError("rational numerator and denominator must be integers")
        rational["n"], rational["d"] = int(rational["n"]), int(rational["d"])
        if rational["n"] <= 0 or rational["d"] <= 0:
            raise ContractError("rational numerator and denominator must be positive")
        factor = math.gcd(rational["n"], rational["d"])
        rational["n"] //= factor
        rational["d"] //= factor
    return result


def _integer_number(value: Any) -> bool:
    return type(value) is int or (type(value) is float and math.isfinite(value) and value.is_integer())


def _fraction(rational: dict[str, int | float]) -> Fraction:
    if not all(_integer_number(rational.get(key)) for key in ("n", "d")):
        raise ContractError("rational numerator and denominator must be integers")
    numerator, denominator = int(rational["n"]), int(rational["d"])
    if numerator <= 0 or denominator <= 0:
        raise ContractError("rational numerator and denominator must be positive")
    if math.gcd(numerator, denominator) != 1:
        raise ContractError("rational must be reduced before approval")
    return Fraction(numerator, denominator)


def resolve_quantity_reference(payload: dict[str, Any], reference: dict[str, Any]) -> dict[str, Any]:
    """Resolve an authored full/fraction reference without rounding or unit conversion."""
    validate_recipe(payload)
    if payload["schemaVersion"] not in (2, 3) or reference.get("kind") != "ingredient_quantity":
        raise ContractError("quantity reference requires a v2 or v3 recipe reference")
    ingredient = next((item for group in _all_ingredient_groups(payload) for item in group["items"] if item["id"] == reference.get("ingredientId")), None)
    if ingredient is None:
        raise ContractError("quantity reference ingredient does not exist")
    measurement = copy.deepcopy(ingredient["measurement"])
    if reference["quantity"]["kind"] == "fraction":
        factor = _fraction(reference["quantity"]["value"])
        quantity = measurement["quantity"]
        if quantity["kind"] == "exact":
            value = _fraction(quantity["value"]) * factor
            if value.numerator > 1_000_000_000 or value.denominator > 1_000_000_000:
                return {"resolved": False, "original": reference["original"]}
            quantity["value"] = {"n": value.numerator, "d": value.denominator}
        elif quantity["kind"] == "range":
            for bound in ("min", "max"):
                value = _fraction(quantity[bound]) * factor
                if value.numerator > 1_000_000_000 or value.denominator > 1_000_000_000:
                    return {"resolved": False, "original": reference["original"]}
                quantity[bound] = {"n": value.numerator, "d": value.denominator}
        else:
            raise ContractError("partial reference requires an exact or range quantity")
    return measurement


def _all_ingredient_groups(payload: dict[str, Any]) -> list[dict[str, Any]]:
    recipe = payload["recipe"]
    groups = list(recipe["ingredientGroups"])
    if payload["schemaVersion"] == 3 and "instructionSequence" in recipe:
        for block in recipe["instructionSequence"]:
            if block["kind"] == "method":
                for method in block["methods"]:
                    groups.extend(method.get("ingredientGroups", []))
    return groups


def _scoped_recipe_content(payload: dict[str, Any]) -> list[tuple[str | None, list[dict[str, Any]], list[dict[str, Any]]]]:
    recipe = payload["recipe"]
    if payload["schemaVersion"] != 3 or "instructionSequence" not in recipe:
        return [(None, list(recipe["ingredientGroups"]), [step for group in recipe["instructionGroups"] for step in group["steps"]])]

    shared_groups = list(recipe["ingredientGroups"])
    scopes: list[tuple[str | None, list[dict[str, Any]], list[dict[str, Any]]]] = []
    for block in recipe["instructionSequence"]:
        if block["kind"] == "shared":
            scopes.append((None, shared_groups, [step for group in block["groups"] for step in group["steps"]]))
        else:
            for method in block["methods"]:
                scopes.append((method["id"], shared_groups + list(method.get("ingredientGroups", [])), [step for group in method["instructionGroups"] for step in group["steps"]]))
    return scopes


def project_recipe_method(payload: dict[str, Any], method_id: str | None = None) -> dict[str, Any]:
    """Return a deterministic selected-method view without changing canonical data."""
    validate_recipe(payload)
    recipe = copy.deepcopy(payload["recipe"])
    if payload["schemaVersion"] != 3 or "instructionSequence" not in recipe:
        recipe["instructionGroups"] = recipe.get("instructionGroups", [])
        return recipe
    method_id = method_id or recipe["defaultMethodId"]
    method_block = next(block for block in recipe["instructionSequence"] if block["kind"] == "method")
    method = next((candidate for candidate in method_block["methods"] if candidate["id"] == method_id), None)
    if method is None:
        raise ContractError("selected method does not exist")
    recipe["ingredientGroups"] += method.get("ingredientGroups", [])
    recipe["instructionGroups"] = []
    for block in recipe["instructionSequence"]:
        recipe["instructionGroups"].extend(block["groups"] if block["kind"] == "shared" else next(item for item in block["methods"] if item["id"] == method_id)["instructionGroups"])
    seen: set[str] = set()
    recipe["equipment"] = [item for item in recipe.get("equipment", []) + method.get("equipment", []) if not (item.strip().casefold() in seen or seen.add(item.strip().casefold()))]
    if method.get("times"):
        recipe["methodTimes"] = method["times"]
    return recipe


def _validate_url(value: str, label: str) -> None:
    try:
        parsed = urlsplit(value)
        hostname = parsed.hostname
        _ = parsed.port
    except ValueError as error:
        raise ContractError(f"{label} is not a valid HTTPS URL") from error
    if parsed.scheme.lower() != "https" or not hostname or parsed.username is not None:
        raise ContractError(f"{label} must be HTTPS without URL credentials")
    if "\\" in value or any(ord(char) < 0x20 for char in value):
        raise ContractError(f"{label} contains unsafe URL characters")


def validate_recipe(payload: Any) -> dict[str, Any]:
    _check_tree(payload)
    _check_encoded_size(payload)
    version = payload.get("schemaVersion") if isinstance(payload, dict) else None
    validator = _recipe_validators.get(int(version)) if _integer_number(version) else None
    if validator is None:
        raise ContractError("unsupported recipe schema version")
    errors = sorted(validator.iter_errors(payload), key=lambda error: list(error.absolute_path))
    if errors:
        raise ContractError("schema: " + "; ".join(error.message for error in errors[:8]))
    recipe = payload["recipe"]
    scopes = _scoped_recipe_content(payload)
    ingredient_groups = _all_ingredient_groups(payload)
    ingredients = [item for group in ingredient_groups for item in group["items"]]
    steps = [step for _, _, scoped_steps in scopes for step in scoped_steps]
    if len(ingredients) > MAX_INGREDIENTS:
        raise ContractError("recipe exceeds 500 aggregate ingredients")
    if len(steps) > MAX_STEPS:
        raise ContractError("recipe exceeds 500 aggregate steps")
    ingredient_ids = [item["id"] for item in ingredients]
    step_ids = [item["id"] for item in steps]
    if len(set(ingredient_ids)) != len(ingredient_ids):
        raise ContractError("ingredient IDs must be unique")
    if len(set(step_ids)) != len(step_ids):
        raise ContractError("step IDs must be unique")
    for rational in _walk_rationals(payload):
        _fraction(rational)
    for item in ingredients:
        quantity = item["measurement"]["quantity"]
        if quantity["kind"] == "range" and _fraction(quantity["min"]) > _fraction(quantity["max"]):
            raise ContractError(f"ingredient range is inverted: {item['id']}")
        package = item.get("packageSize", {}).get("measurement", {}).get("quantity")
        if package and package["kind"] not in ("exact", "range"):
            raise ContractError(f"package size must be numeric: {item['id']}")
        if package and package["kind"] == "range" and _fraction(package["min"]) > _fraction(package["max"]):
            raise ContractError(f"package size range is inverted: {item['id']}")
    reference_ids: set[str] = set()
    timer_ids: set[str] = set()
    for method_id, scoped_groups, scoped_steps in scopes:
      scoped_ingredient_ids = {item["id"] for group in scoped_groups for item in group["items"]}
      for step in scoped_steps:
        refs = step.get("ingredientIds", [])
        if len(refs) != len(set(refs)) or not set(refs) <= scoped_ingredient_ids:
            raise ContractError(f"step ingredient references must be unique and resolve: {step['id']}")
        duration = step.get("duration", {})
        if "maxSeconds" in duration and duration["minSeconds"] > duration["maxSeconds"]:
            raise ContractError(f"duration range is inverted: {step['id']}")
        for temperature in step.get("temperatures", []):
            if "max" in temperature and temperature["min"] > temperature["max"]:
                raise ContractError(f"temperature range is inverted: {step['id']}")
        if version in (2, 3) and "content" in step:
            if "".join(part.get("text", part.get("original", "")) for part in step["content"]) != step["text"]:
                raise ContractError(f"step content must reproduce original text: {step['id']}")
            for part in step["content"]:
                if part["kind"] != "ingredient_quantity":
                    continue
                if part["id"] in reference_ids or part["ingredientId"] not in scoped_ingredient_ids:
                    raise ContractError(f"ingredient quantity reference must be unique and resolve: {step['id']}")
                reference_ids.add(part["id"])
                if part["quantity"]["kind"] == "fraction":
                    fraction = part["quantity"]["value"]
                    if _fraction(fraction) > 1:
                        raise ContractError(f"ingredient quantity fraction must not exceed one: {part['id']}")
                    measurement = next(item["measurement"] for item in ingredients if item["id"] == part["ingredientId"])
                    if measurement["quantity"]["kind"] not in ("exact", "range"):
                        raise ContractError(f"partial reference requires numeric ingredient quantity: {part['id']}")
        for suggestion in step.get("timerSuggestions", []):
            if suggestion["id"] in timer_ids:
                raise ContractError(f"timer suggestion IDs must be unique: {suggestion['id']}")
            timer_ids.add(suggestion["id"])
    if version == 3 and "instructionSequence" in recipe:
        blocks = recipe["instructionSequence"]
        method_blocks = [block for block in blocks if block["kind"] == "method"]
        if len(method_blocks) != 1:
            raise ContractError("v3 recipes require exactly one method selection block")
        methods = method_blocks[0]["methods"]
        method_ids = [method["id"] for method in methods]
        if len(method_ids) != len(set(method_ids)) or recipe["defaultMethodId"] not in set(method_ids):
            raise ContractError("method IDs must be unique and defaultMethodId must name a method")
    for field in ("sourceUrl",):
        if field in payload["provenance"]:
            _validate_url(payload["provenance"][field], field)
    for photo in recipe.get("photos", []):
        if photo["kind"] == "external_url":
            _validate_url(photo["reference"], "photo URL")
        elif re.match(r"^(?:file:|/|\\\\|[A-Za-z]:[\\/])", photo["reference"], re.IGNORECASE):
            raise ContractError("asset references must be opaque IDs, not paths")
    return payload


def validate_envelope(envelope: Any) -> dict[str, Any]:
    _check_tree(envelope)
    _check_encoded_size(envelope)
    is_update = isinstance(envelope, dict) and envelope.get("operation") == "update"
    validator = _update_envelope_validator if is_update else _envelope_validator
    errors = list(validator.iter_errors(envelope))
    if errors:
        raise ContractError("envelope: " + "; ".join(error.message for error in errors[:8]))
    try:
        if (
            str(UUID(envelope["submissionId"])) != envelope["submissionId"].lower()
            or not re.fullmatch(
                r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",
                envelope["submissionId"],
                re.IGNORECASE,
            )
        ):
            raise ValueError("noncanonical UUID")
    except ValueError as error:
        raise ContractError("submissionId must be a canonical UUID") from error
    if is_update:
        candidate = envelope["payload"]
        # Provenance is owner-private metadata and is deliberately not shared with ChatGPT.
        # A harmless validation placeholder lets the existing versioned semantic validator
        # validate the complete candidate recipe without accepting or persisting provenance.
        validate_recipe({**candidate, "provenance": {"source": "chatgpt"}})
    else:
        validate_recipe(envelope["payload"])
    return envelope


def canonical_digest(payload: dict[str, Any]) -> str:
    """SHA-256 of RFC 8785 canonical bytes for the validated payload only."""
    validate_recipe(payload)
    return hashlib.sha256(rfc8785.dumps(payload)).hexdigest()


def submission_digest(envelope: dict[str, Any]) -> str:
    """Digest the content identity used for idempotent create or update retries."""
    if envelope.get("operation") != "update":
        return canonical_digest(envelope["payload"])
    identity = {
        "operation": "update",
        "recipeId": envelope["recipeId"].lower(),
        "expectedRevision": envelope["expectedRevision"],
        "changedFields": envelope["changedFields"],
        "payload": envelope["payload"],
    }
    return hashlib.sha256(rfc8785.dumps(identity)).hexdigest()
