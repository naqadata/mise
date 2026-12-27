import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, renderRouter } from 'expo-router/testing-library';
import { getRecipe } from '../src/cookbook/cookbookApi';
import * as KeepAwake from 'expo-keep-awake';
import { AppState } from 'react-native';
import { miseRoutes } from '../testUtils/navigationHarness';
import { syntheticRecipe } from '../testUtils/cookbookFixtures';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));

const appStateDescriptor = Object.getOwnPropertyDescriptor(AppState, 'currentState');

beforeEach(async () => { await AsyncStorage.clear(); jest.mocked(getRecipe).mockReset().mockResolvedValue(syntheticRecipe); });
afterEach(async () => { await cleanup(); if (appStateDescriptor) Object.defineProperty(AppState, 'currentState', appStateDescriptor); });

it('exposes method-projected timer suggestions with their associated step', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: `/session/${syntheticRecipe.id}` });
  await view.findByText('1 / 2');
  await fireEvent.press(view.getByRole('button', { name: /^Timers/ }));
  await view.findByText('Step timers');
  expect(view.getByText('Check beans')).toBeTruthy();
  expect(view.getByText(/10 min.*Simmer gently/)).toBeTruthy();
  await fireEvent.press(view.getByRole('button', { name: 'Start Check beans timer' }));
  await view.findByText('Check beans');
  expect(view.getByText(/Simmer gently/)).toBeTruthy();
});

it('keeps the screen awake only after the cook-mode control is enabled', async () => {
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
  const view = await renderRouter(miseRoutes, { initialUrl: `/session/${syntheticRecipe.id}` });
  await view.findByText('1 / 2');
  expect(KeepAwake.activateKeepAwakeAsync).not.toHaveBeenCalled();

  await fireEvent.press(view.getByRole('button', { name: 'Session settings' }));
  await view.findByText('Session settings');
  await fireEvent.press(view.getByTestId('keep-awake-setting-switch'));
  expect(KeepAwake.activateKeepAwakeAsync).toHaveBeenCalledWith('mise-cook-mode');
  expect(view.getByText('Screen awake')).toBeTruthy();

  await fireEvent.press(view.getByTestId('keep-awake-setting-switch'));
  expect(KeepAwake.deactivateKeepAwake).toHaveBeenCalledWith('mise-cook-mode');
});
