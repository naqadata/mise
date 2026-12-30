#!/usr/bin/env bash
set -euo pipefail
MOBILE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_CONFIG="$MOBILE_DIR/app.json"
if ! IFS=$'\t' read -r EXPECTED_VERSION EXPECTED_VERSION_CODE EXPECTED_PACKAGE < <(
  node -e '
    const config = require(process.argv[1]).expo;
    const version = config?.version;
    const android = config?.android;
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version) ||
        !Number.isSafeInteger(android?.versionCode) || android.versionCode < 1 ||
        typeof android?.package !== "string" || android.package.length === 0) {
      console.error("app.json must define a numeric Expo version, positive Android versionCode, and Android package.");
      process.exit(1);
    }
    process.stdout.write(`${version}\t${android.versionCode}\t${android.package}\n`);
  ' "$APP_CONFIG"
) || [[ -z "${EXPECTED_VERSION:-}" || -z "${EXPECTED_VERSION_CODE:-}" || -z "${EXPECTED_PACKAGE:-}" ]]; then
  echo "Could not read a valid Android release identity from apps/mobile/app.json." >&2
  exit 1
fi

if [[ -z "${ANDROID_HOME:-}" ]]; then echo "ANDROID_HOME must point to the Android SDK." >&2; exit 1; fi
APK="$MOBILE_DIR/android/app/build/outputs/apk/release/app-release.apk"
if [[ ! -f "$APK" ]]; then
  echo "Release APK is missing; run just apk to build it." >&2
  exit 1
fi
BUILD_TOOLS="$(find "$ANDROID_HOME/build-tools" -mindepth 2 -maxdepth 2 -type f -name apksigner -print | sort | tail -1)"
if [[ ! -x "$BUILD_TOOLS" ]]; then
  echo "Could not find apksigner under $ANDROID_HOME/build-tools." >&2
  exit 1
fi
BUILD_TOOLS_DIR="$(dirname "$BUILD_TOOLS")"
AAPT="$BUILD_TOOLS_DIR/aapt"
if [[ ! -x "$AAPT" ]]; then
  echo "Could not find aapt beside apksigner under $ANDROID_HOME/build-tools." >&2
  exit 1
fi

BADGING="$("$AAPT" dump badging "$APK")"
PACKAGE_METADATA="$(printf '%s\n' "$BADGING" | awk '/^package: /{print; exit}')"
if [[ "$PACKAGE_METADATA" != *"name='$EXPECTED_PACKAGE'"* || "$PACKAGE_METADATA" != *"versionCode='$EXPECTED_VERSION_CODE'"* || "$PACKAGE_METADATA" != *"versionName='$EXPECTED_VERSION'"* ]]; then
  echo "Release APK package identity/version does not match apps/mobile/app.json ($EXPECTED_PACKAGE $EXPECTED_VERSION, code $EXPECTED_VERSION_CODE)." >&2
  exit 1
fi
if grep -q '^application-debuggable' <<< "$BADGING"; then
  echo "Release APK is debuggable; refusing to install a development build." >&2
  exit 1
fi
python3 "$MOBILE_DIR/scripts/android-release-verify-assets.py" "$APK"

CERTIFICATE_FILE="${MISE_ANDROID_CERTIFICATE_FILE:-$MOBILE_DIR/.local/release-certificate.sha256}"
if [[ ! -f "$CERTIFICATE_FILE" ]]; then
  echo "Set MISE_ANDROID_CERTIFICATE_FILE or create apps/mobile/.local/release-certificate.sha256 with the trusted signing fingerprint." >&2
  exit 1
fi
CERTIFICATE_SHA256="$("$BUILD_TOOLS" verify --print-certs "$APK" | awk '/certificate SHA-256 digest:/{print tolower($NF); exit}')"
EXPECTED_SHA256="$(tr -d '[:space:]' < "$CERTIFICATE_FILE" | tr '[:upper:]' '[:lower:]')"
if [[ ! "$EXPECTED_SHA256" =~ ^[0-9a-f]{64}$ ]]; then
  echo "The trusted signing fingerprint must contain exactly 64 hexadecimal characters." >&2
  exit 1
fi
if [[ "$CERTIFICATE_SHA256" != "$EXPECTED_SHA256" ]]; then
  echo "Release APK certificate does not match the existing installed Mise identity." >&2
  exit 1
fi
"$BUILD_TOOLS" verify "$APK"
echo "Signed release APK verified: $APK"
echo "$PACKAGE_METADATA"
echo "Certificate SHA-256 matches the existing Mise installation."
echo "APK is non-debuggable and contains the embedded Expo bundle and app config."

