import { syntheticRecipe, syntheticSearchResult } from './cookbookFixtures';

export const checkCookbookHealth = jest.fn(async () => ({ status: 'ok', service: 'synthetic cookbook' }));
export const searchRecipes = jest.fn(async () => syntheticSearchResult);
export const getRecipe = jest.fn(async () => syntheticRecipe);
export const deleteRecipe = jest.fn(async () => undefined);
