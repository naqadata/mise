import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, renderRouter, waitFor } from 'expo-router/testing-library';
import { File } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { getRecipe, searchRecipes } from '../src/cookbook/cookbookApi';
import { settingsKeys } from '../src/settings/settingsModel';
import { miseRoutes } from '../testUtils/navigationHarness';
import { syntheticRecipe, syntheticSearchResult } from '../testUtils/cookbookFixtures';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-file-system', () => ({
  File: jest.fn().mockImplementation((...parts: string[]) => {
    let exists = false;
    return {
      uri: parts.join('/'),
      get exists() { return exists; },
      create: jest.fn(() => { exists = true; }),
      write: jest.fn().mockResolvedValue(undefined),
      delete: jest.fn(() => { exists = false; }),
    };
  }),
  Paths: { cache: 'file:///private/cache' },
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(),
  shareAsync: jest.fn(),
}));
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));

beforeEach(async () => {
  jest.mocked(searchRecipes).mockReset().mockResolvedValue(syntheticSearchResult);
  jest.mocked(getRecipe).mockReset().mockResolvedValue(syntheticRecipe);
  jest.mocked(Sharing.isAvailableAsync).mockReset().mockResolvedValue(true);
  jest.mocked(Sharing.shareAsync).mockReset().mockResolvedValue(undefined);
  (File as unknown as jest.Mock).mockClear();
  await AsyncStorage.clear();
  await AsyncStorage.setItem(settingsKeys.theme, 'light');
});

afterEach(async () => { await cleanup(); jest.restoreAllMocks(); });

it('refreshes the recipe, writes a named JSON attachment, and opens the native file share sheet', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: `/recipe/${syntheticRecipe.id}` });
  await view.findByText('On the stove');
  jest.mocked(getRecipe).mockResolvedValueOnce({
    ...syntheticRecipe,
    revision: 4,
    payload: { ...syntheticRecipe.payload, recipe: { ...syntheticRecipe.payload.recipe, title: 'Current Skillet Beans' } },
  });

  await fireEvent.press(view.getByRole('button', { name: 'Edit with ChatGPT' }));

  await waitFor(() => expect(Sharing.shareAsync).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(view.getByRole('button', { name: 'Edit with ChatGPT' })).toBeEnabled());
  expect(jest.mocked(getRecipe)).toHaveBeenCalledTimes(2);
  expect(jest.mocked(Sharing.shareAsync)).toHaveBeenCalledWith('file:///private/cache/current-skillet-beans.json', {
    mimeType: 'application/json',
    dialogTitle: 'Share Current Skillet Beans',
  });

  const file = (File as unknown as jest.Mock).mock.results[0].value;
  expect(file.create).toHaveBeenCalledTimes(1);
  expect(file.write).toHaveBeenCalledWith(expect.stringContaining('"expectedRevision": 4'));
  expect(file.write).toHaveBeenCalledWith(expect.stringContaining('"title": "Current Skillet Beans"'));
  expect(file.delete).toHaveBeenCalledTimes(1);
});

it('does not create or share an attachment when the current recipe cannot be fetched', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: `/recipe/${syntheticRecipe.id}` });
  await view.findByText('On the stove');
  jest.mocked(getRecipe).mockRejectedValueOnce(new Error('Could not reach the cookbook service.'));

  await fireEvent.press(view.getByRole('button', { name: 'Edit with ChatGPT' }));

  await view.findByText('Could not reach the cookbook service.');
  expect(Sharing.shareAsync).not.toHaveBeenCalled();
  expect((File as unknown as jest.Mock).mock.results).toHaveLength(0);
  await waitFor(() => expect(view.getByRole('button', { name: 'Edit with ChatGPT' })).toBeEnabled());
});

it('keeps dismissal mutation-free and removes the temporary file after returning', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: `/recipe/${syntheticRecipe.id}` });
  await view.findByText('On the stove');
  const key = `mise.cookMethods.v1.${encodeURIComponent(syntheticRecipe.id)}`;
  const before = await AsyncStorage.getItem(key);

  await fireEvent.press(view.getByRole('button', { name: 'Edit with ChatGPT' }));
  await waitFor(() => expect(Sharing.shareAsync).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(view.getByRole('button', { name: 'Edit with ChatGPT' })).toBeEnabled());

  expect(await AsyncStorage.getItem(key)).toBe(before);
  const file = (File as unknown as jest.Mock).mock.results[0].value;
  expect(file.delete).toHaveBeenCalledTimes(1);
});

it('shows a retryable error when sharing is unavailable', async () => {
  jest.mocked(Sharing.isAvailableAsync).mockResolvedValueOnce(false);
  const view = await renderRouter(miseRoutes, { initialUrl: `/recipe/${syntheticRecipe.id}` });
  await view.findByText('On the stove');

  await fireEvent.press(view.getByRole('button', { name: 'Edit with ChatGPT' }));

  await view.findByText('File sharing is unavailable on this device.');
  expect(Sharing.shareAsync).not.toHaveBeenCalled();
});

it('shows a retryable error if the native file share request fails', async () => {
  jest.mocked(Sharing.shareAsync).mockRejectedValueOnce(new Error('No compatible app is available.'));
  const view = await renderRouter(miseRoutes, { initialUrl: `/recipe/${syntheticRecipe.id}` });
  await view.findByText('On the stove');

  await fireEvent.press(view.getByRole('button', { name: 'Edit with ChatGPT' }));

  await view.findByText('No compatible app is available.');
  expect(view.getByText('Recipe was not shared')).toBeTruthy();
  const file = (File as unknown as jest.Mock).mock.results[0].value;
  expect(file.delete).toHaveBeenCalledTimes(1);
});
