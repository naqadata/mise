# MISE-70 offline cookbook

## Design

The cookbook API remains authoritative. The Android app downloads the complete paginated recipe projection into a new generation under Expo FileSystem `Paths.document/mise-cookbook-cache/`. Supported external HTTPS photos are cached best-effort with bounded size and timeout limits; an absent, unsupported, oversized, or unavailable photo is omitted without blocking valid recipe data. Only after canonical recipes and metadata pass strict local validation does it switch the AsyncStorage active-generation pointer. A failed or interrupted recipe snapshot refresh leaves the previous generation selected. Inactive generations are pruned before a later refresh, while the active generation remains readable across the pointer switch.

Library search, category/tag filters, sorting, local favorites, recipe detail, and cook sessions use the snapshot when API requests fail due to network, timeout, or server errors. A server-confirmed 404 remains a 404. Favorites, cooking sessions, and timers stay in their existing device-local storage. A local favorite toggle remains device-local and is not queued for the server; canonical recipe and category data remain server-owned. The cache is a read-only server snapshot: recipe edits are not queued or synchronized, and ChatGPT sharing still requires a fresh API read.

The cache is stored in the app-private files directory and excluded from Android cloud backup and device transfer through generated API 31+ data extraction rules and the legacy full-backup rules. The rules exclude only `mise-cookbook-cache/`; they leave existing preference, favorite, session, and timer data under their existing policy. The app still uses only the configured trusted-LAN HTTP origin and the existing scoped Android network security policy.

## Validation record

| Check | Result |
| --- | --- |
| Refresh pagination and complete pointer switch | Automated: 101-record two-page fixture replaced the previous snapshot only after validation. |
| Interrupted, incomplete, or invalid refresh | Automated: old generation remains readable and serves offline requests. |
| Server-confirmed missing recipe | Automated: 404 does not fall back to stale cached content. |
| Cached HTTPS photo copy and reuse | Automated: supported image bytes are copied into the generation and reused for an unchanged recipe revision. |
| Unavailable optional photo | Automated: a refresh publishes the updated valid recipe and leaves its unavailable photo uncached; invalid canonical recipe data still cannot replace the active generation. |
| Clearing cache isolation | Automated: favorites, cooking-session data, and timers are unchanged. |
| Android backup policy | `expo prebuild --clean --platform android` generated scoped exclusions in `res/xml/mise_cookbook_backup_rules.xml` and `res/xml-v31/mise_cookbook_backup_rules.xml`; the manifest references both rules. |
| Poco X7 launch and online cache | Built and installed the SDK 58 development app. The device showed 4 cached recipes and a refresh timestamp. The Cookbook listed all 4; opening a cached recipe and starting a cooking session worked. The current cookbook contains no photos, so physical photo validation is deferred to MISE-71. |
| Airplane-mode cold launch, offline browsing/cooking/timer, and return online | Paul enabled Airplane mode, swiped Mise away, and reopened the bundled release. He reported the 4 cached recipes appeared, a cached detail and cook session worked, and one short timer fired while offline. Wi‑Fi and wireless ADB were restored; Settings then showed a new refresh timestamp, confirming online refresh. Audible/vibration behavior for this offline timer was not reported. |
| Snapshot coherence during concurrent server edits | Limited by the existing paginated API, which has no snapshot token. Count continuity, page completion, and duplicate-ID checks reject common partial refreshes; a server mutation that preserves counts while pages are being read cannot be ruled out. |

## Operational limits

Refresh runs when the app launches and returns to the foreground, and can be started from Settings. It needs the trusted LAN API reachable at refresh time; photos may be absent from the offline copy when their hosts are unavailable or the image is unsupported or exceeds a limit. A missing cached photo is presented as unavailable while offline. The cache is bounded to 20 MiB per photo and 256 MiB of photos, and downloads retain HTTPS-only validation and a 15-second timeout. Android may clear app data when the app is uninstalled; this cache is not a backup or cross-device sync feature.
