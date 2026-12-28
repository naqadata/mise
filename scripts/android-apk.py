#!/usr/bin/env python3
"""Select authorized ADB devices and install the verified local release APK."""

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APK = ROOT / "apps/mobile/android/app/build/outputs/apk/release/app-release.apk"
SCRIPTS = ROOT / "apps/mobile/scripts"


def main():
    if len(sys.argv) != 3 or sys.argv[1] not in ("install", "deploy"):
        raise ValueError("Usage: android-apk.py install|deploy [SERIAL|all]")
    action, target = sys.argv[1:]
    result = subprocess.run(["adb", "devices", "-l"], check=True, text=True, capture_output=True)
    ready = []
    for line in result.stdout.splitlines()[1:]:
        parts = line.split()
        if len(parts) < 2:
            continue
        if parts[1] == "device":
            ready.append(parts[0])
        else:
            print(f"Skipping {parts[0]}: {parts[1]}", file=sys.stderr)
    if not ready:
        raise ValueError("No authorized ready ADB devices found.")
    if target == "all":
        selected = ready
    elif target:
        if target not in ready:
            raise ValueError(f"Device {target} is not connected and authorized.")
        selected = [target]
    elif len(ready) == 1:
        selected = ready
    else:
        if not sys.stdin.isatty():
            raise ValueError("Multiple devices: specify a serial or all in noninteractive use.")
        for index, serial in enumerate(ready, 1):
            print(f"{index}: {serial}")
        choice = input("Choose a device number (blank to cancel): ").strip()
        if not choice.isdigit() or not 1 <= int(choice) <= len(ready):
            raise ValueError("Device selection cancelled or invalid.")
        selected = [ready[int(choice) - 1]]
    if action == "deploy":
        subprocess.run(["bash", str(SCRIPTS / "android-release-build.sh")], check=True)
    if not APK.is_file():
        raise ValueError("Release APK is missing; run just apk to build it.")
    try:
        subprocess.run(["bash", str(SCRIPTS / "android-release-verify.sh")], check=True)
    except subprocess.CalledProcessError as exc:
        raise ValueError("Release APK verification failed; run just apk to rebuild it.") from exc
    failed = False
    for serial in selected:
        print(f"Installing on {serial}...", flush=True)
        result = subprocess.run(["adb", "-s", serial, "install", "-r", str(APK)], check=False)
        if result.returncode:
            print(f"Install failed on {serial}.", file=sys.stderr)
            failed = True
        else:
            print(f"Installed on {serial}.")
    return 1 if failed else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, OSError, subprocess.CalledProcessError, EOFError) as error:
        print(f"Android release: {error}", file=sys.stderr)
        sys.exit(1)
