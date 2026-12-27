#!/usr/bin/env bash
set -euo pipefail

MOBILE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPOSITORY_ROOT="$(cd "$MOBILE_DIR/../.." && pwd)"
APP_CONFIG="$MOBILE_DIR/app.json"
KEYCHAIN_SERVICE="com.naqadata.mise.android-release"
KEYCHAIN_ACCOUNT="$(id -un)"
KEYSTORE_PATH="$HOME/Library/Application Support/Mise/Android/mise-release.p12"
KEY_ALIAS="mise-release"
trap 'unset KEYSTORE_PASSWORD MISE_ANDROID_STORE_PASSWORD MISE_ANDROID_KEY_PASSWORD' EXIT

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

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "The private Android release workflow requires the macOS login Keychain and local Android SDK." >&2
  exit 1
fi
if [[ ! -f "$MOBILE_DIR/.env" ]]; then
  echo "Create apps/mobile/.env from .env.example and set EXPO_PUBLIC_MISE_API_ORIGIN before building." >&2
  exit 1
fi
if [[ ! -f "$KEYSTORE_PATH" ]]; then
  echo "Managed signing keystore is missing. Run android-signing-init.sh once with the existing Mise signing keystore." >&2
  exit 1
fi
if [[ -z "${ANDROID_HOME:-}" ]]; then
  echo "ANDROID_HOME must point to the locally installed Android SDK." >&2
  exit 1
fi

if ! KEYSTORE_PASSWORD="$(security find-generic-password -a "$KEYCHAIN_ACCOUNT" -s "$KEYCHAIN_SERVICE" -w 2>/dev/null)" || [[ -z "$KEYSTORE_PASSWORD" ]]; then
  echo "Mise Android signing password is not available in the macOS login Keychain." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
source "$MOBILE_DIR/.env"
set +a
if [[ -z "${EXPO_PUBLIC_MISE_API_ORIGIN:-}" ]]; then
  echo "EXPO_PUBLIC_MISE_API_ORIGIN must be set in apps/mobile/.env." >&2
  exit 1
fi

export MISE_ANDROID_KEYSTORE_PATH="$KEYSTORE_PATH"
export MISE_ANDROID_STORE_PASSWORD="$KEYSTORE_PASSWORD"
export MISE_ANDROID_KEY_ALIAS="$KEY_ALIAS"
export MISE_ANDROID_KEY_PASSWORD="$KEYSTORE_PASSWORD"

cd "$REPOSITORY_ROOT"
pnpm --filter @mise/mobile exec expo prebuild --platform android --clean --no-install
(
  cd "$MOBILE_DIR/android"
  ./gradlew --no-daemon :app:assembleRelease
)

APK="$MOBILE_DIR/android/app/build/outputs/apk/release/app-release.apk"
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

PACKAGE_METADATA="$("$AAPT" dump badging "$APK" | awk '/^package: /{print; exit}')"
if [[ "$PACKAGE_METADATA" != *"name='$EXPECTED_PACKAGE'"* || "$PACKAGE_METADATA" != *"versionCode='$EXPECTED_VERSION_CODE'"* || "$PACKAGE_METADATA" != *"versionName='$EXPECTED_VERSION'"* ]]; then
  echo "Release APK package identity/version does not match apps/mobile/app.json ($EXPECTED_PACKAGE $EXPECTED_VERSION, code $EXPECTED_VERSION_CODE)." >&2
  exit 1
fi

CERTIFICATE_SHA256="$("$BUILD_TOOLS" verify --print-certs "$APK" | awk '/certificate SHA-256 digest:/{print tolower($NF); exit}')"
EXPECTED_SHA256="$(tr -d '[:space:]' < "$MOBILE_DIR/release-certificate.sha256")"
if [[ "$CERTIFICATE_SHA256" != "$EXPECTED_SHA256" ]]; then
  echo "Release APK certificate does not match the existing installed Mise identity." >&2
  exit 1
fi
"$BUILD_TOOLS" verify "$APK"
echo "Signed release APK verified: $APK"
echo "$PACKAGE_METADATA"
echo "Certificate SHA-256 matches the existing Mise installation."

unset KEYSTORE_PASSWORD MISE_ANDROID_STORE_PASSWORD MISE_ANDROID_KEY_PASSWORD
