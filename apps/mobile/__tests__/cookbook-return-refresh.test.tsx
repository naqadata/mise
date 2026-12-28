import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, renderRouter, waitFor } from 'expo-router/testing-library';
import { ScrollView } from 'react-native';
import { getRecipe, searchRecipes, type RecipeRecord, type RecipeSearchResult } from '../src/cookbook/cookbookApi';
import { settingsKeys } from '../src/settings/settingsModel';
import { miseRoutes } from '../testUtils/navigationHarness';
import { syntheticRecipe, syntheticSearchResult } from '../testUtils/cookbookFixtures';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));

function result(items: RecipeRecord[], total: number): RecipeSearchResult {
  return { ...syntheticSearchResult, items, total, allTotal: total };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

beforeEach(async () => {
  jest.mocked(searchRecipes).mockReset();
  jest.mocked(getRecipe).mockReset().mockResolvedValue(syntheticRecipe);
  await AsyncStorage.clear();
  await AsyncStorage.setItem(settingsKeys.theme, 'light');
});

afterEach(async () => { await cleanup(); jest.useRealTimers(); });

it('refreshes every loaded page after detail return while preserving search and scroll state', async () => {
  const refreshFirstPage = deferred<RecipeSearchResult>();
  const refreshSecondPage = deferred<RecipeSearchResult>();
  const firstPage = Array.from({ length: 30 }, (_, index) => ({
    ...syntheticRecipe,
    id: `return-${index}`,
    payload: { ...syntheticRecipe.payload, recipe: { ...syntheticRecipe.payload.recipe, title: `Library recipe ${index}` } },
  }));
  const currentFirstPage = firstPage.map((item, index) => index === 0
    ? { ...item, revision: item.revision + 1, payload: { ...item.payload, recipe: { ...item.payload.recipe, title: 'Updated after detail' } } }
    : item);
  const secondPage = Array.from({ length: 30 }, (_, index) => ({
    ...syntheticRecipe,
    id: `return-page-two-${index}`,
    payload: { ...syntheticRecipe.payload, recipe: { ...syntheticRecipe.payload.recipe, title: index === 0 ? 'Old second page item' : `Old second page recipe ${index}` } },
  }));
  const currentSecondPage = secondPage.map((item, index) => index === 0
    ? { ...item, revision: item.revision + 1, payload: { ...item.payload, recipe: { ...item.payload.recipe, title: 'Current second page item' } } }
    : item);
  const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => undefined);
  let beansFirstPageCalls = 0;
  let beansSecondPageCalls = 0;
  jest.mocked(searchRecipes).mockImplementation((criteria) => {
    if (criteria.query !== 'beans') return Promise.resolve(syntheticSearchResult);
    if (criteria.offset === 0) {
      beansFirstPageCalls += 1;
      return beansFirstPageCalls === 1 ? Promise.resolve(result(firstPage, 61)) : refreshFirstPage.promise;
    }
    beansSecondPageCalls += 1;
    return beansSecondPageCalls === 1 ? Promise.resolve(result(secondPage, 61)) : refreshSecondPage.promise;
  });

  const view = await renderRouter(miseRoutes, { initialUrl: '/' });
  await view.findByText('Skillet beans');
  await fireEvent.press(view.getByRole('button', { name: 'Search' }));
  await fireEvent.changeText(view.getByPlaceholderText('Search recipes…'), 'beans');
  await view.findByText('Library recipe 0');
  await fireEvent.press(view.getByRole('button', { name: 'Load more recipes' }));
  await view.findByText('Old second page item');
  await fireEvent.scroll(view.getByTestId('page-scroll-view'), { nativeEvent: { contentOffset: { x: 0, y: 380 }, contentSize: { width: 400, height: 4000 }, layoutMeasurement: { width: 400, height: 900 } } });

  await fireEvent.press(view.getByRole('button', { name: 'Open Library recipe 0' }));
  await view.findByText('On the stove');
  await fireEvent.press(view.getByRole('button', { name: 'Back to cookbook' }));
  await waitFor(() => expect(beansFirstPageCalls).toBe(2));
  const loadMoreCallsBeforeRefresh = jest.mocked(searchRecipes).mock.calls.filter(([criteria]) => criteria.query === 'beans' && criteria.offset === 60).length;
  await fireEvent.press(view.getByRole('button', { name: 'Load more recipes' }));
  expect(jest.mocked(searchRecipes).mock.calls.filter(([criteria]) => criteria.query === 'beans' && criteria.offset === 60)).toHaveLength(loadMoreCallsBeforeRefresh);
  refreshFirstPage.resolve(result(currentFirstPage, 61));
  await waitFor(() => expect(beansSecondPageCalls).toBe(2));
  await fireEvent.press(view.getByRole('button', { name: 'Load more recipes' }));
  expect(jest.mocked(searchRecipes).mock.calls.filter(([criteria]) => criteria.query === 'beans' && criteria.offset === 60)).toHaveLength(loadMoreCallsBeforeRefresh);
  refreshSecondPage.resolve(result(currentSecondPage, 61));
  await waitFor(() => expect(view.getByText('Updated after detail')).toBeTruthy());
  expect(view.getByText('Current second page item')).toBeTruthy();
  expect(view.queryByText('Old second page item')).toBeNull();
  expect(view.getByPlaceholderText('Search recipes…').props.value).toBe('beans');
  expect(beansFirstPageCalls).toBe(2);
  expect(beansSecondPageCalls).toBe(2);
  await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ y: 380, animated: false }));
});
