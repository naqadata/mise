# MISE-71 Android release and device acceptance

## Local signed APK workflow

MISE uses a local macOS Android build. It does not need EAS, a store, an OTA service, or an Android build on every pull request. The MISE GitHub repository is private; the distribution helper prepares a private **draft** release only from the exact current `main` commit. Paul reviews and publishes that draft.

The signed release workflow is:

1. Complete `just bootstrap`, Android Studio/SDK setup, and configure `apps/mobile/.env` as described in `docs/android-development.md`.
2. Once on the existing-device machine, migrate the currently installed signing identity into the owner-local PKCS#12 keystore. The migration script asks for the old keystore path, imports the existing `androiddebugkey` entry, creates a random new keystore password, stores it in macOS login Keychain, and verifies the pinned certificate before accepting the file:

   ```sh
   apps/mobile/scripts/android-signing-init.sh /path/to/the/existing/mise/android/app/debug.keystore
   ```

3. Build and verify a release APK. The script runs clean Expo Android prebuild when generation inputs change or its fingerprint is missing. Unchanged inputs preserve native outputs for incremental builds. It loads the signing password directly from Keychain, builds the configured local ABI set, signs the APK, and checks its certificate:

   ```sh
   just apk
   ```

4. After the PR is merged, check out the exact current, clean `origin/main` commit. Set `MISE_ANDROID_RELEASE_REPOSITORY` in the operator shell to its private `owner/repository` before preparing the draft. The helper requires the selected repository to match the checkout origin, builds a fresh signed APK, verifies its package, configured version name and code, and signing certificate, then creates the draft tag explicitly at the same validated commit:

   ```sh
   apps/mobile/scripts/android-release-publish.sh android-v1.0.1
   ```

5. Paul reviews the private draft, then publishes it for repository collaborators. Install or update the locally built artifact with `just apk-install` (or `just apk-install SERIAL` / `just apk-install all`). `just apk-deploy` selects devices first, builds once and installs the fresh verified artifact. For multiple devices, choose interactively or specify a serial or `all`; offline and unauthorized devices are skipped and reported. Do not uninstall the app; that would delete app-private sessions, favorites, timers and offline cache. The build script and draft helper both read the expected Android version name, version code and package from `apps/mobile/app.json`.

The release signing plugin fails `assembleRelease` when signing variables are absent and only reads passwords from the process environment. They are not written to app config, `gradle.properties`, logs, source control or the APK. Local signing material is kept under `~/Library/Application Support/Mise/Android/` with a restrictive file mode. The password is stored in the macOS login Keychain under `com.naqadata.mise.android-release`.

For another local installation, the shell variables `MISE_ANDROID_KEYSTORE_PATH`, `MISE_ANDROID_KEY_ALIAS`, `MISE_ANDROID_KEYCHAIN_SERVICE`, and `MISE_ANDROID_KEYCHAIN_ACCOUNT` override those defaults for both signing initialization and release builds. Keep these settings in ignored operator configuration. The initialization helper imports an existing Android debug keystore; it does not generate a new identity for an existing installation.

### Signing identity, recovery and rotation

An existing installation can be updated only with the same signing identity. Before importing or building, place its independently verified SHA-256 certificate fingerprint (64 hexadecimal characters) in the ignored `apps/mobile/.local/release-certificate.sha256`, or set `MISE_ANDROID_CERTIFICATE_FILE` to a private file containing it. The scripts check this fingerprint after key import, after each APK build and before a draft upload. Rewrapping the existing debug key (`androiddebugkey`) in PKCS#12 preserves its signer; Android still identifies it as a debug certificate. This is a private sideloading identity, not a Play Store signing key.

Before publishing a release, Paul should keep an encrypted owner-controlled backup of both `mise-release.p12` and its Keychain password. A recovery copy belongs in the owner's encrypted backup/password-manager store, never this repository, GitHub release assets, CI secrets or a support ticket. To restore, put the keystore back at the documented path, restore the Keychain item for the current macOS user, and verify its certificate fingerprint before building. No backup restoration has been tested as part of this issue.

Do not generate a new signing key for a routine update. Losing this identity prevents an in-place Android update. Rotation requires an owner-approved Android signing-certificate lineage or a deliberate export/reinstall migration; an ordinary replacement keystore will not update the installed app. Do not add the private keystore or password to CI; the existing private repository does not require a new signing service.

### Trusted-LAN and version boundary

The first incremented integrated release is app version `1.0.1`, Android `versionCode` 2, package `com.naqadata.mise`. Its `.env` must contain the approved trusted-LAN cookbook origin. `expo prebuild --clean` regenerates the release cleartext hostname policy from that origin and removes previous generated allowlist values. Base release policy denies cleartext to other hosts; debug Metro access remains isolated to the debug source set. Off-LAN HTTP has no confidentiality or server authentication; the existing LAN boundary remains required.

## Integrated physical-device matrix

Device checked: Poco X7 (`24095PCADG`), Android 16 / API 36, HyperOS build `OS3.0.303.0.WOOTWXM`, package `com.naqadata.mise` version `1.0.1` (`versionCode` 2). Earlier issue evidence may be referenced for context but does not substitute for MISE-71 release checks. Keep unsupported Android/HyperOS behavior as a limitation rather than a guarantee.

| Area | Method and result | Evidence / limitation |
| --- | --- | --- |
| App identity and signed update | **Passed.** Built a signed `com.naqadata.mise` version `1.0.1` (`versionCode` 2) APK, verified the APK signature against the pre-existing installed signer, and installed with `adb install -r` over version `1.0.0`. | On the Poco X7 (`24095PCADG`, HyperOS), Android reported version `1.0.1` after update. The offline snapshot remained ready, three saved sessions remained present (one with a checked ingredient), and the existing finished timer remained present. No uninstall or app-data clear was performed. The same release workflow was rerun from final source after the signing guard change; its output verifies package/version and certificate. |
| Trusted-LAN library and graceful off-LAN failure | **Partial.** The installed release opened on the trusted LAN and showed the previously refreshed offline snapshot as ready. | The release screen showed a recent refresh timestamp. A fresh post-update API health response and release off-LAN failure were not independently observed in this pass; MISE-64 recorded the development build's successful LAN request and immediate, understandable off-LAN failure. |
| Library/search/favorites and recipe detail | **Partial.** Opened Library and observed the All recipes, Favorites, and Recently added tabs, search field, and filters. Favorites correctly showed an empty state on this device. | Search-result selection, populated favorites, and long/multi-method recipe detail have not yet been verified on this release build. |
| Theme, navigation/back, safe areas, readability and accessibility | **Partial.** Inspected the release Library and Timers screens in portrait. The app content remained inside Android's system bars and the large text/buttons were legible at the device's current display settings. | Settings/theme persistence, Android back behavior, accessibility traversal, and a systematic inset/readability pass remain unverified. |
| Cook mode and cooking sessions | **Partial.** After the in-place release update, the Sessions screen showed three saved sessions. Resuming one restored its existing position (step 4 of 9) and 1 of 8 checked ingredients without changing progress. Cook mode remained readable and usable in portrait and landscape, including its timer and step controls. | The available current API results contained no recipe with more than one method, so physical alternative-method switching/progress could not be exercised without adding test content. MISE-67 comment 10198 had explicitly deferred both checks; landscape is now covered, alternative methods remain open. Switching between distinct sessions on the release build remains unverified. |
| Timers and wake controls | **Partial.** On the final release build, a 40-second named timer fired once on the locked screen; Paul confirmed sound and vibration. A second 45-second timer also fired once; Paul said the alerts were good. Android Settings showed “Allow setting alarms and reminders” on, and `POST_NOTIFICATIONS` is granted. In cook mode, enabling “Keep screen awake” changed the control to “Screen awake” and Android reported a screen-bright wake lock attributed to Mise; the control was turned back off afterward. | For the first timer, Android posted the notification at `11:51:50.572 PST`; its scheduled trigger was `11:51:50.558 PST` (about 14 ms later). The app always displays its permission-management button; tapping it returned to Mise because exact-alarm access was already on. ADB app-op output was inconsistent with the actual Android Settings switch, so Settings is the permission evidence. The planned three-concurrent-timer batch was stopped after the second single-timer result, at Paul's request; concurrent delivery, background process death, and reboot recovery remain unverified on this release. MISE-68 prototype tests are useful context, not release-build evidence. Android can defer or suppress alarms under force-stop, denied/revoked permissions, OEM battery policy, and other unsupported conditions; the app cannot promise delivery in those states. |
| Offline cookbook and recovery/refresh | **Partial.** The release showed “Offline copy ready” after installation/update without losing the cached snapshot. | Release behavior through an Airplane-mode cold start, followed by reconnection and refresh, remains unverified. MISE-70's physical-device test established that its bundled release cache, cooking flow, and a timer worked offline; it does not replace the MISE-71 integrated update check. |
| OS sharing and confirmed updates | **Blocked.** No ChatGPT confirmed-update round trip is claimed. | Current Jira links MISE-71 to MISE-73, which is To Do. Resolve that dependency or record Paul's explicit deferral before closing MISE-71. The native OS share sheet implementation was delivered in MISE-69, but recipient-side confirmation/update evidence is separate. |
| Native/web parity | **Partial.** The portrait release screens were visually inspected against the current native design. | No paired web screenshot comparison or complete parity-matrix pass has been recorded yet. Use `docs/shared-logic-parity.md` and the cross-platform UI parity matrix; capture no personal recipe contents in repository evidence. |

## Automated validation

- `just mobile-test`: 24 suites, 58 tests passed.
- `just mobile-typecheck`: passed.
- `bash -n` on the signing initializer, local build script, and private draft-release helper: passed.
- Both release scripts read and validate the Android package, version name and version code from `apps/mobile/app.json`; current configured values are `com.naqadata.mise`, `1.0.1`, and `2`.
- The draft-release helper no longer accepts an APK path. It builds after validating the clean current `origin/main` checkout, verifies the fresh APK metadata and signature, rechecks the checkout, and passes the captured commit SHA as the release `--target`.
- Running the helper from the unmerged MISE-71 branch refused before building or creating a draft, as required.
- `git diff --check`: passed.
- Clean Expo Android prebuild regenerated a release network policy that denies cleartext by default and permits it only for the configured `management-host` LAN hostname.
- Gradle without local signing environment variables failed the release dry run with the intended signing-credentials error. The debug dry run passed. An ordinary Android `build` task remains a debug/test task and is not a release distribution artifact.
- The local release script verifies the APK package, version, certificate fingerprint, and APK signature. Android release compilation and install/update passed on the Poco.

## Accepted deferrals and remaining risks

Paul reviewed the device evidence, said he was satisfied with this level of testing, and asked to wrap up MISE-71. The unrun checks below are deferred and are not represented as passed:

- The planned three-concurrent-timer release batch stopped after two separate single-timer checks. Release offline cold-start/reconnect, process-death/reboot recovery, and broader accessibility/back/system-inset checks were not completed.
- No current recipe has multiple methods, so there was no suitable recipe to test method switching/progress without adding synthetic content.
- The paired native/web screenshot comparison and broader populated library/detail/favorites checks were not completed.
- No ChatGPT confirmed-update round trip is claimed. MISE-73, linked in Jira, is still To Do and remains a separate dependency for that workflow.
- The signing key has not undergone an encrypted backup-and-restore drill. The owner should back up the PKCS#12 file and Keychain password before broader distribution.
