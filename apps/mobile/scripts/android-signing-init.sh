#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Android signing initialization uses the macOS login Keychain." >&2
  exit 1
fi

if [[ $# -ne 1 || ! -f "$1" ]]; then
  echo "Usage: $0 /absolute/path/to/the-existing-mise-debug.keystore" >&2
  exit 2
fi

SOURCE_KEYSTORE="$1"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
CERTIFICATE_FILE="${MISE_ANDROID_CERTIFICATE_FILE:-$SCRIPT_DIR/../.local/release-certificate.sha256}"
if [[ ! -f "$CERTIFICATE_FILE" ]]; then
  echo "Set MISE_ANDROID_CERTIFICATE_FILE or create apps/mobile/.local/release-certificate.sha256 with the trusted signing fingerprint." >&2
  exit 1
fi
EXPECTED="$(tr -d '[:space:]' < "$CERTIFICATE_FILE" | tr '[:upper:]' '[:lower:]')"
if [[ ! "$EXPECTED" =~ ^[0-9a-f]{64}$ ]]; then
  echo "The trusted signing fingerprint must contain exactly 64 hexadecimal characters." >&2
  exit 1
fi
SOURCE_ALIAS="androiddebugkey"
KEY_ALIAS="${MISE_ANDROID_KEY_ALIAS:-mise-release}"
KEYCHAIN_SERVICE="${MISE_ANDROID_KEYCHAIN_SERVICE:-com.naqadata.mise.android-release}"
KEYCHAIN_ACCOUNT="${MISE_ANDROID_KEYCHAIN_ACCOUNT:-$(id -un)}"
KEYSTORE_PATH="${MISE_ANDROID_KEYSTORE_PATH:-$HOME/Library/Application Support/Mise/Android/mise-release.p12}"

if [[ -e "$KEYSTORE_PATH" ]]; then
  echo "Managed Android keystore already exists at the owner-local path; refusing to overwrite it." >&2
  exit 1
fi

if security find-generic-password -a "$KEYCHAIN_ACCOUNT" -s "$KEYCHAIN_SERVICE" >/dev/null 2>&1; then
  echo "The signing password already exists in Keychain but the managed keystore does not; refusing to replace credentials." >&2
  exit 1
fi

umask 077
mkdir -p "$(dirname "$KEYSTORE_PATH")"
chmod 700 "$(dirname "$KEYSTORE_PATH")"

KEYSTORE_PASSWORD="$(openssl rand -hex 32)"
KEYCHAIN_ITEM_CREATED=0
cleanup() {
  unset KEYSTORE_PASSWORD
  if [[ "$KEYCHAIN_ITEM_CREATED" == 1 && ! -f "$KEYSTORE_PATH" ]]; then
    security delete-generic-password -a "$KEYCHAIN_ACCOUNT" -s "$KEYCHAIN_SERVICE" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

# Re-wrap the installed app's existing local signing identity so an update
# keeps the same certificate while the managed copy gets a private password.
security add-generic-password -U -a "$KEYCHAIN_ACCOUNT" -s "$KEYCHAIN_SERVICE" -w "$KEYSTORE_PASSWORD" >/dev/null
KEYCHAIN_ITEM_CREATED=1
keytool -importkeystore -noprompt \
  -srckeystore "$SOURCE_KEYSTORE" \
  -srcstoretype JKS \
  -srcstorepass android \
  -srcalias "$SOURCE_ALIAS" \
  -srckeypass android \
  -destkeystore "$KEYSTORE_PATH" \
  -deststoretype PKCS12 \
  -deststorepass "$KEYSTORE_PASSWORD" \
  -destkeypass "$KEYSTORE_PASSWORD" \
  -destalias "$KEY_ALIAS"
chmod 600 "$KEYSTORE_PATH"

ACTUAL="$(keytool -list -v -keystore "$KEYSTORE_PATH" -storepass "$KEYSTORE_PASSWORD" -alias "$KEY_ALIAS" | awk '/SHA256:/{gsub(":", "", $2); print tolower($2); exit}')"
if [[ "$ACTUAL" != "$EXPECTED" ]]; then
  rm -f "$KEYSTORE_PATH"
  echo "Imported signing certificate does not match the existing Mise installation; removed the incomplete managed keystore." >&2
  exit 1
fi

echo "Managed signing keystore created with the existing Mise signing identity. Password stored in macOS login Keychain; key material is outside the repository."
