import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, renderRouter } from 'expo-router/testing-library';
import { getRecipe } from '../src/cookbook/cookbookApi';
import { listCookSessions } from '../src/cooking/cookSession';
import { miseRoutes } from '../testUtils/navigationHarness';
import { syntheticRecipe } from '../testUtils/cookbookFixtures';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.mocked(getRecipe).mockReset().mockResolvedValue(syntheticRecipe);
});
afterEach(async () => { await cleanup(); });

it('shows and resumes a saved cooking session from the Sessions screen', async () => {
  const id = syntheticRecipe.id;
  await AsyncStorage.setItem(`mise.cookSession.v1.${encodeURIComponent(id)}`, JSON.stringify({ version: 1, recipeId: id, recipeRevision: 3, recipeTitle: 'Skillet beans', activeStepId: 'simmer', checkedIngredientIds: [], targetServings: '4', selectedMethodId: 'stovetop', updatedAt: new Date().toISOString() }));
  await AsyncStorage.setItem(`mise.cookMethods.v1.${encodeURIComponent(id)}`, JSON.stringify({ version: 1, selectedMethodId: 'stovetop', methodProgress: { stovetop: { activeStepId: 'simmer', checkedIngredientIds: [] } } }));
  expect(await listCookSessions()).toHaveLength(1);
  const view = await renderRouter(miseRoutes, { initialUrl: '/sessions' });
  await view.findByTestId(`resume-session-${id}`);
  await fireEvent.press(view.getByTestId(`resume-session-${id}`));
  await view.findByText('Current 2/2');
});
