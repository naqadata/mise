# MISE-69 recipe handoff

## Handoff contract

The recipe detail screen exposes an explicit **Edit with ChatGPT** action. On tap, the mobile app fetches that recipe again from the trusted-LAN cookbook API. It writes one named JSON file into the app-private cache and shares it with MIME type `application/json` through Expo Sharing's Android system share sheet. The cached file is removed after the share sheet returns; if the app is terminated before cleanup, Android can later clear the private cache.

The JSON file contains one envelope. It includes the canonical schema version alongside the complete recipe object so a future confirmed update can validate without inferring or converting the recipe version. Provenance remains private to Mise and is omitted from the handoff.

```json
{
  "format": "mise.recipe-handoff.v1",
  "recipeId": "<stable recipe id>",
  "expectedRevision": 1,
  "schemaVersion": 3,
  "recipe": { "<complete canonical recipe object>": "..." }
}
```

The recipe object is serialized directly from the current API record, preserving canonical fields including ingredient references, timer suggestions, shared steps and method alternatives. The envelope omits provenance and unrelated records. Expo Sharing accepts a file URL and chooser options but no accompanying text value, so this implementation sends only the JSON attachment. The file has a readable title-derived name such as `lemon-sable-biscuits.json`.

The action does not write to Mise, invoke the relay, or claim that a proposal was saved. A failed current-record fetch prevents file creation and sharing. A dismissed share sheet causes no local mutation. Expo Sharing resolves when its Android share activity returns; temporary-file cleanup runs then. Android clears the app-private cache if the app is terminated before that cleanup.

## MISE-46 integration boundary

The receiving flow should validate `format`, `recipeId`, `expectedRevision` and `schemaVersion` before presenting a proposal. MISE-46 owns import, preview, explicit confirmation and stale-revision rejection. This attachment alone is not proof of a safe or successful update round trip.

## Validation evidence

| Check | Result | Evidence |
| --- | --- | --- |
| Stable ID, current revision and complete multi-method/timer object in JSON | Pass in unit test | `apps/mobile/__tests__/recipe-sharing.test.ts` |
| Legacy recipe shape retained without invented method data | Pass in unit test | Same payload test |
| Detail refreshes before file generation; fetch failure prevents sharing | Pass in mocked route test | `apps/mobile/__tests__/recipe-sharing-ui.test.tsx` |
| File share rejection/unavailability shows retryable error | Pass in mocked route tests | Same route test suite |
| Temporary file deleted after share returns; dismissal leaves state unchanged | Pass in mocked route test | Same route test suite |
| Poco X7, legacy JSON file attachment and ChatGPT readability | Pass | From the MISE-45 Acceptance Probe detail, the native share sheet showed `mise-45-acceptance-probe.json`; selecting ChatGPT opened the attachment in its composer. ChatGPT read back the visible recipe title, stable ID and revision 1. No update was requested or submitted. |
| Poco X7, cancel and temporary-file cleanup | Pass | Dismissed the app's native share sheet with Android Back. Mise returned to the unchanged recipe detail, and `cache/mise-45-acceptance-probe.json` was absent from the app-private cache afterward. |
| Multi-method serialization and attachment content | Pass in deterministic unit test; recipient check deferred | The fixture test verifies full canonical multi-method, ingredient and timer data plus ID/revision. The current live cookbook has no multi-method record, so no live payload was available. A synthetic `ACTION_SEND` attempt from outside the app opened ChatGPT without a readable attachment; this does not validate the app-private FileProvider path for a multi-method payload. Recheck recipient readability with a real multi-method recipe when one is available, coordinated with MISE-46. |
| Unavailable server or stale recipe | Pass in mocked route tests | A failed fresh API read prevents file creation and sharing; the route shows a retryable error. |

The Android platform owns target discovery and presentation. Expo Sharing does not report which app was selected or distinguish cancellation from completion; Android may also show an empty chooser when no compatible target exists. These cases do not mutate the recipe, and an explicit sharing failure is shown with retry. Offline sharing remains deferred because each action revalidates the current server record. Device validation used the trusted-LAN API and did not establish behavior while disconnected.
