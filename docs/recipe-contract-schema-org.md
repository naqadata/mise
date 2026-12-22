# Recipe v1 and Schema.org projection

Mise recipe v1 is the portable, loss preserving contract. Schema.org `Recipe` is an export projection for discovery and interchange, not the source of truth. Export only fields Schema.org can represent clearly; omit unsupported detail instead of changing the Mise payload.

| Mise v1 | Schema.org | Projection behavior |
| --- | --- | --- |
| `recipe.title` | `name` | Copy approved display text. |
| `recipe.description` | `description` | Copy when present. |
| `recipe.ingredientGroups[].items[].display` | `recipeIngredient` | Emit in group and item order. Use the approved full display string, preserving optional wording and conversions. |
| `recipe.instructionGroups[].steps[].text` | `recipeInstructions` (`HowToStep.text`) | Emit in group and step order. Preserve text as authored; omit Mise-only IDs from public projection. |
| `recipe.times.prep/cook/total` | `prepTime` / `cookTime` / `totalTime` | Convert to ISO 8601 duration only when exact seconds are represented. Keep approximate or display-only times in Mise. |
| `recipe.yield.display` | `recipeYield` | Preserve the display string. Do not infer a numeric yield. |
| `recipe.category` | `recipeCategory` | Copy when present. |
| `recipe.cuisine` | `recipeCuisine` | Copy when present. |
| `recipe.photos[].reference` | `image` | Include only an approved external HTTPS URL or a separately resolved public image URL. Never fetch or dereference during validation/export. Opaque asset IDs remain Mise-only. |
| ingredient quantity structure, units and `packageSize` | `recipeIngredient` | Schema.org’s string field cannot retain exact rational structure, unit identity, package-size distinction or conversion provenance. Keep these details in Mise v1 and emit only the approved display text. |
| optional flags, substitutions, ingredient IDs, step references, provenance and conversion notes | No lossless direct mapping | Retain only in Mise v1. Do not combine alternatives into required ingredients or discard the original conversion evidence from the canonical record. |

The mapping never performs density conversion, unit inference, quantity rounding, remote fetches, or writes back to the canonical payload. An export is lossy by design and must not be used to reconstruct or approve a Mise recipe.
