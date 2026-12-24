import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const source = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '../../contracts/fixture-synthetic-a.json'), 'utf8'));
const recipes = [
  { id: 'soup', payload: { recipe: { ...source.recipe, title: 'Garden soup', category: 'Dinner', tags: ['weeknight'], description: 'A bright vegetable soup.' } } },
  { id: 'bread', payload: { recipe: { ...source.recipe, title: 'Morning bread', category: 'Breakfast', tags: ['baking'], description: 'A simple loaf.' } } },
  { id: 'stew', payload: { recipe: { ...source.recipe, title: 'Bean stew', category: 'Dinner', tags: ['weeknight'], description: 'A slow cooked meal.' } } },
  { id: 'no-description', payload: { recipe: { ...source.recipe, title: 'Quick beans', category: '  ＤＩＮＮＥＲ   ', tags: ['quick'] } } },
  { id: 'apple-cake', payload: { recipe: { ...source.recipe, title: 'Apple cake', category: 'Straße' } } },
  { id: 'berry-cake', payload: { recipe: { ...source.recipe, title: 'Berry cake', category: 'STRASSE' } } },
];
const categoryIdentities = { soup: 'dinner', bread: 'breakfast', stew: 'dinner', 'no-description': 'dinner', 'apple-cake': 'strasse', 'berry-cake': 'strasse' };

async function mockLibrary(page: Page, items = recipes) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const result = (criteria: Record<string, unknown>) => {
    const query = String(criteria.query || '').toLocaleLowerCase();
    const category = String(criteria.category || '');
    const tag = String(criteria.tag || '');
    const favoriteIds = criteria.favorite_ids as string[] || [];
    const matches = items.filter(item => {
      const recipe = item.payload.recipe;
      return (!query || `${recipe.title} ${recipe.description || ''} ${recipe.category || ''}`.toLocaleLowerCase().includes(query))
        && (!category || categoryIdentities[item.id as keyof typeof categoryIdentities] === category)
        && (!tag || recipe.tags?.includes(tag))
        && (!criteria.favorites_only || favoriteIds.includes(item.id));
    });
    return { items: matches.slice(Number(criteria.offset || 0), Number(criteria.offset || 0) + Number(criteria.limit || 100)), categoryIdentities, total: matches.length, allTotal: items.length,
      categories: [{ identity: 'breakfast', label: 'Breakfast', count: 1 }, { identity: 'dinner', label: 'Dinner', count: 3 }, { identity: 'strasse', label: 'Straße', count: 2 }],
      tags: [{ identity: 'baking', label: 'baking', count: 1 }, { identity: 'quick', label: 'quick', count: 1 }, { identity: 'weeknight', label: 'weeknight', count: 2 }] };
  };
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (url.pathname === '/api/recipes/search') return route.fulfill({ json: result(route.request().postDataJSON()) });
    errors.push(`Unexpected request: ${url.pathname}`);
    return route.abort();
  });
  return errors;
}

test('grid and compact list render recipes and persist the chosen view', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors = await mockLibrary(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Garden soup/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Dinner 3' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Straße 2' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Quick beans/ })).toContainText('Dinner');
  await page.screenshot({ path: testInfo.outputPath('library-grid-desktop.png'), fullPage: true });
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await expect(page.locator('.recipe-library')).toHaveClass(/recipe-library-list/);
  expect(await page.locator('.recipe-card-link').evaluateAll(links => links.map(link => getComputedStyle(link).gridColumnStart))).toEqual(['4', '4', '4', '4', '4', '4']);
  await page.screenshot({ path: testInfo.outputPath('library-list-desktop.png'), fullPage: true });
  await page.reload();
  await expect(page.locator('.recipe-library')).toHaveClass(/recipe-library-list/);
  expect(await page.evaluate(() => localStorage.getItem('mise.libraryView'))).toBe('list');
  expect(errors).toEqual([]);
});

test('category shortcuts filter recipes and the categories page opens the same selection on mobile', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = await mockLibrary(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Dinner 3' }).click();
  await expect(page.getByRole('button', { name: /Garden soup/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Morning bread/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Quick beans/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Apple cake/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'List', exact: true }).click();
  expect(await page.locator('.recipe-card-link').evaluateAll(links => links.map(link => `${getComputedStyle(link).gridColumnStart}:${getComputedStyle(link).gridRowStart}`))).toEqual(['2:1', '2:1', '2:1']);
  await page.screenshot({ path: testInfo.outputPath('library-list-mobile-mixed-descriptions.png'), fullPage: true });
  await page.getByRole('button', { name: 'Categories' }).click();
  await expect(page.getByRole('button', { name: /Breakfast 1 recipes/ })).toBeVisible();
  await page.getByRole('button', { name: /Breakfast 1 recipes/ }).click();
  await expect(page.getByRole('button', { name: /Morning bread/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Garden soup/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Straße 2' }).click();
  await expect(page.getByRole('button', { name: /Apple cake/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Berry cake/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Morning bread/ })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('library-category-mobile.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('search filters combine normalized categories, tags and favorite IDs', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mise.favoriteIds', JSON.stringify(['soup'])));
  await mockLibrary(page);
  await page.goto('/');
  await page.getByLabel('Category', { exact: true }).selectOption('dinner');
  await page.getByLabel('Tag', { exact: true }).selectOption('weeknight');
  await page.getByLabel('Favorites only').check();
  await page.getByRole('searchbox', { name: 'Search your recipes' }).fill('Garden');
  await expect(page.getByRole('button', { name: /Garden soup/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Bean stew/ })).toHaveCount(0);
  await expect(page.getByText('1 of 1 recipe')).toBeVisible();
  await expect(page.getByRole('button', { name: 'All recipes 6' })).toBeVisible();
});

test('filter controls retain focus during refresh and support successive changes', async ({ page }) => {
  await mockLibrary(page);
  await page.route('**/api/recipes/search', async route => {
    await page.waitForTimeout(350);
    await route.fallback();
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Garden soup/ })).toBeVisible();
  const maxMinutes = page.getByLabel('Maximum total minutes');
  await maxMinutes.focus();
  await maxMinutes.fill('30');
  await expect(page.getByRole('status').filter({ hasText: 'Loading your recipes' })).toBeVisible();
  await expect(maxMinutes).toBeFocused();
  await maxMinutes.fill('45');
  await expect(maxMinutes).toBeFocused();
  await page.getByLabel('Sort recipes', { exact: true }).selectOption('time');
  await page.getByLabel('Category', { exact: true }).selectOption('dinner');
  await expect(page.getByRole('button', { name: /Garden soup/ })).toBeVisible();
  await expect(page.getByLabel('Maximum total minutes')).toHaveValue('45');
});

test('a stale Load more response cannot append results after search criteria change', async ({ page }) => {
  const many = Array.from({ length: 101 }, (_, index) => ({
    id: `result-${String(index).padStart(3, '0')}`,
    payload: { recipe: { ...source.recipe, title: `Synthetic result ${String(index).padStart(3, '0')}`, category: 'Dinner' } },
  }));
  let releaseStale!: () => void;
  const staleResponse = new Promise<void>(resolve => { releaseStale = resolve; });
  await page.route('**/api/health', route => route.fulfill({ json: { service: 'mise-api', status: 'ok' } }));
  await page.route('**/api/recipes/search', async route => {
    const criteria = route.request().postDataJSON();
    if (criteria.offset === 100) {
      await staleResponse;
      return route.fulfill({ json: { items: [many[100]], categoryIdentities: {}, total: 101, allTotal: 101, categories: [], tags: [] } });
    }
    if (criteria.query) return route.fulfill({ json: { items: [{ id: 'target', payload: { recipe: { ...source.recipe, title: 'Target result', category: 'Dinner' } } }], categoryIdentities: {}, total: 1, allTotal: 101, categories: [], tags: [] } });
    return route.fulfill({ json: { items: many.slice(0, 100), categoryIdentities: {}, total: 101, allTotal: 101, categories: [{ identity: 'dinner', label: 'Dinner', count: 101 }], tags: [] } });
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Synthetic result 000/ })).toBeVisible();
  const pendingLoadMore = page.waitForRequest(request => request.url().includes('/api/recipes/search') && request.postDataJSON()?.offset === 100);
  await page.getByRole('button', { name: 'Load more recipes' }).click();
  await pendingLoadMore;
  await page.getByRole('searchbox', { name: 'Search your recipes' }).fill('target');
  await expect(page.getByRole('button', { name: /Target result/ })).toBeVisible();
  releaseStale();
  await expect(page.getByRole('button', { name: /Synthetic result 100/ })).toHaveCount(0);
  await expect(page.getByText('1 of 1 recipe')).toBeVisible();
});

test('a stale Load more error cannot replace a newer search result', async ({ page }) => {
  const many = Array.from({ length: 101 }, (_, index) => ({
    id: `error-result-${String(index).padStart(3, '0')}`,
    payload: { recipe: { ...source.recipe, title: `Synthetic result ${String(index).padStart(3, '0')}`, category: 'Dinner' } },
  }));
  let releaseStale!: () => void;
  const staleResponse = new Promise<void>(resolve => { releaseStale = resolve; });
  await page.route('**/api/health', route => route.fulfill({ json: { service: 'mise-api', status: 'ok' } }));
  await page.route('**/api/recipes/search', async route => {
    const criteria = route.request().postDataJSON();
    if (criteria.offset === 100) {
      await staleResponse;
      return route.fulfill({ status: 503, json: { detail: 'stale request failed' } });
    }
    if (criteria.query) return route.fulfill({ json: { items: [{ id: 'target', payload: { recipe: { ...source.recipe, title: 'Target result', category: 'Dinner' } } }], categoryIdentities: {}, total: 1, allTotal: 101, categories: [], tags: [] } });
    return route.fulfill({ json: { items: many.slice(0, 100), categoryIdentities: {}, total: 101, allTotal: 101, categories: [{ identity: 'dinner', label: 'Dinner', count: 101 }], tags: [] } });
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Synthetic result 000/ })).toBeVisible();
  const pendingLoadMore = page.waitForRequest(request => request.url().includes('/api/recipes/search') && request.postDataJSON()?.offset === 100);
  await page.getByRole('button', { name: 'Load more recipes' }).click();
  await pendingLoadMore;
  await page.getByRole('searchbox', { name: 'Search your recipes' }).fill('target');
  await expect(page.getByRole('button', { name: /Target result/ })).toBeVisible();
  const staleFinished = page.waitForResponse(response => response.url().includes('/api/recipes/search') && response.request().postDataJSON()?.offset === 100);
  releaseStale();
  await staleFinished;
  await expect(page.getByRole('button', { name: /Target result/ })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('library distinguishes first-run, no-match, loading, and API failure states', async ({ page }) => {
  await page.route('**/api/health', route => route.fulfill({ json: { service: 'mise-api', status: 'ok' } }));
  let finishRecipes!: () => void;
  const waitForRecipes = new Promise<void>(resolve => { finishRecipes = resolve; });
  await page.route('**/api/recipes/search', async route => {
    await waitForRecipes;
    await route.fulfill({ json: { items: [], categoryIdentities: {}, total: 0, allTotal: 0, categories: [], tags: [] } });
  });
  await page.goto('/');
  await expect(page.getByRole('status').filter({ hasText: 'Loading your recipes' })).toBeVisible();
  finishRecipes();
  await expect(page.getByRole('heading', { name: 'Your cookbook is ready' })).toBeVisible();

  await page.unroute('**/api/recipes/search');
  await page.route('**/api/recipes/search', route => {
    const criteria = route.request().postDataJSON();
    const items = String(criteria.query || '').toLowerCase().includes('does not exist') ? [] : recipes;
    return route.fulfill({ json: { items, categoryIdentities, total: items.length, allTotal: recipes.length, categories: [], tags: [] } });
  });
  await page.reload();
  await page.getByRole('searchbox', { name: 'Search your recipes' }).fill('does not exist');
  await expect(page.getByRole('heading', { name: 'No recipes match' })).toBeVisible();

  await page.unroute('**/api/recipes/search');
  await page.route('**/api/recipes/search', route => route.fulfill({ status: 503, json: { detail: 'unavailable' } }));
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('could not be loaded');
});
