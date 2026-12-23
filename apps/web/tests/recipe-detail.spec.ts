import { expect, test } from '@playwright/test';

const recipe = {
  title: 'Synthetic Test Supper', description: 'A sanitized browser fixture.', category: 'Dinner', cuisine: 'Test Kitchen',
  yield: { display: '4 portions' }, times: { prep: { display: '15 minutes' } }, tags: ['synthetic', 'weeknight'],
  ingredientGroups: [{ name: 'For the bowl', items: Array.from({ length: 28 }, (_, i) => ({ id: `ingredient-${i}`, name: `Item ${i}`, display: `${i + 1} cups item ${i}` })) }],
  instructionGroups: [{ name: 'Prepare', steps: Array.from({ length: 28 }, (_, i) => ({ id: `step-${i}`, text: `Synthetic instruction ${i + 1}. ${'Mix gently until ready. '.repeat(3)}` })) }],
  notes: [{ kind: 'tip', text: 'Synthetic note, separate from instructions.' }],
};
const record = { id: 'synthetic-recipe-1', revision: 2, payload: { recipe, provenance: { source: 'manual', sourceTitle: 'Synthetic fixture' } } };

async function mockApi(page: import('@playwright/test').Page, missing = false) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => errors.push(request.url()));
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (url.pathname === '/api/recipes') return route.fulfill({ json: { items: [record], limit: 100, offset: 0 } });
    if (url.pathname === `/api/recipes/${record.id}`) return route.fulfill({ status: missing ? 404 : 200, json: missing ? { detail: 'recipe not found' } : record });
    errors.push(`Unexpected API request ${url.pathname}`);
    return route.abort();
  });
  return errors;
}

test('opens recipe, preserves separate mobile tab positions, and returns through browser history', async ({ page }, testInfo) => {
  const errors = await mockApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: /Synthetic Test Supper/ }).click();
  await expect(page.getByRole('heading', { name: 'Synthetic Test Supper' })).toBeVisible();
  await expect(page.getByText('Synthetic note, separate from instructions.')).toBeVisible();
  await expect(page.getByText('Synthetic fixture')).toBeHidden();
  await page.getByText('Source details').click();
  await expect(page.getByText('Synthetic fixture')).toBeVisible();

  const ingredients = page.locator('.detail-ingredients .detail-mobile-panel');
  const instructions = page.locator('.detail-instructions .detail-mobile-panel');
  await ingredients.evaluate(el => { el.scrollTop = 240; });
  await page.getByRole('tab', { name: 'Instructions' }).click();
  await expect(instructions).toBeVisible();
  await instructions.evaluate(el => { el.scrollTop = 330; });
  await page.getByRole('tab', { name: 'Ingredients' }).click();
  await expect.poll(() => ingredients.evaluate(el => el.scrollTop)).toBe(240);
  await page.getByRole('tab', { name: 'Instructions' }).click();
  await expect.poll(() => instructions.evaluate(el => el.scrollTop)).toBe(330);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('recipe-detail-mobile.png') });
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Cookbook', level: 1 })).toBeVisible();
  expect(errors).toEqual([]);
});

test('opens a direct recipe link on desktop and presents missing recipe recovery', async ({ page }) => {
  const errors = await mockApi(page, true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?recipe=${record.id}`);
  await expect(page.getByRole('heading', { name: 'Recipe unavailable' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Back to cookbook' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('print view includes grouped ingredients and instructions regardless of selected mobile tab', async ({ page }, testInfo) => {
  const errors = await mockApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/?recipe=${record.id}`);
  await page.getByRole('tab', { name: 'Instructions' }).click();
  await page.emulateMedia({ media: 'print' });
  const ingredients = page.locator('.detail-ingredients');
  const instructions = page.locator('.detail-instructions');
  await expect(ingredients).toBeVisible();
  await expect(instructions).toBeVisible();
  await expect(ingredients.getByRole('heading', { name: 'Ingredients' })).toBeVisible();
  await expect(instructions.getByRole('heading', { name: 'Instructions' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit recipe' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Print recipe' })).toBeHidden();
  await expect(page.getByText('Item 27', { exact: false })).toBeVisible();
  await expect(page.getByText('Synthetic instruction 28', { exact: false })).toBeVisible();
  expect(await ingredients.locator('.detail-mobile-panel').evaluate(el => getComputedStyle(el).overflow)).toBe('visible');
  await page.screenshot({ path: testInfo.outputPath('recipe-print-mobile.png'), fullPage: true });
  const pdf = await page.pdf({ format: 'A4', printBackground: true });
  expect(pdf.byteLength).toBeGreaterThan(1000);
  expect(errors).toEqual([]);
});
