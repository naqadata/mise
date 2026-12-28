import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def just(*args):
    result = subprocess.run(["just", *args], cwd=ROOT, check=True, capture_output=True, text=True)
    return result.stdout + result.stderr


def test_public_listing_and_default():
    listing = just("--list")
    assert set(re.findall(r"^    ([\w-]+)(?:\s|$)", listing, re.MULTILINE)) == {
        "apk", "apk-install", "apk-deploy", "devices", "bootstrap"
    }
    assert "[Android]" in listing and "[Setup]" in listing
    assert set(re.findall(r"^    ([\w-]+)(?:\s|$)", just(), re.MULTILINE)) == {
        "apk", "apk-install", "apk-deploy", "devices", "bootstrap"
    }


def test_production_aliases_forward_arguments():
    for old, new, args in [
        ("deploy", "prod-deploy", ("host-example", "version-example")),
        ("deploy-status", "prod-status", ("host-example",)),
        ("deploy-rollback", "prod-rollback", ("host-example",)),
    ]:
        assert just("--dry-run", old, *args) == just("--dry-run", new, *args)
        assert just("--dry-run", old) == just("--dry-run", new)


def test_compose_dependency_graph():
    smoke = just("--dry-run", "compose-smoke")
    assert smoke.index("compose-init.py") < smoke.index("check-compose.py dev") < smoke.index("up --build") < smoke.index("compose-smoke.py")
    assert "compose-init.py" in just("--dry-run", "compose-prod-check")
    for recipe in ("lint", "typecheck", "mobile-typecheck", "mobile-test", "test", "build", "importer-compose-check", "compose-down", "api", "web", "mobile", "mobile-android", "private-check", "private-init", "private-update", "private-status", "private-snapshot"):
        assert just("--dry-run", recipe)
    for recipe in ("private-verify-snapshot", "private-restore-snapshot"):
        assert just("--dry-run", recipe, "example")
