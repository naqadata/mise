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

it('searches and filters the synthetic cookbook, opens a detail, and keeps search state on return', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: '/' });
  await view.findByText('Skillet beans');
  await fireEvent.changeText(view.getByPlaceholderText('Search recipes…'), 'beans');
  expect(view.getByPlaceholderText('Search recipes…').props.value).toBe('beans');
  await waitFor(() => expect(searchRecipes).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'beans' }), expect.anything()));
  await fireEvent.press(view.getByRole('button', { name: 'Dinner (1)' }));
  await waitFor(() => expect(searchRecipes).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'dinner' }), expect.anything()));
  await fireEvent.press(view.getByRole('button', { name: 'quick (1)' }));
  await waitFor(() => expect(searchRecipes).toHaveBeenLastCalledWith(expect.objectContaining({ tag: 'quick' }), expect.anything()));
  await fireEvent.press(view.getByRole('button', { name: '≤ 30 min' }));
  await waitFor(() => expect(searchRecipes).toHaveBeenLastCalledWith(expect.objectContaining({ max_total_seconds: 1800 }), expect.anything()));
  await fireEvent.press(view.getByRole('button', { name: 'Shortest time' }));
  await waitFor(() => expect(searchRecipes).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'time' }), expect.anything()));
  await fireEvent.press(view.getByRole('checkbox', { name: '□ Favorites only' }));
  await waitFor(() => expect(searchRecipes).toHaveBeenLastCalledWith(expect.objectContaining({ favorites_only: true }), expect.anything()));
  await fireEvent.press(view.getByRole('tab', { name: 'Recently added' }));
  await waitFor(() => expect(searchRecipes).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'added', favorites_only: false, favorite_ids: [] }), expect.anything()));

  await fireEvent.press(view.getByRole('button', { name: 'Open Skillet beans' }));
  await view.findByText('On the stove');
  expect(view.getByText('A short synthetic recipe for native UI checks.')).toBeTruthy();
  expect(testRouter.canGoBack()).toBe(true);
  await fireEvent.press(view.getByRole('button', { name: '← Cookbook' }));
  await waitFor(() => expect(view.getPathname()).toBe('/'));
  expect(view.getByPlaceholderText('Search recipes…').props.value).toBe('beans');
  expect(view.getPathname()).toBe('/');
});
