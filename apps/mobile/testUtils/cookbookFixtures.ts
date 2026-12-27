import type { RecipeRecord, RecipeSearchResult } from '../src/cookbook/cookbookApi';

// Synthetic contract-shaped fixture for native route and rendering tests.
export const syntheticRecipe: RecipeRecord = {
  id: '11111111-1111-4111-8111-111111111111',
  revision: 3,
  created_at: '2026-01-01T12:00:00Z',
  updated_at: '2026-01-02T12:00:00Z',
  payload: {
    schemaVersion: 3,
    recipe: {
      title: 'Skillet beans',
      description: 'A short synthetic recipe for native UI checks.',
      category: 'Dinner',
      cuisine: 'Test kitchen',
      tags: ['pantry', 'quick'],
      yield: { display: '4 portions', measurement: { quantity: { kind: 'exact', value: { n: 4, d: 1 } }, unit: 'portion' } },
      times: { prep: { display: '5 minutes' }, cook: { display: '10 minutes' }, total: { display: '15 minutes' } },
      ingredientGroups: [{
        name: 'Base',
        items: [
          { id: 'beans', name: 'white beans', display: '2 cups white beans', measurement: { quantity: { kind: 'exact', value: { n: 2, d: 1 } }, unit: 'cup_us' }, preparation: 'rinsed' },
          { id: 'salt', name: 'salt', display: 'salt to taste', measurement: { quantity: { kind: 'qualitative', text: 'to taste' } }, optional: true },
        ],
      }],
      instructionSequence: [
        { kind: 'shared', groups: [{ name: 'Prepare', steps: [{ id: 'combine', text: 'Combine the ingredients.', content: [{ kind: 'text', text: 'Combine ' }, { kind: 'ingredient_quantity', id: 'beans-reference', ingredientId: 'beans', original: '2 cups white beans', quantity: { kind: 'full' } }, { kind: 'text', text: ' with the salt.' }] }] }] },
        { kind: 'method', methods: [
          { id: 'stovetop', name: 'Stovetop', instructionGroups: [{ name: 'On the stove', steps: [{ id: 'simmer', text: 'Simmer gently.', duration: { display: '10 minutes' }, timerSuggestions: [{ id: 'simmer-timer', label: 'Check beans', seconds: 600 }] }] }], times: { cook: { display: '10 minutes' } } },
          { id: 'oven', name: 'Oven', instructionGroups: [{ name: 'In the oven', steps: [{ id: 'bake', text: 'Bake until warmed through.', temperatures: [{ display: '180 °C' }] }] }], times: { cook: { display: '20 minutes' } } },
        ] },
      ],
      defaultMethodId: 'stovetop',
      equipment: ['Skillet'],
      notes: [{ kind: 'tip', text: 'This fixture has no real recipe content.' }],
    },
    provenance: { source: 'manual', sourceTitle: 'Synthetic test fixture' },
  },
};

export const syntheticSearchResult: RecipeSearchResult = {
  items: [syntheticRecipe],
  categoryIdentities: { [syntheticRecipe.id]: 'dinner' },
  total: 1,
  allTotal: 1,
  categories: [{ identity: 'dinner', label: 'Dinner', count: 1 }],
  tags: [{ identity: 'quick', label: 'quick', count: 1 }, { identity: 'pantry', label: 'pantry', count: 1 }],
};
