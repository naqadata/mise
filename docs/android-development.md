# Android development workflow

The native client lives in `apps/mobile` as an Expo SDK 58 development build. The app uses the shared `@mise/core` workspace package. Android package ID: `com.naqadata.mise`.

## Local setup

Install the repository's pinned Node and pnpm versions with `mise install`. Before running Expo commands, copy `apps/mobile/.env.example` to `apps/mobile/.env` and set `EXPO_PUBLIC_MISE_API_ORIGIN` to your trusted cookbook API origin. The example leaves it empty so builds fail until configured; `.env` is local and ignored by Git. Install Android Studio and its Android SDK/platform tools locally; keep SDK paths and device-specific settings out of source control.

```sh
# First setup only; edit the existing file when changing origins.
cp apps/mobile/.env.example apps/mobile/.env
just bootstrap
pnpm --filter @mise/mobile exec expo install --check
pnpm --filter @mise/mobile exec expo prebuild --platform android --clean
pnpm --filter @mise/mobile exec expo run:android --device <adb-device-id>
```

Edit `apps/mobile/.env` before running this sequence if the example origin is not the deployment you use. `expo prebuild --clean` deletes and regenerates the existing Android project from Expo config, then `expo run:android` builds and installs the development client. The hidden commands `just mobile` (Metro) and `just mobile-android [DEVICE]` (build and install the development client) are development-only and may show a server picker; they are not the everyday installation workflow.

For everyday use, `just apk` builds the signed standalone release with its JavaScript bundle embedded. `just apk-install [SERIAL|all]` verifies and installs that existing release without rebuilding; `just apk-deploy [SERIAL|all]` builds once and installs the fresh release. These commands do not require Metro at runtime. Verification rejects debuggable APKs or missing embedded bundle/config before installation. Development and release builds use the same package ID, so Android can reject an in-place update if their signing identities differ. Never uninstall or clear data to bypass a conflict; decide how to preserve the existing data first. See [release signing and distribution](mise-71-android-release-and-acceptance.md) and the [local APK build cache and timing guide](mise-86-apk-build-performance.md).

The same build-time value sets the app request origin and Android release cleartext hostname allowlist. Missing, malformed, credential-bearing, or non-origin values fail Expo configuration. Public Expo variables are bundled into the app and must never contain credentials. Changing the deployment endpoint requires rebuilding the APK.

### Changing the cookbook origin

When changing the origin in an existing development checkout, stop Metro and edit `apps/mobile/.env`, then regenerate from a clean Android directory and reinstall:

```sh
pnpm --filter @mise/mobile exec expo prebuild --platform android --clean
cat apps/mobile/android/app/src/main/res/xml/network_security_config.xml
pnpm --filter @mise/mobile exec expo run:android --device <adb-device-id>
```

The clean prebuild removes the previous generated Android resources before the config plugin writes the new policy, so an old hostname cannot remain in the release allowlist. Confirm the file contains the new exact hostname (and not the previous one) before installing. The debug-only Metro policy is generated separately at `apps/mobile/android/app/src/debug/res/xml/network_security_config.xml`.

## Network boundary

`plugins/withNetworkSecurityConfig.js` generates Android network security configuration with cleartext denied by default and a cleartext exception for the exact configured hostname (no subdomains). Android's network security config scopes by hostname, not port. The app calls the configured read-only health endpoint. Off-LAN or unavailable service shows a recoverable connection message and the health request times out after eight seconds. HTTP on the trusted LAN has no transport confidentiality or server authentication; existing Host/Origin validation and LAN firewall/forwarding remain the server-side boundary. The separate authenticated recipe submission relay is not called by this app and no relay credentials belong in it.

Expo Metro serves its development bundle over HTTP on the developer's LAN. The Android debug source set overlays a development-only network config that permits this bundle transport. Release builds use the main config above, which denies cleartext except for the configured cookbook hostname when its origin uses HTTP. Do not ship a debug APK for personal release distribution.

The app build requires internet permission, supplied by the Android manifest. Native config changes require regenerating/rebuilding the development client. No Android release signing key, production credential, or generated native build output belongs in Git.

## Checks

```sh
pnpm --filter @mise/mobile exec tsc --noEmit
pnpm --filter @mise/web typecheck
pnpm --filter @mise/web build
```

The Compose smoke build also packages the new workspace dependency through `deploy/Dockerfile`.
