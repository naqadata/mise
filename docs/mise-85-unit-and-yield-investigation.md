# MISE-85 unit and yield investigation

This is a sanitized research reference. No live recipe, account settings, private integration data, or database was accessed.

## Evidence and limits

The reported example establishes a displayed `1 tbsp olive oil` becoming `14.8 ml` and a visible yield of `2 sandwiches`, but Jira does not contain the approved payload or the saved measurement preferences. The live recipe was not available in this checkout. Therefore its exact received and persisted ingredient measurements and structured yield cannot be asserted from this investigation.

The relevant deterministic fixture is `14.8 ml` (`measurement.quantity = 74/5`, `measurement.unit = ml`) under Preferred volume `us`. The shared formatter returns `1 tbsp`; with Preferred volume `metric`, it returns `14.8 ml`. The attached Android emulator had Preferred selected, with mass `us` and volume `metric` saved, and showed the reported milliliter display. Temporarily selecting the default Preferred settings (mass `metric`, volume `us`) changed the same fixture to `450 g chicken` and `1 tbsp olive oil`; the original emulator preferences were restored after the check. A source `1 tbsp` measurement is preserved by preview/import. This shows that Metric volume preference directly explains the display on the tested emulator. It does not establish which preference or payload the unavailable reported recipe had. The production code has no ingredient-aware unit restoration or source provenance from which it could recover an unknowable original spoon measure.

## Yield behavior

Preview returns the validated submitted payload unchanged. Import stores that payload, recipe reads return it, and export returns the canonical stored payload. There is no yield inference or normalization in those paths. Scaling eligibility in shared client logic accepted only exact `portion` and `serving` measurements, although the recipe contract also permits exact `count` and `item` measurements. An explicit count yield such as `2 sandwiches` represented as quantity `2`, unit `count`, was therefore displayed but rejected by the serving scale control. Missing, qualitative, range, mass, and other ambiguous yields remain ineligible.

The fix enables scaling only for exact positive `count` and `item` yields in addition to existing `portion` and `serving` yields. It does not infer a yield from display text, or treat batches, loaves, or arbitrary units as serving counts. Preview/import round-trip coverage confirms a submitted structured count yield remains intact.

## Acceptance evidence

- Sanitized web regression: `14.8 ml` at default Preferred `us` displays `1 tbsp`; explicitly selecting Metric displays `14.8 ml`.
- Sanitized structured count yield: `2 sandwiches` with unit `count` exposes target `2`; target `4` doubles `450 g` chicken and `1 tbsp` oil; returning target to `2` restores the original amounts.
- API preview/import/read/export retains structured count yield and ingredient culinary unit unchanged.
- Android emulator runtime: synthetic recipe loaded through a temporary API/database under `/tmp`; detail showed the enabled count scale, `450 g`/`1 tbsp` at target `2`, and `900 g`/`2 tbsp` at target `4`. Cook mode carried target `4` and the same scaled amounts. Visual captures: `/tmp/mise-85-android-preferred.png`, `/tmp/mise-85-android-preferred-double.png`, and `/tmp/mise-85-android-cook.png`.
- No live recipe was edited, migrated, or used as test data. Exact MISE-85 source values and device preference remain unverified until the owner provides a sanitized export or the recipe is shared through an approved workflow.
