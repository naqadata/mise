# Shared logic and parity baseline (MISE-63)

Web baseline: `origin/main` at 8957656. MISE-65 implements the Android navigation and settings foundation; the Poco X7 has now been used for a targeted Android visual and connectivity review. This matrix distinguishes implemented behavior from later recipe and cooking flows.

## Package boundary

`@mise/core` contains pure quantity display/scaling and recipe method projection. These existing modules now have one implementation consumed by web and available to the future native app. They depend on TypeScript and platform-neutral JavaScript only. Keep canonical recipe validation in the existing JSON contracts; this package does not replace schema validation.

Leave web storage and platform behavior in `apps/web`: cook-session localStorage reconciliation, timer persistence/alarm state, browser wake lock, API transport, DOM UI, navigation and sharing. Native adapters own device storage, HTTP transport, notifications/exact-alarm permissions, wake controls, navigation/back and OS sharing. Before importing the core package in Android, confirm the selected Expo/Hermes toolchain supports its `BigInt` usage.

Do not extract a speculative API/cache layer yet. When native recipe access is implemented, define a small read interface that returns authoritative records/revisions and explicit loading, failure and stale/offline state. A later cache can implement that interface as a read-only snapshot. Cooking sessions and timers remain device-local; no offline mutation queue or sync is implied.

Warm Sage currently lives in `apps/web/src/theme.css`: Lora/Inter typography, page/surface, sage/action, ink, stone, clay, divider, and system/light/dark modes. Keep visual intent and names consistent. Move tokens into a shared package only when a native consumer makes the duplication concrete.

## Web to Android parity matrix

| Flow | Web baseline to preserve | Android evidence |
|---|---|---|
| Library, categories, recent | List/grid, paging, navigation return state, loading, empty and failure | Poco X7 / HyperOS / Android 16: configured trusted-LAN health check rendered “Cookbook service available” and connected to `mise-api`; honest empty state shown. Recipe library work is MISE-66. Emulator off-LAN failure/retry also rendered as expected. |
| Search | Text, category/tag/time filters, sorting and clear loading/empty/error states | Unverified |
| Favorites | Local toggle, favorites filter and honest storage failure | Unverified |
| Recipe detail | Ingredients/instructions, scaling and units, method choice, shared steps, links | Unverified |
| Theme and measurements | System/light/dark and saved display and unit choices | Poco: Settings screen captured and visually inspected in system dark mode, then Light selected and captured. Warm Sage dark/light page, surface, action colors, selected state, radio labels, and scroll layout were readable without clipping at 1220×2712, 520 dpi; Preferred, metric mass and US volume remained visible. After force-stop and relaunch, the Library rendered in Light mode, confirming the theme was persisted. Emulator previously verified dark theme and saved measurement choices across process restart. |
| Cook mode | Step navigation/checks, timer suggestions and wake behavior | Unverified |
| Sessions | Per-recipe revision-aware restore and method-specific progress | Poco screenshot: “Cooking sessions” title, “No sessions yet” empty state, explanation and tab bar render without clipping at 1220×2712, 520 dpi. Native tab and honest empty state implemented; session behavior is MISE-67. |
| Timers | Independent named timers, global controls, absolute deadlines, recipe/step association | Unverified; native OS scheduling is specified by MISE-62 |
| Editing | Existing web editor | Intentionally deferred on Android |

Android may use native navigation, touch gestures, permission dialogs and notification UI while keeping terminology, task outcomes and state behavior consistent. iOS remains out of scope.

For each implemented flow compare current web and Android revisions using the same synthetic recipe fixture, theme, logical viewport and state. Inspect comparable screenshots for spacing, typography, color, clipping and media proportions. Separately exercise gestures, transitions, empty/loading/error, accessibility and persistence; screenshots alone do not prove those. Record each result as pass, fail, intentional difference or unverified with evidence. MISE-71 owns integrated device parity acceptance.

## MISE-65 native foundation

Expo Router supplies Android native tabs for Library, Sessions and Settings, a stack for future recipe/session destinations, safe-area-aware scroll pages, and Android system back support. Recipe and session placeholder back controls now use stack history when present and otherwise return to the Library or Sessions tab respectively. Warm Sage light/dark palettes follow the current web color roles; system/light/dark and measurement display preferences use the existing web storage key semantics, backed by Android AsyncStorage. Failed setting writes remain individually pending and can be retried without reloading or replacing other choices; load retry preserves locally edited values and does not unmount navigation. The library's only live content is the MISE-64 health check and connection state; recipe/session empty states explicitly point to their later issues.

Automated evidence: settings persistence/recovery and actual Mise route tests pass; TypeScript and Expo SDK dependency checks pass. A clean Android development build installed on the Poco X7 (`24095PCADG`, Android 16; 1220×2712 at 520 dpi). The Settings dark/system and Light screens were captured and inspected; the trusted-LAN health check connected successfully on-device. After selecting Light, force-stopping and relaunching the app, the Library screen rendered in Light mode and remained connected. HyperOS initially rejected shell-injected taps with `SecurityException: Injecting input events requires the caller ... INJECT_EVENTS`. Paul enabled Xiaomi’s “USB debugging (Security settings)” option, after which ADB taps worked; the Sessions screen was opened and visually inspected, including its empty state and native tabs. Native tab bar, platform system bars and Android typography are intentional differences from web layout. Before this pass, emulator checks covered both themes, preference persistence across force-stop/relaunch, Android system Back from a recipe destination, landscape scrolling and 1.3× text scaling without clipping. The emulator's off-LAN disconnected state also rendered as expected.

## Verification in this change

The existing Playwright flows `quantity-display.spec.ts`, `recipe-detail.spec.ts`, `recipe-v2-preview.spec.ts`, `cook-mode.spec.ts` and `cook-session.spec.ts` remain the web regression baseline. This change ran the API/contract tests, web typecheck and web production build; the PR CI workflow also runs the Playwright suite. Physical comparison stays open until the Poco X7 review.
