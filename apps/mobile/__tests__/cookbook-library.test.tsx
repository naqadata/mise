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
  await fireEvent.press(view.getByRole('button', { name: 'Search' }));
  await fireEvent.changeText(view.getByPlaceholderText('Search recipes…'), 'beans');
  expect(view.getByPlaceholderText('Search recipes…').props.value).toBe('beans');
  await waitFor(() => expect(searchRecipes).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'beans' }), expect.anything()));
  await fireEvent.press(view.getByRole('button', { name: /Filters and sort/ }));
  expect(view.getByRole('button', { name: /Filters and sort, 0 active filters/ })).toBeTruthy();
  expect(view.getByTestId('filters-sheet')).toBeTruthy();
  await fireEvent.press(view.getByRole('button', { name: 'Dinner (1)' }));
  await waitFor(() => expect(searchRecipes).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'dinner' }), expect.anything()));
  expect(view.getByRole('button', { name: /Filters and sort, 1 active filters/ })).toBeTruthy();
  await fireEvent.press(view.getByRole('button', { name: 'quick (1)' }));
  await waitFor(() => expect(searchRecipes).toHaveBeenLastCalledWith(expect.objectContaining({ tag: 'quick' }), expect.anything()));
  await fireEvent.press(view.getByRole('button', { name: '≤ 30 min' }));
  await waitFor(() => expect(searchRecipes).toHaveBeenLastCalledWith(expect.objectContaining({ max_total_seconds: 1800 }), expect.anything()));
  await fireEvent.press(view.getByRole('button', { name: 'Shortest time' }));
  await waitFor(() => expect(searchRecipes).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'time' }), expect.anything()));
  await fireEvent.press(view.getByRole('checkbox', { name: '□ Favorites only' }));
  await waitFor(() => expect(searchRecipes).toHaveBeenLastCalledWith(expect.objectContaining({ favorites_only: true }), expect.anything()));
  expect(view.getByRole('button', { name: /Filters and sort, 4 active filters/ })).toBeTruthy();
  await fireEvent.press(view.getByRole('button', { name: /Show .* recipes/ }));
  expect(view.queryByTestId('filters-sheet')).toBeNull();
  await fireEvent.press(view.getByRole('tab', { name: 'Recently added' }));
  await waitFor(() => expect(searchRecipes).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'added', favorites_only: false, favorite_ids: [] }), expect.anything()));
  await fireEvent.press(view.getByRole('button', { name: /Filters and sort/ }));
  expect(view.queryByRole('checkbox', { name: /Favorites only/ })).toBeNull();
  expect(view.queryByRole('button', { name: /Shortest time/ })).toBeNull();
  expect(view.getByRole('button', { name: /Filters and sort, 3 active filters/ })).toBeTruthy();
  await fireEvent.press(view.getByRole('button', { name: /Close filters and sort/ }));

  await fireEvent.press(view.getByRole('button', { name: 'Open Skillet beans' }));
  await view.findByText('On the stove');
  expect(view.getByText('A short synthetic recipe for native UI checks.')).toBeTruthy();
  expect(testRouter.canGoBack()).toBe(true);
  await fireEvent.press(view.getByRole('button', { name: 'Back to cookbook' }));
  await waitFor(() => expect(view.getPathname()).toBe('/'));
  expect(view.getByPlaceholderText('Search recipes…').props.value).toBe('beans');
  expect(view.getPathname()).toBe('/');
});

it('keeps reset available with zero results, preserves search and view, and resets non-default sorting', async () => {
  jest.mocked(searchRecipes).mockImplementation(async (criteria) => ({
    ...syntheticSearchResult,
    items: criteria.query === 'missing' ? [] : syntheticSearchResult.items,
    total: criteria.query === 'missing' ? 0 : syntheticSearchResult.total,
  }));
  const view = await renderRouter(miseRoutes, { initialUrl: '/' });
  await view.findByText('Skillet beans');
  await fireEvent.press(view.getByRole('button', { name: 'Search' }));
  await fireEvent.changeText(view.getByPlaceholderText('Search recipes…'), 'missing');
  await waitFor(() => expect(view.getByText('No recipes match')).toBeTruthy());
  await fireEvent.press(view.getByRole('button', { name: /Filters and sort/ }));
  await fireEvent.press(view.getByRole('button', { name: 'Name' }));
  expect(jest.mocked(searchRecipes)).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'name', query: 'missing' }), expect.anything());
  expect(view.getByRole('button', { name: 'Show 0 recipes' })).toBeTruthy();
  await fireEvent.press(view.getByRole('button', { name: 'Reset filters' }));
  await waitFor(() => expect(jest.mocked(searchRecipes)).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'relevance', query: 'missing' }), expect.anything()));
  expect(view.getByPlaceholderText('Search recipes…').props.value).toBe('missing');
  expect(view.getByRole('button', { name: /Filters and sort, 0 active filters/ })).toBeTruthy();
});

it('retains a collapsed search and clears it on reopening', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: '/' });
  await view.findByText('Skillet beans');
  expect(view.queryByPlaceholderText('Search recipes…')).toBeNull();
  await fireEvent.press(view.getByRole('button', { name: 'Search' }));
  await fireEvent.changeText(view.getByPlaceholderText('Search recipes…'), 'beans');
  await fireEvent.press(view.getByRole('button', { name: 'Search, query active' }));
  expect(view.queryByPlaceholderText('Search recipes…')).toBeNull();
  await fireEvent.press(view.getByRole('button', { name: 'Search, query active' }));
  expect(view.getByPlaceholderText('Search recipes…').props.value).toBe('beans');
  await fireEvent.press(view.getByRole('button', { name: 'Clear search' }));
  expect(view.getByPlaceholderText('Search recipes…').props.value).toBe('');
});
