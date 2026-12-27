import type { RecipeRecord } from './cookbookApi';

export type RecipeShareHandoff = {
  format: 'mise.recipe-handoff.v1';
  recipeId: string;
  expectedRevision: number;
  schemaVersion: 1 | 2 | 3;
  recipe: RecipeRecord['payload']['recipe'];
};

/** Build a lossless, self-contained JSON file body for an explicitly chosen share target. */
export function createRecipeShareJson(record: RecipeRecord): string {
  const schemaVersion = record.payload.schemaVersion;
  if (schemaVersion !== 1 && schemaVersion !== 2 && schemaVersion !== 3) {
    throw new Error('The current recipe schema version is unavailable. Refresh the recipe and try again.');
  }
  const handoff: RecipeShareHandoff = {
    format: 'mise.recipe-handoff.v1',
    recipeId: record.id,
    expectedRevision: record.revision,
    schemaVersion,
    recipe: record.payload.recipe,
  };

  return JSON.stringify(handoff, null, 2);
}

export function createRecipeShareFileName(record: RecipeRecord): string {
  const title = record.payload.recipe.title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'recipe';
  return `${slug}.json`;
}
