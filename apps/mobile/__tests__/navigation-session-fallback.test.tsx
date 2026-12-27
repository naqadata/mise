import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, renderRouter, testRouter } from 'expo-router/testing-library';
import { miseRoutes } from '../testUtils/navigationHarness';
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));
afterEach(async () => { await cleanup(); });
beforeEach(async () => { await AsyncStorage.clear(); });
it('falls back from the actual Mise session route to Sessions when no history exists', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: '/session/session-2' });
  await view.findByText('Instructions');
  expect(testRouter.canGoBack()).toBe(false);
  fireEvent.press(view.getByRole('button', { name: 'Back to sessions' }));
  await view.findByText('Cooking sessions');
  expect(view.getPathname()).toBe('/sessions');
});
