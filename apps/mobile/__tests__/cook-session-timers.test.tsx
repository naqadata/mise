import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, renderRouter } from 'expo-router/testing-library';
import { getRecipe } from '../src/cookbook/cookbookApi';
import { miseRoutes } from '../testUtils/navigationHarness';
import { syntheticRecipe } from '../testUtils/cookbookFixtures';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));

beforeEach(async () => { await AsyncStorage.clear(); jest.mocked(getRecipe).mockReset().mockResolvedValue(syntheticRecipe); });
afterEach(async () => { await cleanup(); });

it('exposes method-projected timer suggestions with their associated step', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: `/session/${syntheticRecipe.id}` });
  await view.findByText('Current 1/2');
  await fireEvent.press(view.getByRole('button', { name: 'Open timer suggestions' }));
  await view.findByText('Step timers');
  expect(view.getByText('Check beans')).toBeTruthy();
  expect(view.getByText(/10 min.*Simmer gently/)).toBeTruthy();
});
