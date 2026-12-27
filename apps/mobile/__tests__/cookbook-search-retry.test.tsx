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

it('shows an honest empty state and retries a failed search', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: '/' });
  await view.findByText('Skillet beans');
  jest.mocked(searchRecipes).mockRejectedValueOnce(new Error('Could not reach the cookbook service.'));
  await fireEvent.press(view.getByRole('button', { name: /Filters and sort/ }));
  await fireEvent.press(view.getByRole('button', { name: 'Dinner (1)' }));
  await view.findByText('Could not reach the cookbook service.');
  await fireEvent.press(view.getByRole('button', { name: /Close filters and sort/ }));
  jest.mocked(searchRecipes).mockResolvedValue(syntheticSearchResult);
  await fireEvent.press(view.getByRole('button', { name: 'Try again' }));
  await view.findByText('Skillet beans');
});
