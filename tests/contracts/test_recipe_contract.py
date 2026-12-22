import json
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = json.loads((ROOT / "contracts/recipe-v1.schema.json").read_text())
FIXTURE = json.loads((ROOT / "contracts/fixture-synthetic-a.json").read_text())


def test_sanitized_synthetic_fixture_matches_m0_schema() -> None:
    Draft202012Validator.check_schema(SCHEMA)
    errors = list(Draft202012Validator(SCHEMA, format_checker=FormatChecker()).iter_errors(FIXTURE))

    assert not errors, "\n".join(error.message for error in errors)
