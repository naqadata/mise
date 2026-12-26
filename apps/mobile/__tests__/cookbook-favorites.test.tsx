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

it('persists favorites and queries the existing API with local favorite IDs', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: '/' });
  await view.findByText('Skillet beans');
  await fireEvent.press(view.getByRole('button', { name: 'Add Skillet beans to favorites' }));
  await waitFor(async () => expect(await AsyncStorage.getItem('mise.favoriteIds')).toBe(JSON.stringify([syntheticRecipe.id])));
  await fireEvent.press(view.getByRole('tab', { name: 'Favorites' }));
  await waitFor(() => expect(searchRecipes).toHaveBeenLastCalledWith(expect.objectContaining({ favorites_only: true, favorite_ids: [syntheticRecipe.id] }), expect.anything()));
  await view.findByText('Skillet beans');
});
