import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, renderRouter, waitFor } from 'expo-router/testing-library';
import { ScrollView, StyleSheet } from 'react-native';
import { getRecipe } from '../src/cookbook/cookbookApi';
import { loadCookSession, methodKey, parseMethodState, saveCookSession, sessionKey } from '../src/cooking/cookSession';
import { miseRoutes } from '../testUtils/navigationHarness';
import { syntheticRecipe } from '../testUtils/cookbookFixtures';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.mocked(getRecipe).mockReset().mockResolvedValue(syntheticRecipe);
});
afterEach(async () => { await cleanup(); jest.restoreAllMocks(); });

it('creates, persists, lists and reconciles independent device-local sessions', async () => {
  const input = { recipeId: 'recipe-a', recipeRevision: 2, recipeTitle: 'A', stepIds: ['one', 'two'], ingredientIds: ['salt'], servings: { quantity: { kind: 'exact' as const, value: { n: 4, d: 1 } }, unit: 'portion' }, defaultTargetServings: '4', selectedMethodId: 'default' };
  const first = await loadCookSession(input);
  expect(first.session.activeStepId).toBe('one');
  expect(first.storageAvailable).toBe(true);
  const next = { ...first.session, activeStepId: 'two', checkedIngredientIds: ['salt'], targetServings: '8' };
  expect(await saveCookSession(next)).toBe(true);
  const resumed = await loadCookSession({ ...input, recipeRevision: 3, stepIds: ['one', 'two', 'three'], ingredientIds: ['salt', 'pepper'] });
  expect(resumed.session).toMatchObject({ activeStepId: 'two', checkedIngredientIds: ['salt'], targetServings: '8', recipeRevision: 3 });

  const other = await loadCookSession({ ...input, recipeId: 'recipe-b', recipeTitle: 'B' });
  expect(other.session.recipeId).toBe('recipe-b');
  expect((await AsyncStorage.getAllKeys()).filter((key) => key.startsWith('mise.cookSession.v1.'))).toHaveLength(2);
  expect(parseMethodState(JSON.stringify({ version: 1, selectedMethodId: 'removed', methodProgress: { default: { activeStepId: 'gone', checkedIngredientIds: ['bad'] } } }), ['default'], 'default', { default: new Set(['first']) }, { default: new Set(['salt']) })).toMatchObject({ selectedMethodId: 'default', methodProgress: { default: { activeStepId: 'first', checkedIngredientIds: [] } } });
});

it('starts a native cook session, saves step and checklist progress, and scrolls to the selected step', async () => {
  const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => undefined);
  const view = await renderRouter(miseRoutes, { initialUrl: `/recipe/${syntheticRecipe.id}` });
  await view.findByText('Skillet beans');
  await fireEvent.press(view.getByRole('button', { name: 'Start or resume cooking' }));
  await view.findByText('1 / 2');
  const toolbar = view.getByTestId('cook-controls-toolbar');
  expect(StyleSheet.flatten(toolbar.props.style).flexWrap).toBe('nowrap');
  expect(toolbar.props.children.map((child: { props: { testID: string } }) => child.props.testID)).toEqual([
    'cook-ingredients-control', 'cook-previous-control', 'cook-step-counter', 'cook-next-control', 'cook-timers-control',
  ]);
  expect(view.getByRole('button', { name: 'Previous step' }).props.accessibilityState.disabled).toBe(true);
  // Child layout may arrive before the containing group and section measurements.
  await fireEvent(view.getByTestId('cook-step-simmer'), 'layout', { nativeEvent: { layout: { x: 0, y: 280, width: 340, height: 90 } } });
  for (const group of view.getAllByTestId(/^instruction-group-/)) {
    await fireEvent(group, 'layout', { nativeEvent: { layout: { x: 0, y: 340, width: 360, height: 400 } } });
  }
  await fireEvent(view.getByTestId('instructions-section'), 'layout', { nativeEvent: { layout: { x: 0, y: 920, width: 360, height: 800 } } });
  await fireEvent.press(view.getByRole('button', { name: 'Next step' }));
  await view.findByText('2 / 2');
  expect(scrollTo).toHaveBeenCalledWith({ y: 1420, animated: true });
  const stepStorage = JSON.parse((await AsyncStorage.getItem(`mise.cookSession.v1.${encodeURIComponent(syntheticRecipe.id)}`)) || '{}');
  expect(stepStorage.activeStepId).toBe('simmer');
  expect(view.getByRole('button', { name: 'Step 1: Simmer gently.' }).props.accessibilityState.selected).toBe(true);
  await fireEvent.scroll(view.getByTestId('page-scroll-view'), { nativeEvent: { contentOffset: { x: 0, y: 360 }, contentSize: { width: 360, height: 1600 }, layoutMeasurement: { width: 360, height: 800 } } });
  await fireEvent.press(view.getByRole('button', { name: /Return to active step 2 of 2/ }));
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 1420, animated: true });
  await fireEvent.press(view.getByRole('button', { name: /Ingredients 0 of \d+ checked/ }));
  await view.findByText('Ingredient checklist');
  await fireEvent.press(view.getByRole('checkbox', { name: /white beans/ }));
  await fireEvent.press(view.getByRole('button', { name: 'Close checklist' }));
  await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem(`mise.cookSession.v1.${encodeURIComponent(syntheticRecipe.id)}`)) || '{}').checkedIngredientIds).toContain('beans'));
  scrollTo.mockRestore();
});

it('opens session settings from the compact header without enabling screen wake by default', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: `/session/${syntheticRecipe.id}` });
  await view.findByText('1 / 2');
  expect(view.getByRole('button', { name: 'Back to sessions' })).toBeTruthy();
  await fireEvent.press(view.getByRole('button', { name: 'Session settings' }));
  await view.findByText('Session settings');
  expect(view.getByTestId('keep-awake-setting-switch').props.accessibilityState.checked).toBe(false);
  await fireEvent.press(view.getByRole('button', { name: 'Close session settings' }));
  expect(view.queryByText('Session settings')).toBeNull();
});

it('carries the selected detail serving target into a new session', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: `/recipe/${syntheticRecipe.id}` });
  await view.findByText('Skillet beans');
  await fireEvent.press(view.getByRole('button', { name: /Options/ }));
  await fireEvent.changeText(view.getByLabelText('Servings'), '8');
  expect(view.getByLabelText('Servings').props.value).toBe('8');
  await fireEvent.press(view.getByRole('button', { name: 'Start or resume cooking' }));

  expect((await view.findByLabelText('Servings')).props.value).toBe('8');
  const stored = JSON.parse((await AsyncStorage.getItem(sessionKey(syntheticRecipe.id))) || '{}');
  expect(stored.targetServings).toBe('8');
});

it('keeps the saved serving target when starting cooking from recipe detail', async () => {
  await AsyncStorage.setItem(sessionKey(syntheticRecipe.id), JSON.stringify({ version: 1, recipeId: syntheticRecipe.id, recipeRevision: 3, recipeTitle: 'Skillet beans', activeStepId: 'combine', checkedIngredientIds: [], targetServings: '6', selectedMethodId: 'stovetop', updatedAt: new Date().toISOString() }));
  await AsyncStorage.setItem(methodKey(syntheticRecipe.id), JSON.stringify({ version: 1, selectedMethodId: 'stovetop', methodProgress: {} }));
  const view = await renderRouter(miseRoutes, { initialUrl: `/recipe/${syntheticRecipe.id}` });
  await view.findByText('Skillet beans');
  await fireEvent.press(view.getByRole('button', { name: /Options/ }));
  await fireEvent.changeText(view.getByLabelText('Servings'), '8');
  await fireEvent.press(view.getByRole('button', { name: 'Start or resume cooking' }));

  expect((await view.findByLabelText('Servings')).props.value).toBe('6');
});
