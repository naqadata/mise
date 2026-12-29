import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, renderRouter, testRouter } from 'expo-router/testing-library';
import { miseRoutes } from '../testUtils/navigationHarness';
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));
afterEach(async () => { await cleanup(); });
beforeEach(async () => { await AsyncStorage.clear(); });
it('returns from the actual Mise session route to Sessions after normal navigation', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: '/sessions' });
  await view.findByText('No cooking sessions yet');
  await testRouter.push('/recipe/11111111-1111-4111-8111-111111111111');
  await view.findByRole('button', { name: 'Start or resume cooking' });
  await fireEvent.press(view.getByRole('button', { name: 'Start or resume cooking' }));
  await view.findByText('1 / 2');
  await fireEvent.press(view.getByRole('button', { name: 'Back to sessions' }));
  await view.findByText('Resume cooking');
  expect(view.getPathname()).toBe('/sessions');
});
