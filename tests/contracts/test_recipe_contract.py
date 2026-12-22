import json
import subprocess
import sys
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = json.loads((ROOT / "contracts/recipe-v1.schema.json").read_text())
FIXTURE = json.loads((ROOT / "contracts/fixture-synthetic-a.json").read_text())
POC_DIR = ROOT / "research/m0/poc/mise6-local-importer"
POC_SCHEMA = json.loads((POC_DIR / "recipe.schema.json").read_text())
POC_FIXTURE = json.loads((POC_DIR / "fixtures/recipe-v1-synthetic.json").read_text())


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
