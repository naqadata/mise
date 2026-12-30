import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize(
    "fingerprint,signer,expected,reason",
    [
        (None, "a" * 64, False, "trusted signing fingerprint"),
        ("", "a" * 64, False, "64 hexadecimal"),
        ("g" * 64, "a" * 64, False, "64 hexadecimal"),
        ("a" * 63, "a" * 64, False, "64 hexadecimal"),
        ("a" * 64, "", False, "does not match"),
        ("b" * 64, "a" * 64, False, "does not match"),
        ("A" * 64 + "\n", "a" * 64, True, ""),
    ],
)
def test_publish_requires_valid_matching_fingerprint(tmp_path, fingerprint, signer, expected, reason):
    mobile = tmp_path / "repo/apps/mobile"
    scripts = mobile / "scripts"
    scripts.mkdir(parents=True)
    shutil.copy(ROOT / "apps/mobile/scripts/android-release-publish.sh", scripts)
    shutil.copy(ROOT / "apps/mobile/app.json", mobile / "app.json")
    config = json.loads((mobile / "app.json").read_text())["expo"]
    certificate = tmp_path / "fingerprint"
    if fingerprint is not None:
        certificate.write_text(fingerprint)
    apk = mobile / "android/app/build/outputs/apk/release/app-release.apk"
    apk.parent.mkdir(parents=True)
    build = scripts / "android-release-build.sh"
    build.write_text('#!/bin/sh\nprintf synthetic > "$TEST_APK"\n')
    build.chmod(0o755)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake_git = bin_dir / "git"
    fake_git.write_text('#!/bin/sh\ncase "$*" in *"branch --show-current"*) echo main;; *rev-parse*) printf "%040d\\n" 0;; esac\n')
    fake_git.chmod(0o755)
    fake_gh = bin_dir / "gh"
    fake_gh.write_text('#!/bin/sh\ncase "$*" in *nameWithOwner*) echo example/mise;; *isPrivate*) echo true;; "release create"*) touch "$TEST_RELEASE";; *) exit 1;; esac\n')
    fake_gh.chmod(0o755)
    tools = tmp_path / "sdk/build-tools/1"
    tools.mkdir(parents=True)
    aapt = tools / "aapt"
    aapt.write_text(f"#!/bin/sh\necho \"package: name='{config['android']['package']}' versionCode='{config['android']['versionCode']}' versionName='{config['version']}'\"\n")
    aapt.chmod(0o755)
    apksigner = tools / "apksigner"
    apksigner.write_text(f"#!/bin/sh\n[ \"$2\" != --print-certs ] || echo 'Signer #1 certificate SHA-256 digest: {signer}'\n")
    apksigner.chmod(0o755)
    release = tmp_path / "release-created"
    result = subprocess.run(
        ["bash", str(scripts / "android-release-publish.sh"), f"android-v{config['version']}"],
        env={**os.environ, "MISE_ANDROID_RELEASE_REPOSITORY": "example/mise", "MISE_ANDROID_CERTIFICATE_FILE": str(certificate),
             "ANDROID_HOME": str(tmp_path / "sdk"), "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
             "TEST_APK": str(apk), "TEST_RELEASE": str(release)},
        text=True, capture_output=True, check=False,
    )
    assert (result.returncode == 0) is expected, result.stderr
    assert release.exists() is expected
    if reason:
        assert reason in result.stderr
