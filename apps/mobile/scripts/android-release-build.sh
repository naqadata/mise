#!/usr/bin/env bash
set -euo pipefail

MOBILE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPOSITORY_ROOT="$(cd "$MOBILE_DIR/../.." && pwd)"
KEYCHAIN_SERVICE="com.naqadata.mise.android-release"
KEYCHAIN_ACCOUNT="$(id -un)"
KEYSTORE_PATH="$HOME/Library/Application Support/Mise/Android/mise-release.p12"
KEY_ALIAS="mise-release"
trap 'unset KEYSTORE_PASSWORD MISE_ANDROID_STORE_PASSWORD MISE_ANDROID_KEY_PASSWORD' EXIT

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

"$MOBILE_DIR/scripts/android-release-verify.sh"

unset KEYSTORE_PASSWORD MISE_ANDROID_STORE_PASSWORD MISE_ANDROID_KEY_PASSWORD
