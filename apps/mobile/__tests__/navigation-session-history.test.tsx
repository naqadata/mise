import { cleanup, fireEvent, renderRouter, testRouter } from 'expo-router/testing-library';
import { miseRoutes } from '../testUtils/navigationHarness';
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));
afterEach(async () => { await cleanup(); });
it('returns from the actual Mise session route to Sessions after normal navigation', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: '/sessions' });
  await view.findByText('No sessions yet');
  await testRouter.push('/session/session-1');
  await view.findByText('Cooking sessions are next');
  expect(testRouter.canGoBack()).toBe(true);
  fireEvent.press(view.getByRole('button', { name: 'Back to Mise' }));
  await view.findByText('No sessions yet');
  expect(view.getPathname()).toBe('/sessions');
});
