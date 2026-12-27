import { createRecipeShareFileName, createRecipeShareJson } from '../src/cookbook/recipeSharing';
import { syntheticRecipe } from '../testUtils/cookbookFixtures';

it('preserves identity, revision, and full multi-method canonical content in a named JSON file', () => {
  const handoff = JSON.parse(createRecipeShareJson(syntheticRecipe)) as Record<string, unknown>;

  expect(handoff).toEqual({
    format: 'mise.recipe-handoff.v1',
    recipeId: syntheticRecipe.id,
    expectedRevision: syntheticRecipe.revision,
    schemaVersion: 3,
    recipe: syntheticRecipe.payload.recipe,
  });
  expect(JSON.stringify(handoff.recipe)).toContain('oven');
  expect(JSON.stringify(handoff.recipe)).toContain('timerSuggestions');
  expect(JSON.stringify(handoff)).not.toContain('Synthetic test fixture');
  expect(createRecipeShareFileName(syntheticRecipe)).toBe('skillet-beans.json');
});

it('preserves legacy canonical recipe fields without inventing method data', () => {
  const { instructionSequence: _multiMethodField, ...legacyRecipe } = syntheticRecipe.payload.recipe;
  const handoff = JSON.parse(createRecipeShareJson({
    ...syntheticRecipe,
    revision: 1,
    payload: { schemaVersion: 1, recipe: legacyRecipe },
  })) as Record<string, unknown>;

  expect(handoff.expectedRevision).toBe(1);
  expect(handoff.schemaVersion).toBe(1);
  expect(handoff.recipe).toEqual(legacyRecipe);
  expect(handoff.recipe).not.toHaveProperty('instructionSequence');
});

it('refuses to share a recipe without an explicit canonical schema version', () => {
  expect(() => createRecipeShareJson({ ...syntheticRecipe, payload: { recipe: syntheticRecipe.payload.recipe } }))
    .toThrow('The current recipe schema version is unavailable. Refresh the recipe and try again.');
});
