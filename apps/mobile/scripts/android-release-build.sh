#!/usr/bin/env bash
set -euo pipefail

MOBILE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APK="$MOBILE_DIR/android/app/build/outputs/apk/release/app-release.apk"
# A failed build must never leave a previously built or partially verified APK
# available to a later install. Gradle recreates this output as needed.
rm -f "$APK"
REPOSITORY_ROOT="$(cd "$MOBILE_DIR/../.." && pwd)"
KEYCHAIN_SERVICE="${MISE_ANDROID_KEYCHAIN_SERVICE:-com.naqadata.mise.android-release}"
KEYCHAIN_ACCOUNT="${MISE_ANDROID_KEYCHAIN_ACCOUNT:-$(id -un)}"
KEYSTORE_PATH="${MISE_ANDROID_KEYSTORE_PATH:-$HOME/Library/Application Support/Mise/Android/mise-release.p12}"
KEY_ALIAS="${MISE_ANDROID_KEY_ALIAS:-mise-release}"
trap 'status=$?; unset KEYSTORE_PASSWORD MISE_ANDROID_STORE_PASSWORD MISE_ANDROID_KEY_PASSWORD; if (( status != 0 )); then rm -f "$APK"; fi' EXIT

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

ANDROID_ABIS="${MISE_ANDROID_ABIS:-arm64-v8a}"
if [[ ! "$ANDROID_ABIS" =~ ^[a-z0-9_-]+(,[a-z0-9_-]+)*$ ]]; then
  echo "MISE_ANDROID_ABIS must be a comma-separated list of Android ABIs without spaces." >&2
  exit 1
fi
IFS=',' read -r -a ANDROID_ABI_LIST <<< "$ANDROID_ABIS"
for abi in "${ANDROID_ABI_LIST[@]}"; do
  case "$abi" in
    armeabi-v7a|arm64-v8a|x86|x86_64) ;;
    *) echo "Unsupported MISE_ANDROID_ABIS entry: $abi" >&2; exit 1 ;;
  esac
done

cd "$REPOSITORY_ROOT"
python3 "$MOBILE_DIR/scripts/android-prebuild.py"
(
  cd "$MOBILE_DIR/android"
  ./gradlew --build-cache "-PreactNativeArchitectures=$ANDROID_ABIS" :app:assembleRelease
)

"$MOBILE_DIR/scripts/android-release-verify.sh"

unset KEYSTORE_PASSWORD MISE_ANDROID_STORE_PASSWORD MISE_ANDROID_KEY_PASSWORD
