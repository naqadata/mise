import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, renderRouter, waitFor } from 'expo-router/testing-library';
import { getRecipe, searchRecipes, type RecipeRecord, type RecipeSearchResult } from '../src/cookbook/cookbookApi';
import { settingsKeys } from '../src/settings/settingsModel';
import { miseRoutes } from '../testUtils/navigationHarness';
import { syntheticRecipe, syntheticSearchResult } from '../testUtils/cookbookFixtures';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
}

function result(items: RecipeRecord[], total: number): RecipeSearchResult {
  return { ...syntheticSearchResult, items, total, allTotal: total };
}

beforeEach(async () => {
  jest.mocked(searchRecipes).mockReset();
  jest.mocked(getRecipe).mockReset().mockResolvedValue(syntheticRecipe);
  await AsyncStorage.clear();
  await AsyncStorage.setItem(settingsKeys.theme, 'light');
});

afterEach(async () => { await cleanup(); jest.useRealTimers(); });

it('ignores both stale page results and stale page errors after newer criteria start', async () => {
  const oldPage = deferred<RecipeSearchResult>();
  const interruptedPage = deferred<RecipeSearchResult>();
  const initialItems = Array.from({ length: 30 }, (_, index) => ({
    ...syntheticRecipe,
    id: `initial-${index}`,
    payload: { ...syntheticRecipe.payload, recipe: { ...syntheticRecipe.payload.recipe, title: `Initial recipe ${index}` } },
  }));
  const freshItems = Array.from({ length: 30 }, (_, index) => ({
    ...syntheticRecipe,
    id: `fresh-${index}`,
    payload: { ...syntheticRecipe.payload, recipe: { ...syntheticRecipe.payload.recipe, title: `Fresh recipe ${index}` } },
  }));
  const newest = { ...syntheticRecipe, id: 'newest', payload: { ...syntheticRecipe.payload, recipe: { ...syntheticRecipe.payload.recipe, title: 'Newest recipe' } } };
  const staleItem = { ...syntheticRecipe, id: 'stale', payload: { ...syntheticRecipe.payload, recipe: { ...syntheticRecipe.payload.recipe, title: 'Stale page item' } } };
  jest.mocked(searchRecipes).mockImplementation((criteria) => {
    if (criteria.query === '' && criteria.offset === 0) return Promise.resolve(result(initialItems, 31));
    if (criteria.query === '' && criteria.offset === 30) return oldPage.promise;
    if (criteria.query === 'fresh' && criteria.offset === 0) return Promise.resolve(result(freshItems, 31));
    if (criteria.query === 'fresh' && criteria.offset === 30) return interruptedPage.promise;
    if (criteria.query === 'latest' && criteria.offset === 0) return Promise.resolve(result([newest], 1));
    return Promise.resolve(result([], 0));
  });

  const view = await renderRouter(miseRoutes, { initialUrl: '/' });
  await view.findByText('Initial recipe 0');
  await fireEvent.press(view.getByRole('button', { name: 'Load more recipes' }));
  await waitFor(() => expect(searchRecipes).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 30, query: '' }), expect.anything()));

  await fireEvent.press(view.getByRole('button', { name: 'Search' }));
  await fireEvent.changeText(view.getByPlaceholderText('Search recipes…'), 'fresh');
  await view.findByText('Fresh recipe 0');
  oldPage.resolve(result([staleItem], 31));
  await waitFor(() => expect(view.queryByText('Stale page item')).toBeNull());
  await fireEvent.press(view.getByRole('button', { name: 'Load more recipes' }));
  await waitFor(() => expect(searchRecipes).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 30, query: 'fresh' }), expect.anything()));

  await fireEvent.changeText(view.getByPlaceholderText('Search recipes…'), 'latest');
  await view.findByText('Newest recipe');
  interruptedPage.reject(new Error('Stale page failure'));
  await waitFor(() => expect(view.queryByText('Stale page item')).toBeNull());
  expect(view.getByText('Newest recipe')).toBeTruthy();
  expect(view.queryByText('Stale page failure')).toBeNull();
  expect(view.getByPlaceholderText('Search recipes…').props.value).toBe('latest');
});

it('keeps an active normalized search when raw edits normalize back before debounce', async () => {
  const pending = deferred<RecipeSearchResult>();
  const matchingItem = { ...syntheticRecipe, id: 'normalized-query', payload: { ...syntheticRecipe.payload, recipe: { ...syntheticRecipe.payload.recipe, title: 'Still current after edit' } } };
  jest.mocked(searchRecipes).mockReturnValue(pending.promise);

  const view = await renderRouter(miseRoutes, { initialUrl: '/' });
  await waitFor(() => expect(searchRecipes).toHaveBeenCalledTimes(2));
  const initialCallCount = jest.mocked(searchRecipes).mock.calls.length;
  await fireEvent.press(view.getByRole('button', { name: 'Search' }));
  const input = view.getByPlaceholderText('Search recipes…');

  await fireEvent.changeText(input, '   ');
  pending.resolve(result([matchingItem], 1));
  await view.findByText('Still current after edit');
  expect(searchRecipes).toHaveBeenCalledTimes(initialCallCount);
  expect(input.props.value).toBe('   ');
});

it('keeps the active search when rapid query edits return to its normalized value', async () => {
  const pending = deferred<RecipeSearchResult>();
  const matchingItem = { ...syntheticRecipe, id: 'reverted-query', payload: { ...syntheticRecipe.payload, recipe: { ...syntheticRecipe.payload.recipe, title: 'Current after rapid revert' } } };
  jest.mocked(searchRecipes).mockReturnValue(pending.promise);

  const view = await renderRouter(miseRoutes, { initialUrl: '/' });
  await waitFor(() => expect(searchRecipes).toHaveBeenCalledTimes(2));
  const initialCallCount = jest.mocked(searchRecipes).mock.calls.length;
  await fireEvent.press(view.getByRole('button', { name: 'Search' }));
  const input = view.getByPlaceholderText('Search recipes…');
  await fireEvent.changeText(input, 'different query');
  pending.resolve(result([matchingItem], 1));
  await view.findByText('Current after rapid revert');
  await fireEvent.changeText(input, '');
  expect(searchRecipes).toHaveBeenCalledTimes(initialCallCount);
  expect(input.props.value).toBe('');
});
