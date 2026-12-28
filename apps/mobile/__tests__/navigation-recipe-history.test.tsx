import { cleanup, fireEvent, renderRouter, testRouter } from 'expo-router/testing-library';
import { miseRoutes } from '../testUtils/navigationHarness';
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));
afterEach(async () => { await cleanup(); });
it('returns from the actual Mise recipe route to Library after normal navigation', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: '/' });
  await view.findByRole('button', { name: 'Search' });
  await testRouter.push('/recipe/recipe-1');
  await view.findByText('Skillet beans');
  expect(testRouter.canGoBack()).toBe(true);
  fireEvent.press(view.getByRole('button', { name: 'Back to cookbook' }));
  await view.findByRole('button', { name: 'Search' });
  expect(view.getPathname()).toBe('/');
});
