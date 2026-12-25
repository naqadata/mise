# Cooking sessions

Cooking progress is stored in versioned browser `localStorage`, under a key scoped to each recipe ID. The session contains the active step ID, checked ingredient IDs, the current serving target, and the recipe revision used when the session was saved. Session updates do not edit or send the canonical recipe.

When a recipe revision changes, the app reconciles progress by stable step and ingredient IDs. It keeps only IDs present in the current recipe, returns an unknown active step to the first current step, and validates a saved serving target against the current yield. Reordering steps or ingredients does not move state to a different identity. Corrupt, unsupported, or future-revision data starts from the recipe defaults. A deleted recipe cannot be resumed because its record is unavailable.

**Start over** resets only the selected recipe’s active step, checked ingredients, and serving target. It does not change the recipe, another recipe’s session, global measurement preferences, or timers.

If browser storage is unavailable, progress stays in memory for the current page session and the cook view shows that it will be lost on reload or when the page is left. Browser storage is local to this browser profile; sessions do not sync to another device or browser.
