import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, renderRouter, testRouter, waitFor } from 'expo-router/testing-library';
import { getRecipe, searchRecipes } from '../src/cookbook/cookbookApi';
import { settingsKeys } from '../src/settings/settingsModel';
import { miseRoutes } from '../testUtils/navigationHarness';
import { syntheticRecipe, syntheticSearchResult } from '../testUtils/cookbookFixtures';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));

beforeEach(async () => {
  jest.mocked(searchRecipes).mockReset();
  jest.mocked(getRecipe).mockReset();
  jest.mocked(searchRecipes).mockResolvedValue(syntheticSearchResult);
  jest.mocked(getRecipe).mockResolvedValue(syntheticRecipe);
  await AsyncStorage.clear();
  await AsyncStorage.setItem(settingsKeys.theme, 'light');
});

afterEach(async () => { await cleanup(); jest.useRealTimers(); });

it('renders the current canonical recipe after a stale library revision opens detail', async () => {
  const current = { ...syntheticRecipe, revision: syntheticRecipe.revision + 1, payload: { ...syntheticRecipe.payload, recipe: { ...syntheticRecipe.payload.recipe, title: 'Updated skillet beans', description: 'The current server revision.' } } };
  jest.mocked(getRecipe).mockResolvedValueOnce(current);
  const view = await renderRouter(miseRoutes, { initialUrl: '/' });
  await view.findByText('Skillet beans');
  await fireEvent.press(view.getByRole('button', { name: 'Open Skillet beans' }));
  await view.findByText('Updated skillet beans');
  expect(view.getByText('The current server revision.')).toBeTruthy();
});
