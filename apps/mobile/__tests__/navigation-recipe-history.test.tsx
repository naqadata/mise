import { cleanup, fireEvent, renderRouter, testRouter } from 'expo-router/testing-library';
import { miseRoutes } from '../testUtils/navigationHarness';
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
afterEach(async () => { await cleanup(); });
it('returns from the actual Mise recipe route to Library after normal navigation', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: '/' });
  await view.findByText('The recipe library is next');
  await testRouter.push('/recipe/recipe-1');
  await view.findByText('Recipe details are next');
  expect(testRouter.canGoBack()).toBe(true);
  fireEvent.press(view.getByRole('button', { name: 'Back to Mise' }));
  await view.findByText('The recipe library is next');
  expect(view.getPathname()).toBe('/');
});
