# Shared logic and parity baseline (MISE-63)

Web baseline: `origin/main` at 8957656. Android is not implemented yet; native runtime parity is unverified. This matrix describes behavior to preserve, not a claim that native screens already match.

## Package boundary

`@mise/core` contains pure quantity display/scaling and recipe method projection. These existing modules now have one implementation consumed by web and available to the future native app. They depend on TypeScript and platform-neutral JavaScript only. Keep canonical recipe validation in the existing JSON contracts; this package does not replace schema validation.

Leave web storage and platform behavior in `apps/web`: cook-session localStorage reconciliation, timer persistence/alarm state, browser wake lock, API transport, DOM UI, navigation and sharing. Native adapters own device storage, HTTP transport, notifications/exact-alarm permissions, wake controls, navigation/back and OS sharing. Before importing the core package in Android, confirm the selected Expo/Hermes toolchain supports its `BigInt` usage.

Do not extract a speculative API/cache layer yet. When native recipe access is implemented, define a small read interface that returns authoritative records/revisions and explicit loading, failure and stale/offline state. A later cache can implement that interface as a read-only snapshot. Cooking sessions and timers remain device-local; no offline mutation queue or sync is implied.

Warm Sage currently lives in `apps/web/src/theme.css`: Lora/Inter typography, page/surface, sage/action, ink, stone, clay, divider, and system/light/dark modes. Keep visual intent and names consistent. Move tokens into a shared package only when a native consumer makes the duplication concrete.

## Web to Android parity matrix

| Flow | Web baseline to preserve | Android evidence |
|---|---|---|
| Library, categories, recent | List/grid, paging, navigation return state, loading, empty and failure | Unverified until MISE-64/71 |
| Search | Text, category/tag/time filters, sorting and clear loading/empty/error states | Unverified |
| Favorites | Local toggle, favorites filter and honest storage failure | Unverified |
| Recipe detail | Ingredients/instructions, scaling and units, method choice, shared steps, links | Unverified |
| Theme | System/light/dark and readable Warm Sage contrast | Unverified |
| Cook mode | Step navigation/checks, timer suggestions and wake behavior | Unverified |
| Sessions | Per-recipe revision-aware restore and method-specific progress | Unverified |
| Timers | Independent named timers, global controls, absolute deadlines, recipe/step association | Unverified; native OS scheduling is specified by MISE-62 |
| Editing | Existing web editor | Intentionally deferred on Android |

Android may use native navigation, touch gestures, permission dialogs and notification UI while keeping terminology, task outcomes and state behavior consistent. iOS remains out of scope.

For each implemented flow compare current web and Android revisions using the same synthetic recipe fixture, theme, logical viewport and state. Inspect comparable screenshots for spacing, typography, color, clipping and media proportions. Separately exercise gestures, transitions, empty/loading/error, accessibility and persistence; screenshots alone do not prove those. Record each result as pass, fail, intentional difference or unverified with evidence. MISE-71 owns integrated device parity acceptance.

## Verification in this change

The existing Playwright flows `quantity-display.spec.ts`, `recipe-detail.spec.ts`, `recipe-v2-preview.spec.ts`, `cook-mode.spec.ts` and `cook-session.spec.ts` remain the web regression baseline. Run them after extraction; no native comparison is possible until the native implementation exists.
