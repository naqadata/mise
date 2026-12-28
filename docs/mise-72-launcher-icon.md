# MISE-72 Android launcher icon

## Design and assets

`apps/mobile/assets/mise-icon.svg` is the editable square master. It depicts three ingredient bowls from above in a triangle. The Android adaptive foreground and monochrome layers are separate transparent SVGs because Android masks adaptive artwork at runtime and Android 13+ themed icons use one-color alpha artwork. The bowls are scaled to fit inside the central circular safe zone; the legacy composite remains larger for pre-adaptive launchers.

The generated PNGs are committed so builds do not need an image conversion tool. On macOS, regenerate them with:

```sh
apps/mobile/scripts/render-android-icons.sh
```

The script uses the system `sips` utility. It renders the composite legacy icon at 1024×1024 and adaptive foreground/monochrome layers at 432×432. Expo's Android config points to these PNGs and uses a solid `#23483E` adaptive background. Expo generates both standard and round launcher resources from the same config.

## Validation record

| Check | Result |
| --- | --- |
| Approved vector and raster dimensions | Source contains the approved three-bowl triangular motif and palette. Generated assets are 1024×1024 (legacy) and 432×432 (adaptive layers); all three render from the committed SVG sources. |
| Clean prebuild and APKs | Clean Expo Android prebuild succeeded. Debug and release APKs built successfully with the approved build-time LAN origin. The generated manifest retains `com.naqadata.mise`, version 1.0.0, `ic_launcher`, and `ic_launcher_round`. The Android release network policy allows cleartext only to the configured cookbook host and denies it in the base config. |
| Release signing and identity | No signing or app identity configuration changed. The release APK certificate SHA-256 matches the prior MISE-70 release APK: `fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c`. |
| Emulator launcher visual | The prior four-dish icon was checked on a Pixel emulator (Android 17 / API 37), screenshot `docs/evidence/mise-72-emulator-launcher-home.png`. MISE-87 regenerated the launcher resources, but the emulator home screen did not show the new artwork after update; current launcher appearance remains unverified. |
| Monochrome themed icon | Regenerated through `apps/mobile/scripts/render-android-icons.sh`. The 432×432 PNG has an alpha channel; samples inside the top-left bowl ring, leaf, and spice marks are fully transparent (alpha 0), while bowl strokes are opaque. It is linked in adaptive launcher resources. Runtime themed-icon appearance depends on OS and launcher settings. |
| Poco X7 / HyperOS release update | MISE-72 previously installed the release APK over the existing app with `adb install -r`; no user data was cleared. The Poco X7 was unavailable for MISE-87 validation. |

The adaptive icon has no baked-in square background or rounded mask. The OS supplies the mask and applies it to the foreground over the configured forest-green background. Legacy launcher imagery uses the composite SVG and may receive a launcher mask of its own.

## Quality checks

`just mobile-test` passed (24 suites, 58 tests). `just mobile-typecheck` and `git diff --check` passed. Expo SDK 58 app-config documentation was checked with `@expo/agent-cli docs:search`; user plugin setup could not complete because `codex plugin list --json` timed out, so the cached SDK 58 documentation was used directly.
