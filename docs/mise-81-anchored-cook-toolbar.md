# MISE-81: anchored cook-mode toolbar

## Decision

Keep the existing continuous recipe scroll and session state. On mobile web and
native Android, place the high-use session actions in one anchored row ordered
Ingredients, Previous, current step, Next, and Timers. The ingredient control
shows checked/total items, and the timer control shows the running count when
nonzero. The current-step control returns to the active step after the cook
scrolls elsewhere.

Move the screen-wake control and its active, waiting, or error status into
Session settings. Keep a compact Sessions/back action in the header. Preserve
desktop navigation and the wide landscape layout. This is a presentation change;
session persistence, timer scheduling, and wake-lock lifecycle are unchanged.

## Evidence

The Playwright fixtures use synthetic recipes and session data. The mobile
viewport is 390 px wide. The landscape screenshot uses the existing short
landscape viewport. Screenshots show both light and dark themes, the anchored
five-control row, the settings disclosure, and a long recipe that remains in a
single native document scroll.

- [Mobile toolbar, light theme](evidence/mise-81/mobile-toolbar-light.png)
- [Mobile toolbar, dark theme](evidence/mise-81/mobile-toolbar-dark.png)
- [Short landscape](evidence/mise-81/mobile-toolbar-landscape.png)

## Validation

- `just mobile-test`: 25 suites, 64 tests passed.
- `just mobile-typecheck`: passed.
- `just typecheck`: passed.
- `pnpm --filter @mise/web build`: passed.
- Full `apps/web/tests/cook-mode.spec.ts` Playwright run: 23 tests passed,
  including five-control ordering, sticky placement while scrolling, step
  return, timer count, settings, theme, and short landscape coverage.
- Android debug prebuild/build completed and installed on the Pixel 10a
  emulator. The emulator attached to a Metro server from another Mise checkout
  and rendered that older JavaScript bundle, so it did not provide a valid
  runtime check of this branch's native toolbar. The Poco X7 was not attached.
  Native layout behavior is covered by the mobile component tests; a current
  development build on the Poco remains for integrated acceptance.

No recipe or device data from the Android run is included in this repository.
