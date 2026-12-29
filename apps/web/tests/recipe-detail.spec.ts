import { expect, test } from '@playwright/test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readFile } from 'node:fs/promises';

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
    if (url.pathname === '/api/recipes/search') return route.fulfill({ json: { items: [record], categoryIdentities: { [record.id]: 'dinner' }, total: 1, allTotal: 1, categories: [{ identity: 'dinner', label: 'Dinner', count: 1 }], tags: [] } });
    if (url.pathname === `/api/recipes/${record.id}`) return route.fulfill({ status: missing ? 404 : 200, json: missing ? { detail: 'recipe not found' } : record });
    errors.push(`Unexpected API request ${url.pathname}`);
    return route.abort();
  });
  return errors;
}

test('mobile recipe sections scroll with the page and preserve reading position across tabs', async ({ page }, testInfo) => {
  const errors = await mockApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: /Synthetic Test Supper/ }).click();
  await expect(page.getByRole('heading', { name: 'Synthetic Test Supper' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Recipe actions' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Back to cookbook' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add favorite' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit recipe' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start or resume cooking' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start cooking' })).toBeHidden();
  const options = page.locator('.detail-options');
  await expect(options.getByRole('button', { name: /Options/ })).toHaveAttribute('aria-expanded', 'false');
  await expect(options.getByLabel('Servings')).toBeHidden();
  await options.getByRole('button', { name: /Options/ }).click();
  await expect(options.getByLabel('Measurements')).toBeVisible();
  if (await options.getByLabel('Cooking method').count()) await expect(options.getByLabel('Cooking method')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('recipe-detail-mobile-header.png') });
  await page.setViewportSize({ width: 320, height: 740 });
  const toolbar = await page.getByRole('navigation', { name: 'Recipe actions' }).boundingBox();
  const toolbarControls = await page.locator('.detail-mobile-toolbar > *').evaluateAll(elements => elements.map(element => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, right: rect.right, width: rect.width };
  }));
  expect(toolbar).not.toBeNull();
  expect(toolbarControls).toHaveLength(2);
  expect(toolbarControls.every(control => control.left >= 0 && control.right <= 320 && control.width >= 44)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('recipe-detail-320px-header.png') });
  await page.getByRole('button', { name: 'Start or resume cooking' }).click();
  await expect(page.getByRole('button', { name: 'Exit cooking' })).toBeVisible();
  await page.getByRole('button', { name: 'Exit cooking' }).click();
  await expect(page.getByRole('navigation', { name: 'Recipe actions' })).toBeVisible();
  const tabWidths = await page.getByRole('tab').evaluateAll(tabs => tabs.map(tab => tab.getBoundingClientRect().width));
  expect(tabWidths).toHaveLength(2);
  expect(Math.abs(tabWidths[0] - tabWidths[1])).toBeLessThan(1);
  await page.locator('summary[aria-label="More recipe actions"]').click();
  await expect(page.getByRole('link', { name: 'Export JSON' })).toBeVisible();
  await page.locator('summary[aria-label="More recipe actions"]').click();
  await expect(page.getByText('Synthetic note, separate from instructions.')).toBeVisible();
  await expect(page.getByText('Synthetic fixture')).toBeHidden();
  await page.getByText('Source details').click();
  await expect(page.getByText('Synthetic fixture')).toBeVisible();

  const ingredients = page.locator('.detail-ingredients .detail-mobile-panel');
  const instructions = page.locator('.detail-instructions .detail-mobile-panel');
  expect(await ingredients.evaluate(el => getComputedStyle(el).overflow)).toBe('visible');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.mouse.move(190, 420);
  await page.mouse.wheel(0, 420);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await page.evaluate(() => {
    const tabs = document.querySelector<HTMLElement>('.detail-mobile-tabs');
    if (tabs) window.scrollTo(0, tabs.getBoundingClientRect().top + window.scrollY);
  });
  const readingPosition = await page.evaluate(() => window.scrollY);
  await page.getByRole('tab', { name: 'Instructions' }).click({ force: true });
  await expect(instructions).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(readingPosition);
  expect(await instructions.evaluate(el => getComputedStyle(el).overflow)).toBe('visible');
  await page.mouse.move(190, 420);
  await page.mouse.wheel(0, 420);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(readingPosition);
  const instructionPosition = await page.evaluate(() => window.scrollY);
  await page.getByRole('tab', { name: 'Ingredients' }).click({ force: true });
  expect(await page.evaluate(() => window.scrollY)).toBe(instructionPosition);
  await page.getByRole('tab', { name: 'Instructions' }).click({ force: true });
  expect(await page.evaluate(() => window.scrollY)).toBe(instructionPosition);
  const horizontalLayout = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    viewportWidth: innerWidth,
    overflowing: [...document.querySelectorAll<HTMLElement>('*')].map(element => ({
      element: element.tagName.toLowerCase(),
      className: element.className.toString(),
      right: Math.round(element.getBoundingClientRect().right),
      width: Math.round(element.getBoundingClientRect().width),
    })).filter(item => item.right > innerWidth + 1).slice(0, 8),
  }));
  expect(horizontalLayout.scrollWidth, JSON.stringify(horizontalLayout)).toBeLessThanOrEqual(horizontalLayout.viewportWidth);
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

test('wide desktop recipe detail keeps simultaneous reading and management actions', async ({ page }) => {
  await mockApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?recipe=${record.id}`);
  await expect(page.getByRole('heading', { name: 'Synthetic Test Supper' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Print recipe' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit recipe' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Duplicate' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete recipe' })).toBeVisible();
  const columns = await page.locator('.recipe-detail-columns').evaluate(element => getComputedStyle(element).gridTemplateColumns);
  expect(columns.split(' ')).toHaveLength(2);
});

test('reader shows selected-method equipment and persists the selection across reload', async ({ page }) => {
  const payload = JSON.parse(await readFile(new URL('../../../contracts/fixture-v3-synthetic.json', import.meta.url), 'utf8'));
  const id = 'synthetic-v3-reader-selection';
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === `/api/recipes/${id}`) return route.fulfill({ json: { id, revision: 1, payload } });
    return route.abort();
  });
  await page.goto(`/?recipe=${id}`);
  const equipment = page.getByRole('heading', { name: 'Equipment' }).locator('..');
  await expect(equipment).toContainText('convection oven');
  await expect(equipment).not.toContainText('smoker box');
  await page.getByLabel('Cooking method').selectOption('smoked');
  await expect(equipment).toContainText('smoker box');
  await expect(equipment).toContainText('gas grill');
  await expect(equipment).not.toContainText('convection oven');
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null'), `mise.cookMethods.v1.${encodeURIComponent(id)}`);
  expect(saved.selectedMethodId).toBe('smoked');
  await page.reload();
  await expect(page.getByLabel('Cooking method')).toHaveValue('smoked');
  await expect(page.getByRole('heading', { name: 'Equipment' }).locator('..')).toContainText('smoker box');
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
  for (const format of ['A4', 'Letter'] as const) {
    const pdf = await page.pdf({ format, printBackground: true });
    const document = await getDocument({ data: new Uint8Array(pdf), useSystemFonts: true }).promise;
    expect(document.numPages).toBeGreaterThan(1);
    const pageText: string[] = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const pdfPage = await document.getPage(pageNumber);
      const content = await pdfPage.getTextContent();
      pageText.push(content.items.map(item => 'str' in item ? item.str : '').join(' '));
    }
    const normalize = (value: string) => value.replace(/\s+/g, '').toLocaleLowerCase();
    const text = normalize(pageText.join(' '));
    for (const expected of ['Ingredients', 'Instructions', 'For the bowl', 'Item 0', 'Item 27', 'Prepare', 'Synthetic instruction 1', 'Synthetic instruction 28', 'Synthetic note, separate from instructions.']) expect(text).toContain(normalize(expected));
    for (const control of ['Edit recipe', 'Print recipe', 'Delete recipe', 'Export JSON']) expect(text).not.toContain(normalize(control));
    expect(pageText.some(value => normalize(value).includes(normalize('Synthetic instruction 28')))).toBe(true);
  }
  expect(errors).toEqual([]);
});

test('overflow overlays content, dismisses, and preserves the delete confirmation', async ({ page }, testInfo) => {
  const errors = await mockApi(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: /Synthetic Test Supper/ }).click();
  const more = page.locator('summary[aria-label="More recipe actions"]');
  const menu = page.locator('.detail-overflow-menu');
  const tabs = page.locator('.detail-mobile-tabs');
  const before = await tabs.boundingBox();
  await more.click();
  const trigger = await more.boundingBox();
  const popup = await menu.boundingBox();
  expect(trigger && popup && before).toBeTruthy();
  expect(Math.abs((popup!.x + popup!.width) - (trigger!.x + trigger!.width))).toBeLessThan(2);
  expect(popup!.y).toBeGreaterThanOrEqual(trigger!.y + trigger!.height);
  expect(await tabs.boundingBox()).toEqual(before);
  await page.screenshot({ path: testInfo.outputPath('overflow-light.png') });
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('button', { name: 'Print recipe' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();
  await more.click();
  await page.mouse.click(5, 300);
  await expect(menu).toBeHidden();
  await more.click();
  await menu.getByRole('button', { name: 'Delete recipe' }).click();
  await expect(menu).toBeHidden();
  await expect(page.getByRole('dialog')).toContainText('Delete Synthetic Test Supper?');
  await page.getByRole('button', { name: 'Cancel' }).click();
  expect(errors).toEqual([]);
});

for (const width of [320, 700]) for (const theme of ['light', 'dark'] as const) {
  test(`overflow remains anchored at ${width}px in ${theme}`, async ({ page }, testInfo) => {
    const errors = await mockApi(page);
    await page.setViewportSize({ width, height: 740 });
    await page.goto('/');
    await page.getByRole('combobox', { name: 'Theme' }).selectOption(theme);
    await page.getByRole('button', { name: /Synthetic Test Supper/ }).click();
    const more = page.locator('summary[aria-label="More recipe actions"]');
    await expect(more).toBeVisible();
    await more.click();
    const trigger = (await more.boundingBox())!;
    const popup = (await page.locator('.detail-overflow-menu').boundingBox())!;
    expect(popup.x).toBeGreaterThanOrEqual(0);
    expect(popup.x + popup.width).toBeLessThanOrEqual(width);
    expect(Math.abs(popup.x + popup.width - trigger.x - trigger.width)).toBeLessThan(2);
    await page.screenshot({ path: testInfo.outputPath(`overflow-${width}-${theme}.png`) });
    await more.click();
    expect(errors).toEqual([]);
  });
}
