# MISE-60 alternative cooking methods: design proposal

Status: architecture review incorporated; contract details and implementation organization await owner approval. Examples are synthetic. This document does not change the current contract.

## Direction and versioned shape

The approved direction is one recipe identity and revision with mutually exclusive named methods, shared preparation and finishing, stable identities, deterministic projection, and a reader-first rollout. Preserve v1/v2 compatibility and lossless canonical integrations. Do not introduce a general branching engine or infer quantities, durations, or temperatures.

Proposed v3 has two exclusive recipe shapes, enforced with `oneOf` and forbidden conflicting properties:

- **Single-method:** existing `ingredientGroups` and `instructionGroups`; `instructionSequence` and `defaultMethodId` are absent.
- **Multi-method:** shared `ingredientGroups`, `instructionSequence` and `defaultMethodId`; top-level `instructionGroups` is absent. The sequence contains ordered shared blocks `{kind: "shared", groups: [...]}` and exactly one method block `{kind: "method", methods: [...]}`. Each method has a stable ID, name, optional ingredient groups, equipment and times, and ordered instruction groups. There are at least two methods and exactly one valid default ID. Shared blocks can precede or follow the method block.

These are the formally supported v3 shapes; every v3 reader must handle both. V1/v2 documents remain unchanged and round-trip without migration. Ordinary single-method authoring continues to use the existing supported version unless v3 functionality is required; multi-method authoring emits v3. Older readers must reject v3 rather than silently discard data. Canonical schema versions and browser session storage versions are independent.

Do not add block IDs: stable step and method IDs already support references, progress and reordering, while shared blocks are ordered containers with no independent references. The editor must preserve their contents and ordering; reconsider IDs only if implementation demonstrates a concrete need. Methods remain a single selection point, with no nested workflow.

## Ingredients and validation

Shared ingredients are the common list. Method-specific ingredient groups are optional and may be empty; they add to that list only for the selected method. Editor and reader clearly separate common ingredients from each method's additions. Effective ingredients are shared groups followed by the chosen method's groups, never another method's. Scaling and structured quantity references use the same existing rules for both sets.

In a synthetic herb-butter spatchcocked chicken recipe, the chicken, herbs and butter are shared; pecan chips are an addition only for the smoked method. Shared brining, herb butter and finishing steps reference shared ingredients. Smoked-grill steps may reference the shared chicken and pecan chips; oven and unsmoked-grill steps cannot reference the chips. Apply this scope to both `ingredientIds` and structured quantity references.

Method IDs are unique across methods; ingredient, step, quantity-reference and timer-suggestion IDs are unique across all shared and method-specific content in their respective namespaces. Preserve v2 text/segment, fraction, duration and timer invariants. Reject duplicates, dangling or out-of-scope references, absent or invalid defaults and contradictory shapes with useful paths. Apply current aggregate ingredient/step and payload size/depth limits across the entire recipe, not per method; propose a maximum of 20 methods. Python and relay validators use shared positive and negative conformance fixtures.

## Effective cooking view

Projection takes one valid method ID and returns shared ingredients plus its additions and the sequence's shared groups plus that method's groups, in authored order. It preserves source IDs without modifying the canonical recipe. The normal view and Cook Mode use this same projection and expose a selector only when methods exist.

Combine shared equipment followed by selected-method equipment, deduplicating case-insensitive, whitespace-normalized identical labels while preserving the first authored spelling and order; do not infer that different labels describe the same item. Show shared preparation and finishing timing along with selected-method timing. Show only the chosen method's temperatures, instructions and suggestions alongside shared steps. Present authored durations clearly; compute a total only when canonical data unambiguously establishes non-overlapping components and a deterministic calculation. Never sum ambiguous or overlapping durations, and never automatically scale times or temperatures with servings.

For example, the synthetic chicken's common equipment and brine/rest timings appear for all three methods. Convection oven shows its oven equipment, authored oven temperature and roasting instructions; indirect gas grill shows its grill equipment and indirect cooking instructions; pecan-smoked grill adds its smoker box, chips and smoking instructions. Each method retains only its own authored cooking timing and exact timer suggestions, and all retain the shared doneness and rest steps. These examples do not imply specific temperatures or durations.

## Cooking sessions

Initially select the authored default. Store one shared serving target and shared ingredient checklist, a separate method-specific checklist per method, and an active-step marker for each method, including when it points to shared preparation or finishing. On first selecting a method, position its marker at the first step of its complete effective sequence; shared preparation is not assumed complete. Returning to a method restores its last marker and checklist. Require confirmation when switching during an active session and explain that progress is preserved. Switching never cancels, resets or reassigns global timers.

Start over confirms that it resets all method markers and checklists, shared checklist and serving adjustments for that recipe; global timers remain untouched. Reconcile saved IDs after a revision against the current recipe and each method's effective sequence: retain existing shared and method-specific checks in their proper scope, restore a marker only if the step is still in that method's sequence, and otherwise use that sequence's first step. Remove progress for deleted methods; if the selected method disappears, select the current default and notify the user. Preserve the serving target only when valid for the current yield. A valid legacy single-method session migrates by retaining surviving shared checks and servings and associating its surviving marker with the default method; invalid, future or corrupt sessions follow the existing safe fallback. Handle unavailable storage without pretending persistence succeeded.

## Rollout and integration

Deploy and verify all readers, validators, canonical import/export, backup/restore and supported submission/confirmation paths before producers emit v3. Preserve revision conflicts, authorization, idempotency, size limits and LAN-only operation. Preview all shared and method sections before confirmation, with the digest covering the exact versioned payload. If a supported share or update path cannot carry every v3 field losslessly, block it with a clear explanation instead of flattening data. Schema.org is a documented lossy projection, not canonical export. Existing single-method recipes and unedited optional fields must survive all supported paths.

## Proposed implementation issues and PRs

The following are proposed as three separate, ordered issues and PRs; do not create them until the owner approves the split, parent epic and milestone assignment.

1. **Canonical contract and projection.** Define v3, Python and relay semantic validation, shared conformance fixtures and a deterministic projection contract. Depends on approved design and existing v2 contract. Acceptance: both v3 shapes and valid selections project deterministically; invalid defaults, conflicting shapes, duplicate IDs, cross-method references and resource limits are rejected consistently; v1/v2 round-trip and older-reader rejection are verified. Before slice 2, provide passing shared fixtures, parity and compatibility evidence and a reviewed contract.
2. **Persistence and integrations.** Carry v3 through API, importer/export, relay, preview/confirmation, backup/restore and supported sharing/update boundaries. Depends on merged slice 1. Acceptance: lossless create/read/edit/import/export and backup/restore; full preview and exact digest; unsupported paths explicitly blocked; unchanged v1/v2, authorization, revision conflicts and idempotency regressions pass. Before slice 3, demonstrate the full reader-first integration path and record any unavailable integration evidence.
3. **Authoring and kitchen experience.** Add editor, recipe detail and Cook Mode selection and projection, versioned session migration, responsive UX and end-to-end validation. Depends on merged slices 1 and 2 and deployed compatible readers before v3 production. Acceptance: shared/method separation, scoped quantities/equipment/timers, confirmed switching and per-method progress, revision reconciliation, reset and storage failure work across desktop and mobile; legacy browsing/editing/cooking, accessibility and authenticated integration regressions pass. Provide runtime and visual evidence plus explicit device limitations.

## Decisions and existing constraints

Owner approval is needed for the concrete v3 shape, equipment deduplication, session migration/reset behavior, method count limit, and the three-issue sequence. Recommend moving MISE-60 out of MISE-14 so the original Interactive Cooking epic can close after MISE-58 acceptance; the parent epic, milestone and split require owner approval. MISE-58's physical Android evidence and owner acceptance remain outstanding; its merge alone does not satisfy the epic exit criteria.

MISE-53 v2 validation currently requires top-level `instructionGroups` and resolves references across a single recipe-wide ingredient list; v3 needs explicit shape dispatch and method-aware scope, without changing v2 semantics. MISE-54 quantity resolution and MISE-55 Cook Mode currently consume the existing flat groups, so both must use the chosen projection. MISE-56 stores one active marker and one checklist per recipe, requiring a separately versioned session migration. MISE-57 timers remain global and independent of session changes; their associations must retain stable identities. MISE-58's wake control remains scoped to the active Cook Mode session. These are integration changes to existing contracts, not a reason to rewrite old documents.
