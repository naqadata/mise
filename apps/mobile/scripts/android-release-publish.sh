#!/usr/bin/env bash
set -euo pipefail

MOBILE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPOSITORY_ROOT="$(cd "$MOBILE_DIR/../.." && pwd)"
APP_CONFIG="$MOBILE_DIR/app.json"
RELEASE_REPOSITORY="${MISE_ANDROID_RELEASE_REPOSITORY:-}"
if [[ ! "$RELEASE_REPOSITORY" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  echo "Set MISE_ANDROID_RELEASE_REPOSITORY to the private owner/repository used for distribution." >&2
  exit 1
fi
CERTIFICATE_FILE="${MISE_ANDROID_CERTIFICATE_FILE:-$MOBILE_DIR/.local/release-certificate.sha256}"
if [[ ! -f "$CERTIFICATE_FILE" ]]; then
  echo "Set MISE_ANDROID_CERTIFICATE_FILE or create apps/mobile/.local/release-certificate.sha256 with the trusted signing fingerprint." >&2
  exit 1
fi
EXPECTED_SHA256="$(tr -d '[:space:]' < "$CERTIFICATE_FILE" | tr '[:upper:]' '[:lower:]')"
if [[ ! "$EXPECTED_SHA256" =~ ^[0-9a-f]{64}$ ]]; then
  echo "The trusted signing fingerprint must contain exactly 64 hexadecimal characters." >&2
  exit 1
fi

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 android-v<version>" >&2
  exit 2
fi

TAG="$1"
if [[ ! "$TAG" =~ ^android-v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Release tag must use android-v<major>.<minor>.<patch>." >&2
  exit 2
fi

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
if [[ "$TAG" != "android-v$EXPECTED_VERSION" ]]; then
  echo "Release tag must match apps/mobile/app.json version $EXPECTED_VERSION." >&2
  exit 1
fi
if [[ "$(git -C "$REPOSITORY_ROOT" branch --show-current)" != "main" ]]; then
  echo "Private distribution is limited to a reviewed build from main." >&2
  exit 1
fi
if [[ -n "$(git -C "$REPOSITORY_ROOT" status --porcelain)" ]]; then
  echo "Private distribution requires a clean main worktree." >&2
  exit 1
fi

git -C "$REPOSITORY_ROOT" fetch origin main
VALIDATED_COMMIT="$(git -C "$REPOSITORY_ROOT" rev-parse HEAD)"
if [[ "$VALIDATED_COMMIT" != "$(git -C "$REPOSITORY_ROOT" rev-parse origin/main)" ]]; then
  echo "Check out the current origin/main commit before preparing the private release." >&2
  exit 1
fi

ORIGIN_REPOSITORY="$(unset GH_REPO; cd "$REPOSITORY_ROOT" && gh repo view --json nameWithOwner --jq .nameWithOwner)"
if [[ "$(printf '%s' "$ORIGIN_REPOSITORY" | tr '[:upper:]' '[:lower:]')" != "$(printf '%s' "$RELEASE_REPOSITORY" | tr '[:upper:]' '[:lower:]')" ]]; then
  echo "The release repository must match this checkout's origin." >&2
  exit 1
fi
IS_PRIVATE="$(gh repo view "$RELEASE_REPOSITORY" --json isPrivate --jq .isPrivate)"
if [[ "$IS_PRIVATE" != "true" ]]; then
  echo "Refusing to distribute an APK from a non-private repository." >&2
  exit 1
fi

"$MOBILE_DIR/scripts/android-release-build.sh"
APK="$MOBILE_DIR/android/app/build/outputs/apk/release/app-release.apk"
if [[ ! -f "$APK" ]]; then
  echo "The local release build did not produce the expected fresh APK: $APK" >&2
  exit 1
fi

if [[ "$(git -C "$REPOSITORY_ROOT" branch --show-current)" != "main" || "$(git -C "$REPOSITORY_ROOT" rev-parse HEAD)" != "$VALIDATED_COMMIT" || "$(git -C "$REPOSITORY_ROOT" rev-parse origin/main)" != "$VALIDATED_COMMIT" || -n "$(git -C "$REPOSITORY_ROOT" status --porcelain)" ]]; then
  echo "The checkout changed during the release build; refusing to create a draft." >&2
  exit 1
fi

BUILD_TOOLS="$(find "${ANDROID_HOME:?ANDROID_HOME must point to the local Android SDK}/build-tools" -mindepth 2 -maxdepth 2 -type f -name apksigner -print | sort | tail -1)"
if [[ ! -x "$BUILD_TOOLS" ]]; then
  echo "Could not find apksigner under $ANDROID_HOME/build-tools." >&2
  exit 1
fi
AAPT="$(dirname "$BUILD_TOOLS")/aapt"
PACKAGE_METADATA="$("$AAPT" dump badging "$APK" | awk '/^package: /{print; exit}')"
if [[ "$PACKAGE_METADATA" != *"name='$EXPECTED_PACKAGE'"* || "$PACKAGE_METADATA" != *"versionCode='$EXPECTED_VERSION_CODE'"* || "$PACKAGE_METADATA" != *"versionName='$EXPECTED_VERSION'"* ]]; then
  echo "APK package/version does not match apps/mobile/app.json ($EXPECTED_PACKAGE $EXPECTED_VERSION, code $EXPECTED_VERSION_CODE)." >&2
  exit 1
fi
CERTIFICATE_SHA256="$("$BUILD_TOOLS" verify --print-certs "$APK" | awk '/certificate SHA-256 digest:/{print tolower($NF); exit}')"
if [[ "$CERTIFICATE_SHA256" != "$EXPECTED_SHA256" ]]; then
  echo "APK certificate does not match the reviewed Mise signing identity." >&2
  exit 1
fi
"$BUILD_TOOLS" verify "$APK"

gh release create "$TAG" "$APK" \
  --repo "$RELEASE_REPOSITORY" \
  --target "$VALIDATED_COMMIT" \
  --draft \
  --title "Mise Android $EXPECTED_VERSION" \
  --notes "Privately distributed Mise Android APK. Built and verified from reviewed origin/main commit $VALIDATED_COMMIT. Verify the APK certificate against your independently trusted signing fingerprint before installing."
