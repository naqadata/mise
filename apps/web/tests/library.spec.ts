import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const source = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '../../contracts/fixture-synthetic-a.json'), 'utf8'));
const recipes = [
  { id: 'soup', payload: { recipe: { ...source.recipe, title: 'Garden soup', category: 'Dinner', description: 'A bright vegetable soup.' } } },
  { id: 'bread', payload: { recipe: { ...source.recipe, title: 'Morning bread', category: 'Breakfast', description: 'A simple loaf.' } } },
  { id: 'stew', payload: { recipe: { ...source.recipe, title: 'Bean stew', category: 'Dinner', description: 'A slow cooked meal.' } } },
  { id: 'no-description', payload: { recipe: { ...source.recipe, title: 'Quick beans', category: '  ＤＩＮＮＥＲ   ' } } },
  { id: 'apple-cake', payload: { recipe: { ...source.recipe, title: 'Apple cake', category: 'Straße' } } },
  { id: 'berry-cake', payload: { recipe: { ...source.recipe, title: 'Berry cake', category: 'STRASSE' } } },
];
const categoryIdentities = { soup: 'dinner', bread: 'breakfast', stew: 'dinner', 'no-description': 'dinner', 'apple-cake': 'strasse', 'berry-cake': 'strasse' };

async function mockLibrary(page: Page, items = recipes) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (url.pathname === '/api/recipes') return route.fulfill({ json: { items, categoryIdentities } });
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

test('library distinguishes first-run, no-match, loading, and API failure states', async ({ page }) => {
  await page.route('**/api/health', route => route.fulfill({ json: { service: 'mise-api', status: 'ok' } }));
  let finishRecipes!: () => void;
  await page.route('**/api/recipes?limit=100', async route => new Promise<void>(resolve => {
    finishRecipes = () => { void route.fulfill({ json: { items: [] } }).then(resolve); };
  }));
  await page.goto('/');
  await expect(page.getByRole('status').filter({ hasText: 'Loading your recipes' })).toBeVisible();
  finishRecipes();
  await expect(page.getByRole('heading', { name: 'Your cookbook is ready' })).toBeVisible();

  await page.unroute('**/api/recipes?limit=100');
  await page.route('**/api/recipes?limit=100', route => route.fulfill({ json: { items: recipes } }));
  await page.reload();
  await page.getByRole('searchbox', { name: 'Search your recipes' }).fill('does not exist');
  await expect(page.getByRole('heading', { name: 'No recipes match' })).toBeVisible();

  await page.unroute('**/api/recipes?limit=100');
  await page.route('**/api/recipes?limit=100', route => route.fulfill({ status: 503, json: { detail: 'unavailable' } }));
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('could not be loaded');
});
