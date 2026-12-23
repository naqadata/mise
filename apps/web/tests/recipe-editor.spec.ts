import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const fixture = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '../../contracts/fixture-synthetic-a.json'), 'utf8'));
const id = '00000000-0000-4000-8000-000000000001';

async function basicRoutes(page: import('@playwright/test').Page) {
  await page.route('**/api/health', route => route.fulfill({ json: { service: 'mise-api', status: 'ok' } }));
  await page.route('**/api/recipes?limit=100', route => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/taxonomy**', route => route.fulfill({ json: { categories: ['main dish'], tags: ['dinner', 'café'] } }));
}

test('creates a structured recipe and retains the draft after server validation failure', async ({ page }) => {
  await basicRoutes(page);
  let posted: typeof fixture | undefined;
  await page.route('**/api/recipes', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: { items: [] } });
    posted = route.request().postDataJSON();
    return route.fulfill({ status: 422, json: { detail: 'Example invalid recipe' } });
  });
  const taxonomyResponse = page.waitForResponse('**/api/taxonomy');
  await page.goto('/?editor=new');
  await taxonomyResponse;
  await page.getByLabel('Title').fill('Synthetic lentil bowl');
  await page.getByLabel('Primary category').fill('Main Dish');
  await expect(page.getByLabel('Primary category')).toHaveValue('Main Dish');
  await page.getByLabel('Tags, separated by commas').fill('Dinner, dinner, Ｃａｆé');
  await page.getByLabel('Ingredient', { exact: true }).fill('Lentils');
  await page.getByLabel('Display text').fill('2 cups lentils');
  await page.getByLabel('Structured quantity').selectOption('exact');
  await page.getByRole('combobox', { name: 'Unit' }).selectOption('cup_us');
  await page.locator('.editor-step textarea').fill('Rinse the lentils.');
  await page.getByLabel('Notes, one per line').fill('A synthetic personal note.');
  await page.getByRole('button', { name: 'Create recipe' }).click();
  await expect(page.getByRole('alert')).toContainText('Example invalid recipe');
  await expect(page.getByLabel('Title')).toHaveValue('Synthetic lentil bowl');
  expect(posted?.recipe.tags).toEqual(['dinner', 'café']);
  expect(posted?.recipe.category).toBe('main dish');
  expect(posted?.recipe.ingredientGroups[0].items[0].measurement).toMatchObject({ quantity: { kind: 'exact', value: { n: 1, d: 1 } }, unit: 'cup_us' });
  expect(posted?.provenance).toEqual({ source: 'manual' });
});

test('updates by stable ID and expected revision while preserving unrelated canonical data', async ({ page }) => {
  await basicRoutes(page);
  let updated: typeof fixture | undefined;
  let condition: string | undefined;
  let saved = false;
  await page.route('**/api/recipes?limit=100', route => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/recipes', route => route.fulfill({ json: { items: [] } }));
  await page.route(`**/api/recipes/${id}`, route => {
    if (route.request().method() === 'GET') return route.fulfill({ status: 200, headers: { etag: saved ? '"8"' : '"7"' }, json: { id, revision: saved ? 8 : 7, payload: saved ? updated : fixture } });
    updated = route.request().postDataJSON(); condition = route.request().headers()['if-match']; saved = true;
    return route.fulfill({ status: 204 });
  });
  await page.goto(`/?editor=${id}`);
  await expect(page.getByRole('heading', { name: 'Edit recipe' })).toBeVisible();
  await page.getByLabel('Title').fill('Corrected synthetic title');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('heading', { name: 'Corrected synthetic title' })).toBeVisible();
  expect(condition).toBe('"7"');
  expect(updated?.provenance).toEqual(fixture.provenance);
  expect(updated?.recipe.ingredientGroups).toEqual(fixture.recipe.ingredientGroups);
  expect(updated?.recipe.category).toEqual(fixture.recipe.category);
});

test('keeps a conflicting draft and offers deliberate latest reload', async ({ page }) => {
  await basicRoutes(page);
  await page.route(`**/api/recipes/${id}`, route => route.request().method() === 'GET'
    ? route.fulfill({ status: 200, headers: { etag: '"7"' }, json: { id, revision: 7, payload: fixture } })
    : route.fulfill({ status: 409, json: { detail: 'conflict' } }));
  await page.goto(`/?editor=${id}`);
  await page.getByLabel('Title').fill('My local draft');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('alert')).toContainText('changed elsewhere');
  await expect(page.getByLabel('Title')).toHaveValue('My local draft');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Reload latest recipe' }).click();
  await expect(page.getByLabel('Title')).toHaveValue(fixture.recipe.title);
});
