import { cleanup, fireEvent, renderRouter, testRouter } from 'expo-router/testing-library';
import { miseRoutes } from '../testUtils/navigationHarness';
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));
afterEach(async () => { await cleanup(); });
it('falls back from the actual Mise recipe route to Library when no history exists', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: '/recipe/recipe-2' });
  await view.findByText('Skillet beans');
  expect(testRouter.canGoBack()).toBe(false);
  fireEvent.press(view.getByRole('button', { name: 'Back to cookbook' }));
  await view.findByRole('button', { name: 'Search' });
  expect(view.getPathname()).toBe('/');
});
