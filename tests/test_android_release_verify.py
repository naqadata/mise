import json
import os
import shutil
import subprocess
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize(
    "debuggable,entries,success,reason,expected_fingerprint",
    [
        (False, {"assets/index.android.bundle": b"bundle", "assets/app.config": b"config"}, True, "", "a" * 64),
        (True, {"assets/index.android.bundle": b"bundle", "assets/app.config": b"config"}, False, "debuggable", "a" * 64),
        (False, {"assets/app.config": b"config"}, False, "index.android.bundle", "a" * 64),
        (False, {"assets/index.android.bundle": b"", "assets/app.config": b"config"}, False, "index.android.bundle", "a" * 64),
        (False, {"assets/index.android.bundle": b"bundle"}, False, "app.config", "a" * 64),
        (False, {"assets/index.android.bundle": b"bundle", "assets/app.config": b"config"}, False, "does not match", "b" * 64),
        (False, {"assets/index.android.bundle": b"bundle", "assets/app.config": b"config"}, False, "64 hexadecimal", "invalid"),
        (False, {"assets/index.android.bundle": b"bundle", "assets/app.config": b"config"}, False, "trusted signing fingerprint", None),
    ],
)
def test_release_verifier_rejects_development_or_incomplete_apks(tmp_path, debuggable, entries, success, reason, expected_fingerprint):
    mobile = tmp_path / "apps/mobile"
    scripts = mobile / "scripts"
    scripts.mkdir(parents=True)
    for name in ("android-release-verify.sh", "android-release-verify-assets.py"):
        shutil.copy(ROOT / "apps/mobile/scripts" / name, scripts / name)
    shutil.copy(ROOT / "apps/mobile/app.json", mobile / "app.json")
    certificate = "a" * 64
    (mobile / ".local").mkdir()
    if expected_fingerprint is not None:
        (mobile / ".local/release-certificate.sha256").write_text(expected_fingerprint)
    artifact = mobile / "android/app/build/outputs/apk/release/app-release.apk"
    artifact.parent.mkdir(parents=True)
    with zipfile.ZipFile(artifact, "w") as apk:
        for name, data in entries.items():
            apk.writestr(name, data)

    build_tools = tmp_path / "sdk/build-tools/1"
    build_tools.mkdir(parents=True)
    aapt = build_tools / "aapt"
    config = json.loads((mobile / "app.json").read_text())["expo"]
    package = config["android"]["package"]
    code = config["android"]["versionCode"]
    version = config["version"]
    aapt.write_text(f"#!/bin/sh\necho \"package: name='{package}' versionCode='{code}' versionName='{version}'\"\n" + ("echo application-debuggable\n" if debuggable else ""))
    aapt.chmod(0o755)
    signer = build_tools / "apksigner"
    signer.write_text(f"#!/bin/sh\necho 'Signer #1 certificate SHA-256 digest: {certificate}'\n")
    signer.chmod(0o755)
    result = subprocess.run(
        ["bash", str(scripts / "android-release-verify.sh")],
        env={**os.environ, "ANDROID_HOME": str(tmp_path / "sdk"), "MISE_ANDROID_CERTIFICATE_FILE": str(mobile / ".local/release-certificate.sha256")},
        text=True, capture_output=True, check=False,
    )
    assert (result.returncode == 0) == success, result.stderr
    if reason:
        assert reason in result.stderr


def test_failed_build_removes_stale_release(tmp_path):
    mobile = tmp_path / "apps/mobile"
    scripts = mobile / "scripts"
    scripts.mkdir(parents=True)
    shutil.copy(ROOT / "apps/mobile/scripts/android-release-build.sh", scripts)
    artifact = mobile / "android/app/build/outputs/apk/release/app-release.apk"
    artifact.parent.mkdir(parents=True)
    artifact.write_bytes(b"old release")
    result = subprocess.run(
        ["bash", str(scripts / "android-release-build.sh")],
        env={**os.environ, "HOME": str(tmp_path)},
        text=True, capture_output=True, check=False,
    )
    assert result.returncode != 0
    assert not artifact.exists()


@pytest.mark.parametrize("verify_status", [0, 47])
@pytest.mark.parametrize("alternate_keystore", [False, True])
def test_build_removes_new_apk_only_when_verification_fails(tmp_path, verify_status, alternate_keystore):
    mobile = tmp_path / "repo/apps/mobile"
    scripts = mobile / "scripts"
    scripts.mkdir(parents=True)
    shutil.copy(ROOT / "apps/mobile/scripts/android-release-build.sh", scripts)
    (mobile / ".env").write_text("EXPO_PUBLIC_MISE_API_ORIGIN=http://localhost:8000\n")
    keystore = (tmp_path / "custom/signing.p12" if alternate_keystore else
                tmp_path / "home/Library/Application Support/Mise/Android/mise-release.p12")
    keystore.parent.mkdir(parents=True)
    keystore.write_text("synthetic keystore")
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for name, content in {
        "uname": "echo Darwin",
        "security": "echo synthetic-password",
        "python3": "exit 0",
    }.items():
        tool = bin_dir / name
        tool.write_text(f"#!/bin/sh\n{content}\n")
        tool.chmod(0o755)
    android = mobile / "android"
    android.mkdir()
    gradle = android / "gradlew"
    gradle.write_text(
        '#!/bin/sh\nmkdir -p app/build/outputs/apk/release\n'
        'printf fresh > app/build/outputs/apk/release/app-release.apk\n'
    )
    gradle.chmod(0o755)
    verifier = scripts / "android-release-verify.sh"
    verifier.write_text(
        '#!/bin/sh\n[ "$(cat "$TEST_APK")" = fresh ] || exit 99\n'
        'printf verified > "$TEST_MARKER"\nexit "$VERIFY_STATUS"\n'
    )
    verifier.chmod(0o755)
    artifact = android / "app/build/outputs/apk/release/app-release.apk"
    marker = tmp_path / "verification-reached"
    environment = {
        **os.environ, "HOME": str(tmp_path / "home"), "ANDROID_HOME": str(tmp_path / "sdk"),
        "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}", "MISE_ANDROID_ABIS": "arm64-v8a",
        "TEST_APK": str(artifact), "TEST_MARKER": str(marker), "VERIFY_STATUS": str(verify_status),
    }
    environment.pop("MISE_ANDROID_KEYSTORE_PATH", None)
    if alternate_keystore:
        environment["MISE_ANDROID_KEYSTORE_PATH"] = str(keystore)
    result = subprocess.run(
        ["bash", str(scripts / "android-release-build.sh")],
        env=environment,
        text=True, capture_output=True, check=False,
    )
    assert result.returncode == verify_status, result.stderr
    assert marker.read_text() == "verified"
    assert artifact.exists() is (verify_status == 0)
