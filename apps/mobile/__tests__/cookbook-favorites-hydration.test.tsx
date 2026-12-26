import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, renderRouter, waitFor } from 'expo-router/testing-library';
import { getRecipe, searchRecipes } from '../src/cookbook/cookbookApi';
import { settingsKeys } from '../src/settings/settingsModel';
import { miseRoutes } from '../testUtils/navigationHarness';
import { syntheticRecipe, syntheticSearchResult } from '../testUtils/cookbookFixtures';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));

beforeEach(async () => {
  jest.mocked(searchRecipes).mockReset().mockResolvedValue(syntheticSearchResult);
  jest.mocked(getRecipe).mockReset().mockResolvedValue(syntheticRecipe);
  await AsyncStorage.clear();
  await AsyncStorage.setItem(settingsKeys.theme, 'light');
});

afterEach(async () => { await cleanup(); jest.restoreAllMocks(); jest.useRealTimers(); });

it('protects saved favorites during delayed and failed hydration, then recovers without rewriting them', async () => {
  const favoriteKey = 'mise.favoriteIds';
  const savedIds = [syntheticRecipe.id];
  await AsyncStorage.setItem(favoriteKey, JSON.stringify(savedIds));
  let rejectHydration!: (reason: Error) => void;
  const delayedRead = new Promise<string | null>((_resolve, reject) => { rejectHydration = reject; });
  let favoriteReads = 0;
  jest.spyOn(AsyncStorage, 'getItem').mockImplementation((key) => {
    if (key === favoriteKey && favoriteReads++ === 0) return delayedRead;
    if (key === favoriteKey) return Promise.resolve(JSON.stringify(savedIds));
    if (key === settingsKeys.theme) return Promise.resolve('light');
    return Promise.resolve(null);
  });
  const view = await renderRouter(miseRoutes, { initialUrl: '/' });
  await view.findByText('Skillet beans');
  const setItem = jest.spyOn(AsyncStorage, 'setItem');
  setItem.mockClear();
  const addButton = view.getByRole('button', { name: 'Add Skillet beans to favorites' });
  expect(addButton.props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(addButton);
  expect(setItem.mock.calls.some(([key]) => key === favoriteKey)).toBe(false);

  rejectHydration(new Error('storage unavailable'));
  await view.findByRole('button', { name: 'Retry loading favorites' });
  expect(view.getByRole('button', { name: 'Add Skillet beans to favorites' }).props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(view.getByRole('button', { name: 'Add Skillet beans to favorites' }));
  expect(setItem.mock.calls.some(([key]) => key === favoriteKey)).toBe(false);

  await fireEvent.press(view.getByRole('button', { name: 'Retry loading favorites' }));
  await waitFor(() => expect(view.getByRole('button', { name: 'Remove Skillet beans from favorites' })).toBeTruthy());
  expect(favoriteReads).toBe(2);
  expect(setItem.mock.calls.some(([key]) => key === favoriteKey)).toBe(false);
});
