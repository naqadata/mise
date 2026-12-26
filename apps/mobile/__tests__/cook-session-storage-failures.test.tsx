import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, renderRouter } from 'expo-router/testing-library';
import { getRecipe } from '../src/cookbook/cookbookApi';
import { loadCookSession, methodKey, sessionKey } from '../src/cooking/cookSession';
import { miseRoutes } from '../testUtils/navigationHarness';
import { syntheticRecipe } from '../testUtils/cookbookFixtures';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.mocked(getRecipe).mockReset().mockResolvedValue(syntheticRecipe);
});
afterEach(async () => { await cleanup(); jest.restoreAllMocks(); });

it('keeps successfully read progress when the reconciliation write fails', async () => {
  const input = { recipeId: 'read-then-write-fails', recipeRevision: 2, recipeTitle: 'Saved', stepIds: ['one', 'two'], ingredientIds: ['salt'], servings: { quantity: { kind: 'exact' as const, value: { n: 4, d: 1 } }, unit: 'portion' }, defaultTargetServings: '4', selectedMethodId: 'stove' };
  await AsyncStorage.setItem(sessionKey(input.recipeId), JSON.stringify({ version: 1, recipeId: input.recipeId, recipeRevision: 1, recipeTitle: 'Old title', activeStepId: 'two', checkedIngredientIds: ['salt'], targetServings: '8', selectedMethodId: 'stove', updatedAt: '2026-01-01T00:00:00.000Z' }));
  const write = jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('disk full'));

  const loaded = await loadCookSession(input);

  expect(loaded).toMatchObject({ storageAvailable: false, storageReadable: true, session: { activeStepId: 'two', checkedIngredientIds: ['salt'], targetServings: '8', recipeRevision: 2 } });
  write.mockRestore();
});

it('does not replace a session with defaults when its read fails', async () => {
  const input = { recipeId: 'read-fails', recipeRevision: 1, recipeTitle: 'Saved', stepIds: ['one'], ingredientIds: [], defaultTargetServings: '', selectedMethodId: 'stove' };
  const read = jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('storage unavailable'));
  const write = jest.spyOn(AsyncStorage, 'setItem');

  const loaded = await loadCookSession(input);

  expect(loaded).toMatchObject({ storageReadable: false, storageAvailable: false, session: { activeStepId: 'one' } });
  expect(write).not.toHaveBeenCalledWith(sessionKey(input.recipeId), expect.any(String));
  read.mockRestore();
  write.mockRestore();
});

it('does not write default method progress after the saved method state cannot be read', async () => {
  const id = syntheticRecipe.id;
  const savedSession = JSON.stringify({ version: 1, recipeId: id, recipeRevision: 3, recipeTitle: 'Skillet beans', activeStepId: 'combine', checkedIngredientIds: [], targetServings: '4', selectedMethodId: 'stovetop', updatedAt: new Date().toISOString() });
  const read = jest.spyOn(AsyncStorage, 'getItem').mockImplementation((key) => {
    if (key === methodKey(id)) return Promise.reject(new Error('storage unavailable'));
    return Promise.resolve(key === sessionKey(id) ? savedSession : null);
  });
  const write = jest.spyOn(AsyncStorage, 'setItem');
  const view = await renderRouter(miseRoutes, { initialUrl: `/session/${id}` });
  await view.findByText('Current 1/2');

  await fireEvent.press(view.getByRole('button', { name: 'Next step' }));

  expect(view.getByText('Saved progress could not be read')).toBeTruthy();
  expect(write).not.toHaveBeenCalledWith(methodKey(id), expect.any(String));
  expect(write).not.toHaveBeenCalledWith(sessionKey(id), expect.any(String));
  read.mockRestore();
  write.mockRestore();
});
