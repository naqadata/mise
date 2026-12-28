import importlib.util
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

SPEC = importlib.util.spec_from_file_location("android_apk", Path(__file__).parents[1] / "scripts/android-apk.py")
apk = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(apk)


def run_workflow(monkeypatch, tmp_path, devices, action="install", target="", *, exists=True, fail=None, interactive=False, choice=""):
    calls = []
    artifact = tmp_path / "release.apk"
    if exists:
        artifact.touch()
    monkeypatch.setattr(apk, "APK", artifact)
    monkeypatch.setattr(sys, "argv", ["android-apk.py", action, target])
    monkeypatch.setattr(sys.stdin, "isatty", lambda: interactive)
    monkeypatch.setattr("builtins.input", lambda _: choice)

    def run(args, **kwargs):
        calls.append(args)
        if args[:2] == ["adb", "devices"]:
            return SimpleNamespace(stdout="List of devices attached\n" + devices, returncode=0)
        if fail and (fail in args or any(str(arg).endswith(fail) for arg in args)):
            if kwargs.get("check"):
                raise subprocess.CalledProcessError(1, args)
            return SimpleNamespace(returncode=1)
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(subprocess, "run", run)
    return calls


def test_parse_adb_devices_preserves_spaces_in_duplicate_wireless_serial():
    output = (
        "List of devices attached\n"
        "adb-device-serial device product:phone model:phone device:phone\n"
        "adb-device-serial (2)._adb-tls-connect._tcp device product:phone model:phone device:phone\n"
        "adb-offline (3)._adb-tls-connect._tcp offline\n"
    )
    assert apk.parse_adb_devices(output) == [
        ("adb-device-serial", "device"),
        ("adb-device-serial (2)._adb-tls-connect._tcp", "device"),
        ("adb-offline (3)._adb-tls-connect._tcp", "offline"),
    ]


@pytest.mark.parametrize("devices,target", [("", ""), ("a unauthorized\n", ""), ("a offline\n", "all"), ("a device\n", "missing"), ("a device\nb device\n", "")])
def test_selection_rejects_before_build(monkeypatch, tmp_path, devices, target):
    calls = run_workflow(monkeypatch, tmp_path, devices, "deploy", target)
    with pytest.raises(ValueError):
        apk.main()
    assert len(calls) == 1


def test_deploy_builds_once_and_installs_ready_devices(monkeypatch, tmp_path):
    calls = run_workflow(monkeypatch, tmp_path, "a device\nb device\nc offline\nd unauthorized\n", "deploy", "all")
    assert apk.main() == 0
    assert sum("android-release-build.sh" in str(c) for c in calls) == 1
    assert [c[2] for c in calls if c[:2] == ["adb", "-s"]] == ["a", "b"]
    assert all(c[3:5] == ["install", "-r"] for c in calls if c[:2] == ["adb", "-s"])


@pytest.mark.parametrize("target,interactive,choice,expected", [("", False, "", "a"), ("b", False, "", "b"), ("", True, "2", "b")])
def test_select_device(monkeypatch, tmp_path, target, interactive, choice, expected):
    devices = "a device\n" if expected == "a" else "a device\nb device\n"
    calls = run_workflow(monkeypatch, tmp_path, devices, target=target, interactive=interactive, choice=choice)
    assert apk.main() == 0
    assert [c[2] for c in calls if c[:2] == ["adb", "-s"]] == [expected]


def test_cancel(monkeypatch, tmp_path):
    calls = run_workflow(monkeypatch, tmp_path, "a device\nb device\n", "deploy", interactive=True)
    with pytest.raises(ValueError, match="cancelled"):
        apk.main()
    assert len(calls) == 1


@pytest.mark.parametrize("exists,fail", [(False, None), (True, "android-release-verify.sh"), (True, "android-release-build.sh")])
def test_no_install_on_missing_invalid_or_build_failure(monkeypatch, tmp_path, exists, fail):
    calls = run_workflow(monkeypatch, tmp_path, "a device\n", "deploy" if fail == "android-release-build.sh" else "install", exists=exists, fail=fail)
    with pytest.raises((ValueError, subprocess.CalledProcessError)):
        apk.main()
    assert not any(c[:2] == ["adb", "-s"] for c in calls)


def test_install_failure_reported_without_reselecting(monkeypatch, tmp_path):
    calls = run_workflow(monkeypatch, tmp_path, "a device\nb device\n", target="all", fail="a")
    assert apk.main() == 1
    assert [c[2] for c in calls if c[:2] == ["adb", "-s"]] == ["a", "b"]
