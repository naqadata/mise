import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, renderRouter } from 'expo-router/testing-library';
import { Alert } from 'react-native';
import { getRecipe } from '../src/cookbook/cookbookApi';
import { miseRoutes } from '../testUtils/navigationHarness';
import { syntheticRecipe } from '../testUtils/cookbookFixtures';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.mocked(getRecipe).mockReset().mockResolvedValue(syntheticRecipe);
});
afterEach(async () => { await cleanup(); jest.restoreAllMocks(); });

it('requires method-switch confirmation and carries shared ingredient checks between methods', async () => {
  jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
    buttons?.find((button) => button.text === 'Switch method')?.onPress?.();
  });
  const view = await renderRouter(miseRoutes, { initialUrl: `/recipe/${syntheticRecipe.id}` });
  await view.findByText('Skillet beans');
  await fireEvent.press(view.getByRole('button', { name: 'Start or resume cooking' }));
  await view.findByText('Current 1/2');
  await fireEvent.press(view.getByRole('button', { name: 'Open ingredient checklist' }));
  await fireEvent.press(view.getByRole('checkbox', { name: /white beans/ }));
  await fireEvent.press(view.getByRole('button', { name: 'Close checklist' }));
  await fireEvent.press(view.getByRole('radio', { name: 'Oven' }));
  expect(Alert.alert).toHaveBeenCalledWith('Switch cooking method?', expect.stringContaining('Oven'), expect.any(Array));
  const stored = JSON.parse((await AsyncStorage.getItem(`mise.cookMethods.v1.${encodeURIComponent(syntheticRecipe.id)}`)) || '{}');
  expect(stored.selectedMethodId).toBe('oven');
  expect(stored.methodProgress.oven.checkedIngredientIds).toContain('beans');
  expect(view.getByRole('radio', { name: 'Oven' }).props.accessibilityState.checked).toBe(true);
});
