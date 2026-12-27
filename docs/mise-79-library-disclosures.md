# MISE-79 library filter disclosures

## Design

The Cookbook, Favorites and Recently added screens keep search visible and move secondary criteria into one **Filters & sort** panel. The control reports the number of active filter criteria; search and sort do not increase that count.

Desktop web uses a right-side overlay drawer. Narrow web layouts use a bottom sheet. The Android app uses SDK-compatible `@expo/ui` `BottomSheet` around the existing React Native filter controls. The repository's configured API requests, filter semantics, pagination, local favorites, cached offline search, and grid/list preference remain in their current owners.

The panel edits the existing live criteria. It shows a current result count or an updating/unavailable state, and **Show N recipes** dismisses it without a second apply step. **Reset filters** clears category, tag, maximum time and favorites-only criteria and returns sorting to its default. It preserves search and grid/list preference. Recently added keeps its forced added order and does not show Favorites only or sort controls.

The web drawer traps keyboard focus, closes on Escape, outside click or its close button, and returns focus to the opener. The native bottom sheet uses Expo's dismiss/back behavior; its scrollable controls, close button and primary action account for safe-area insets and larger text.

## Validation

| Area | Evidence | Result |
| --- | --- | --- |
| Web behavior | `apps/web/tests/library.spec.ts`: combined search/category/tag/favorites, active count, reset, empty and error states, count while pending, close methods, recent collection rules, and existing detail-return/page behavior | Pass, 13 tests |
| Native behavior | `just mobile-test`, including actual Mise routes and new filter panel checks | Pass, 25 suites / 63 tests |
| Types and build | `just typecheck`, `just mobile-typecheck`, `just build` | Pass |
| Dependency install | `pnpm install --frozen-lockfile` after adding SDK-compatible `@expo/ui ~58.2.1` | Pass |
| Android release build | `./apps/mobile/scripts/android-release-build.sh`; SDK 58 release APK (`1.0.1`, version code `2`) and existing signing certificate verified | Pass |
| Web visual review | Playwright screenshots below, inspected at desktop/mobile widths and light/dark themes | Pass; synthetic fixture data |
| Android runtime | Signed APK built; Poco X7 filter sheet, Android Back and theme interaction | Pending device connection |
| Offline Android | Cached filtering/sorting and read-only behavior on the Poco | Pending |

![Compact desktop library](evidence/mise-79/library-closed-desktop.png)

![Desktop filter drawer](evidence/mise-79/library-open-desktop.png)

![Desktop dark filter drawer](evidence/mise-79/library-open-desktop-dark.png)

![Mobile web filter sheet](evidence/mise-79/library-open-mobile-light.png)

## Discrepancy and remaining checks

Web and Android keep the same collection, filter, sort, count and reset behavior while using their platform panel presentation. Automated tests cover state and route behavior. The local signed APK built successfully and matched the existing app signing certificate. At the last ADB check only the emulator was connected; Poco runtime and offline interaction remain unverified. Screenshots containing the Poco's live cookbook data will not be committed.
