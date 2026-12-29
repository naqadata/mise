import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, renderRouter, waitFor } from 'expo-router/testing-library';
import { deleteRecipe, getRecipe, searchRecipes } from '../src/cookbook/cookbookApi';
import { settingsKeys } from '../src/settings/settingsModel';
import { miseRoutes, onlineMiseRoutes } from '../testUtils/navigationHarness';
import { syntheticRecipe, syntheticSearchResult } from '../testUtils/cookbookFixtures';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../src/components/measureAnchor', () => ({ measureAnchor: (_node: unknown, callback: (x: number, y: number, width: number, height: number) => void) => callback(300, 50, 44, 44) }));
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));

beforeEach(async () => {
  jest.mocked(searchRecipes).mockReset().mockResolvedValue(syntheticSearchResult);
  jest.mocked(getRecipe).mockReset().mockResolvedValue(syntheticRecipe);
  jest.mocked(deleteRecipe).mockReset().mockResolvedValue(undefined);
  await AsyncStorage.clear();
  await AsyncStorage.setItem(settingsKeys.theme, 'light');
});

afterEach(async () => { await cleanup(); jest.restoreAllMocks(); });

it('starts the saved cooking route directly from the toolbar with scaled servings', async () => {
  const view = await renderRouter(onlineMiseRoutes, { initialUrl: `/recipe/${syntheticRecipe.id}` });
  await view.findByRole('button', { name: 'Start or resume cooking' });
  await fireEvent.press(view.getByRole('button', { name: /Options/ }));
  await fireEvent.press(view.getByRole('button', { name: 'Double servings' }));
  await fireEvent.press(view.getByRole('button', { name: 'Start or resume cooking' }));
  await view.findByRole('button', { name: 'Start this recipe over' });
  expect(view.getByLabelText('Servings').props.value).toBe('8/1');
});

async function openDeleteConfirmation() {
  const view = await renderRouter(onlineMiseRoutes, { initialUrl: `/recipe/${syntheticRecipe.id}` });
  await view.findByRole('button', { name: 'More recipe actions' });
  await waitFor(() => expect(searchRecipes).toHaveBeenCalled());
  await fireEvent.press(view.getByRole('button', { name: 'More recipe actions' }));
  await fireEvent.press(view.getByRole('menuitem', { name: 'Delete recipe' }));
  return view;
}

it('requires explicit permanent deletion and keeps Cancel mutation-free', async () => {
  const view = await openDeleteConfirmation();
  await view.findByText(`Delete ${syntheticRecipe.payload.recipe.title}?`);
  expect(view.getByText('This permanently deletes the recipe. This cannot be undone.')).toBeTruthy();
  await fireEvent.press(view.getByRole('button', { name: 'Cancel' }));
  expect(deleteRecipe).not.toHaveBeenCalled();
  expect(view.queryByText('This permanently deletes the recipe. This cannot be undone.')).toBeNull();
});

it('disables permanent deletion while the cookbook connection is not online', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: `/recipe/${syntheticRecipe.id}` });
  await view.findByRole('button', { name: 'More recipe actions' });
  await fireEvent.press(view.getByRole('button', { name: 'More recipe actions' }));
  const deleteAction = view.getByRole('menuitem', { name: 'Delete recipe' });
  expect(deleteAction).toBeDisabled();
  expect(view.getByText('Connect to your cookbook to delete this recipe.')).toBeTruthy();
  expect(deleteRecipe).not.toHaveBeenCalled();
});

it('sends the reviewed revision on confirmation and suppresses its offline copy', async () => {
  await AsyncStorage.setItem('mise.favoriteIds', JSON.stringify([syntheticRecipe.id]));
  await AsyncStorage.setItem(`mise.cookSession.v1.${encodeURIComponent(syntheticRecipe.id)}`, '{"step":"simmer"}');
  await AsyncStorage.setItem(`mise.cookMethods.v1.${encodeURIComponent(syntheticRecipe.id)}`, '{"selectedMethodId":"stovetop"}');
  const view = await openDeleteConfirmation();
  await fireEvent.press(view.getByRole('button', { name: 'Delete permanently' }));
  await waitFor(() => expect(deleteRecipe).toHaveBeenCalledWith(syntheticRecipe.id, syntheticRecipe.revision));
  await view.findByRole('tab', { name: 'All recipes' });
  expect(await AsyncStorage.getItem('mise.offlineCookbook.deletedRecipeIds.v1')).toContain(syntheticRecipe.id);
  expect(await AsyncStorage.getItem('mise.favoriteIds')).not.toContain(syntheticRecipe.id);
  expect(await AsyncStorage.getItem(`mise.cookSession.v1.${encodeURIComponent(syntheticRecipe.id)}`)).toBeNull();
  expect(await AsyncStorage.getItem(`mise.cookMethods.v1.${encodeURIComponent(syntheticRecipe.id)}`)).toBeNull();
});

it('does not send a confirmed delete when the offline suppression cannot be persisted', async () => {
  const setItem = jest.spyOn(AsyncStorage, 'setItem').mockRejectedValue(new Error('storage unavailable'));
  const view = await openDeleteConfirmation();
  await fireEvent.press(view.getByRole('button', { name: 'Delete permanently' }));
  await view.findByText(/delete was not sent because the offline copy could not be safely suppressed/i);
  expect(deleteRecipe).not.toHaveBeenCalled();
  setItem.mockRestore();
});

it('requires a reload and review after a revision conflict', async () => {
  jest.mocked(deleteRecipe).mockRejectedValueOnce(new Error('This recipe changed since you opened it. Reload and review it before deleting.'));
  const view = await openDeleteConfirmation();
  await fireEvent.press(view.getByRole('button', { name: 'Delete permanently' }));
  await view.findByText('This recipe changed since you opened it. Reload and review it before deleting.');
  expect(view.getByRole('button', { name: 'Reload recipe' })).toBeTruthy();
  expect(await AsyncStorage.getItem('mise.offlineCookbook.deletedRecipeIds.v1')).toBeNull();
});

it('reloads the current revision after a 409 and uses it for the retried delete', async () => {
  const current = { ...syntheticRecipe, revision: syntheticRecipe.revision + 1 };
  jest.mocked(getRecipe).mockResolvedValueOnce(syntheticRecipe).mockResolvedValueOnce(current);
  jest.mocked(deleteRecipe).mockRejectedValueOnce(Object.assign(
    new Error('This recipe changed since you opened it. Reload and review it before deleting.'), { status: 409 },
  ));
  const view = await openDeleteConfirmation();
  await fireEvent.press(view.getByRole('button', { name: 'Delete permanently' }));
  await fireEvent.press(await view.findByRole('button', { name: 'Reload recipe' }));
  await waitFor(() => expect(getRecipe).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(view.getByRole('button', { name: 'More recipe actions' })).toBeEnabled());
  await fireEvent.press(view.getByRole('button', { name: 'More recipe actions' }));
  await fireEvent.press(await view.findByRole('menuitem', { name: 'Delete recipe' }));
  await fireEvent.press(view.getByRole('button', { name: 'Delete permanently' }));
  await waitFor(() => expect(deleteRecipe).toHaveBeenNthCalledWith(2, syntheticRecipe.id, current.revision));
});


it('dismisses the anchored menu without deleting and closes it before confirmation', async () => {
  const view = await renderRouter(onlineMiseRoutes, { initialUrl: `/recipe/${syntheticRecipe.id}` });
  const more = await view.findByRole('button', { name: 'More recipe actions' });
  await fireEvent.press(more);
  expect(view.getByRole('menuitem', { name: 'Delete recipe' })).toBeTruthy();
  await fireEvent.press(view.getByRole('button', { name: 'Dismiss recipe actions' }));
  expect(view.queryByRole('menuitem', { name: 'Delete recipe' })).toBeNull();
  expect(deleteRecipe).not.toHaveBeenCalled();
  await fireEvent.press(more);
  await fireEvent.press(view.getByRole('menuitem', { name: 'Delete recipe' }));
  expect(view.queryByRole('menuitem', { name: 'Delete recipe' })).toBeNull();
  await view.findByText(`Delete ${syntheticRecipe.payload.recipe.title}?`);
});
