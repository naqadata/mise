import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, renderRouter, waitFor } from 'expo-router/testing-library';
import { ScrollView } from 'react-native';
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

afterEach(async () => { await cleanup(); jest.restoreAllMocks(); jest.useRealTimers(); });

it('renders method projection and shared quantity behavior on recipe detail', async () => {
  const methodKey = `mise.cookMethods.v1.${encodeURIComponent(syntheticRecipe.id)}`;
  const existingProgress = { stovetop: { activeStepId: 'simmer', checkedIngredientIds: ['beans'] } };
  await AsyncStorage.setItem(methodKey, JSON.stringify({ version: 1, methodProgress: existingProgress, selectedMethodId: 'stovetop' }));
  const view = await renderRouter(miseRoutes, { initialUrl: `/recipe/${syntheticRecipe.id}` });
  await fireEvent.press(view.getByRole('button', { name: /Options/ }));
  await view.findByText('On the stove');
  expect(view.getByRole('radio', { name: 'Stovetop · default' }).props.accessibilityState.checked).toBe(true);
  expect(view.getAllByText(/2 cups white beans/).length).toBeGreaterThan(0);
  await fireEvent.press(view.getByRole('button', { name: 'Double servings' }));
  expect(view.getAllByText('4 cups white beans').length).toBeGreaterThan(0);
  await fireEvent.press(view.getByRole('radio', { name: 'Oven' }));
  await view.findByText('In the oven');
  expect(view.getByText('Bake until warmed through.')).toBeTruthy();
  expect(view.getByRole('radio', { name: 'Oven' }).props.accessibilityState.checked).toBe(true);
  await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem(methodKey)) || '{}')).toEqual({ version: 1, methodProgress: existingProgress, selectedMethodId: 'oven' }));
});

it('offers in-page jumps between ingredients and instructions', async () => {
  const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => undefined);
  const view = await renderRouter(miseRoutes, { initialUrl: `/recipe/${syntheticRecipe.id}` });
  await view.findByText('On the stove');
  const scrollView = view.getByTestId('page-scroll-view');
  await fireEvent(view.getByTestId('recipe-section-tabs'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 72 } } });
  expect(scrollView.props.stickyHeaderIndices).toEqual([2]);
  await fireEvent(view.getByTestId('recipe-ingredients-section'), 'layout', { nativeEvent: { layout: { x: 0, y: 400, width: 360, height: 600 } } });
  await fireEvent(view.getByTestId('recipe-instructions-section'), 'layout', { nativeEvent: { layout: { x: 0, y: 900, width: 360, height: 900 } } });

  await fireEvent.scroll(scrollView, { nativeEvent: { contentOffset: { x: 0, y: 1_050 }, contentSize: { width: 360, height: 1_800 }, layoutMeasurement: { width: 360, height: 800 } } });
  await fireEvent.press(view.getByRole('tab', { name: 'Ingredients' }));
  expect(view.getByRole('tab', { name: 'Ingredients' }).props.accessibilityState.selected).toBe(true);
  expect(view.getByRole('tab', { name: 'Instructions' }).props.accessibilityState.selected).toBe(false);
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 328, animated: true });

  await fireEvent.scroll(scrollView, { nativeEvent: { contentOffset: { x: 0, y: 550 }, contentSize: { width: 360, height: 1_800 }, layoutMeasurement: { width: 360, height: 800 } } });
  await fireEvent.press(view.getByRole('tab', { name: 'Instructions' }));
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 1_050, animated: true });

  await fireEvent.scroll(scrollView, { nativeEvent: { contentOffset: { x: 0, y: 1_200 }, contentSize: { width: 360, height: 1_800 }, layoutMeasurement: { width: 360, height: 800 } } });
  await fireEvent.press(view.getByRole('tab', { name: 'Ingredients' }));
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 550, animated: true });
  await fireEvent.press(view.getByRole('tab', { name: 'Instructions' }));
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 1_200, animated: true });

  await fireEvent.scroll(scrollView, { nativeEvent: { contentOffset: { x: 0, y: 1_200 }, contentSize: { width: 360, height: 1_800 }, layoutMeasurement: { width: 360, height: 800 } } });
  await fireEvent.press(view.getByRole('button', { name: /Options/ }));
  await fireEvent(view.getByTestId('recipe-ingredients-section'), 'layout', { nativeEvent: { layout: { x: 0, y: 560, width: 360, height: 600 } } });
  await fireEvent(view.getByTestId('recipe-instructions-section'), 'layout', { nativeEvent: { layout: { x: 0, y: 1_060, width: 360, height: 900 } } });
  await fireEvent.press(view.getByRole('tab', { name: 'Instructions' }));
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 1_360, animated: true });

  await fireEvent.press(view.getByRole('button', { name: /Options/ }));
  await fireEvent(view.getByTestId('recipe-ingredients-section'), 'layout', { nativeEvent: { layout: { x: 0, y: 400, width: 360, height: 600 } } });
  await fireEvent(view.getByTestId('recipe-instructions-section'), 'layout', { nativeEvent: { layout: { x: 0, y: 900, width: 360, height: 900 } } });
  await fireEvent.press(view.getByRole('tab', { name: 'Instructions' }));
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 1_200, animated: true });
});
