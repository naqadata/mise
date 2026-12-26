# Android architecture decision (MISE-62)

Status: recommended; Paul's final architecture approval pending. This is a feasibility decision, not production acceptance.

## Platform and delivery

Build an Android-first React Native app in the existing monorepo using Expo development builds. The prototype used Expo SDK 58.0.0, React Native 0.88, Node 22.24.0 and expo-notifications 58.1.12. Expo's SDK 58 matrix specifies React 19.3 and Node 22.13 or later; pin compatible versions and lockfile in the implementation, checking the current SDK matrix when bootstrapping. The physical target was Poco X7, HyperOS, Android 16/API 36. Set and document supported Android versions and toolchain in the app rather than inferring broad support from one device.

Use Expo config/plugins and reproducible native configuration for permissions, notification channel and Android network security. Use a development client for native iteration and a locally bundled build when Metro is unavailable. Native configuration changes require a rebuild. Distribute a signed release APK privately to Paul using a documented install/upgrade workflow and owner-controlled signing keys; no store or new cloud service is required. MISE-71 owns release signing, recovery and integrated acceptance.

## Timers

Persist stable timer IDs, state and absolute wall-clock deadlines locally; reconcile schedules on edits, foreground and restart. Use Expo notifications with date triggers and `delivery: 'alarmClock'` for time-critical cooking timers, with Android exact-alarm and notification permissions. This uses Android AlarmManager, independent of a running JavaScript loop or network. Show permission and degraded-delivery state; the Expo fallback without exact access is inexact. Respect DND, silent mode and channel settings. The alarm-clock option can show an alarm icon and has platform behavior that should be evaluated in the actual product. Custom native code is a contingency only if production validation exposes a concrete gap.

Android force-stop can prevent delivery until manual reopen; reboot, permission changes, OEM restrictions, clock changes and recovery need explicit handling and device verification. Do not promise guaranteed delivery. MISE-68 owns timer persistence, force-stop, restart/reboot recovery, offline delivery, permissions and lifecycle validation, including missed and duplicate handling.

## Connectivity and data boundaries

The cookbook remains on the approved trusted LAN at `http://cortana:8080`. Android network security should deny cleartext by default and allow the exact configured cookbook host, using reproducible app configuration. HTTP provides neither confidentiality nor server authentication; the trusted LAN is an accepted boundary. Preserve existing Host/Origin checks and LAN firewall/forwarding. The authenticated external recipe-submission relay is a separate boundary; do not embed its credentials in the app. MISE-64 verifies release-appropriate configuration, off-LAN/VPN/WAN behavior and unavailable-service UX.

Share platform-independent recipe contracts, calculations and cooking/timer state rules where useful; keep storage, network configuration, notifications and wake controls behind small platform-specific services. Cooking sessions and running timers are device-local. The backend remains cookbook authority. A later read-only whole-cookbook cache may retain a local snapshot with explicit refresh and stale/offline state; it does not introduce offline mutation queues or synchronization.

## Feasibility evidence and deferred acceptance

Jira MISE-62 comments 10171–10186 contain the device matrix and diagnostics. A bundled release prototype successfully called the LAN health endpoint on the Poco (10172). Three distinct named notifications with a common deadline were observed in foreground, background and locked conditions. With exact access granted, observed notification post latency was 108–348 ms in normal runs, 123–158 ms in adb-forced deep idle, 327–383 ms in Battery Saver runs and 457–495 ms after background process termination. These are individual observations, not reliability guarantees. Sound and vibration were confirmed for locked, background, Battery Saver, swipe-away and process-kill runs. Swipe-away left the process alive; `am kill` removed it while the three OS alarms remained and the app process restarted for delivery. The forced deep idle run simulated unplugging with adb and is not natural idle evidence.

Paul reviewed the evidence and approved deferring remaining prototype tests; force-stop, restart/reboot, offline alarms, notification and exact-alarm denial/revocation, and off-LAN failure behavior are not recorded as passes. MISE-64, MISE-68 and MISE-71 own the corresponding production checks. A denied exact permission batch appeared but its latency could not be correlated reliably. The initial Metro development-client launch failed; the later bundled release build worked on the phone, so actual development-client runtime remains for MISE-64.

The disposable prototype is under `/tmp/mise-62-prototype`, outside the repository. The latest reinstall added longer test delays but those tests were stopped by owner direction. It may be removed after review; its findings are preserved in Jira, and it is not production code. Temporary forced-idle and simulated battery state were reset during testing. Battery Saver and wireless debugging were enabled during the later physical tests; restore them through the phone UI when convenient. No production deployment was changed.

References: [Expo SDK compatibility](https://docs.expo.dev/versions/v58.0.0/), [Expo notifications](https://docs.expo.dev/versions/latest/sdk/notifications/), [Expo notification platform limitations](https://docs.expo.dev/push-notifications/what-you-need-to-know/).
