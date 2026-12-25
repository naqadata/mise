import { expect, test } from '@playwright/test';

const recipeId = 'synthetic-cook-mode-recipe';
const recipe = {
  title: 'Synthetic Long Cook',
  description: 'A sanitized recipe for responsive cooking mode checks.',
  category: 'Dinner', cuisine: 'Test Kitchen', tags: ['synthetic', 'weeknight'],
  yield: { display: '4 portions', measurement: { quantity: { kind: 'exact', value: { n: 4, d: 1 } }, unit: 'portion', approximate: false } },
  ingredientGroups: [
    { name: 'Sauce', items: [
      { id: 'flour', name: 'flour', display: '1 cup flour', measurement: { quantity: { kind: 'exact', value: { n: 1, d: 1 } }, unit: 'cup_us', approximate: false } },
      ...Array.from({ length: 23 }, (_, index) => ({ id: `sauce-${index}`, name: `Sauce ingredient ${index + 1}`, display: `${index + 1} synthetic measure` })),
    ] },
    { name: 'Finish', items: [{ id: 'herbs', name: 'herbs', display: 'A few synthetic herbs', optional: true, preparation: 'chopped' }] },
  ],
  instructionGroups: [
    { name: 'Prepare', steps: Array.from({ length: 12 }, (_, index) => ({
      id: `prepare-${index + 1}`,
      text: index === 0 ? 'Add ½ cup flour and 1 tbsp oil.' : `Synthetic step ${index + 1}. ${'Mix gently until ready. '.repeat(3)}`,
      ...(index === 0 ? { content: [
        { kind: 'text', text: 'Add ' },
        { kind: 'ingredient_quantity', id: 'flour-half', ingredientId: 'flour', original: '½ cup flour', quantity: { kind: 'fraction', value: { n: 1, d: 2 } } },
        { kind: 'text', text: ' and 1 tbsp oil.' },
      ] } : {}),
      ...(index === 0 ? { duration: { display: '5 minutes' }, temperatures: [{ display: '350°F' }], timerSuggestions: [{ id: 'suggestion-1', label: 'Mix', seconds: 300 }] } : {}),
    })) },
    { name: 'Finish', steps: Array.from({ length: 8 }, (_, index) => ({ id: `finish-${index + 1}`, text: `Synthetic finishing step ${index + 1}. ${'Continue gently. '.repeat(3)}` })) },
  ],
  equipment: ['small synthetic saucepan'],
  times: { prep: { display: '15 minutes' } },
  notes: [{ kind: 'tip', text: 'A synthetic note retained in the recipe record.' }],
};
const record = { id: recipeId, revision: 8, payload: { recipe, provenance: { source: 'manual', sourceTitle: 'Synthetic fixture' } } };

async function openCookMode(page: import('@playwright/test').Page, sourceRecord = record) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => errors.push(request.url()));
  page.on('request', request => { if (request.method() !== 'GET') errors.push(`${request.method()} ${request.url()}`); });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === `/api/recipes/${recipeId}`) return route.fulfill({ json: sourceRecord });
    return route.abort();
  });
  await page.goto(`/?recipe=${recipeId}`);
  await expect(page.getByRole('heading', { name: recipe.title })).toBeVisible();
  await page.getByRole('button', { name: 'Start cooking' }).click();
  await expect(page.getByRole('region', { name: 'Cooking mode' })).toBeVisible();
  return errors;
}

test('desktop cook mode keeps grouped checklist beside scrollable steps and separates marker from completion', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors = await openCookMode(page);
  const mode = page.getByRole('region', { name: 'Cooking mode' });
  const checklist = mode.getByRole('complementary', { name: 'Ingredient checklist' });
  await expect(checklist.getByRole('heading', { name: 'Sauce' })).toBeVisible();
  await expect(checklist.getByRole('heading', { name: 'Finish' })).toBeVisible();
  await expect(mode.locator('.cook-instruction-group').getByRole('heading', { name: 'Prepare' })).toBeVisible();
  await expect(mode.locator('.cook-instruction-group').getByRole('heading', { name: 'Finish' })).toBeVisible();
  await expect(mode.getByText(/Target servings\s*4/)).toBeVisible();
  await expect(mode.getByText(/Original yield\s*4 portions/)).toBeVisible();
  await expect(mode.getByText(/COOK MODE.*Dinner.*Test Kitchen/)).toBeVisible();
  await expect(mode.getByRole('list', { name: 'Recipe tags' }).getByText('synthetic')).toBeVisible();
  await expect(mode.getByText('small synthetic saucepan')).toBeVisible();
  await expect(mode.getByText('A synthetic note retained in the recipe record.')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('cook-mode-desktop.png'), fullPage: true });
  const firstStep = mode.getByRole('button', { name: /Add 1\/2 cup/ });
  await expect(firstStep).toHaveAttribute('aria-current', 'step');
  await expect(checklist.getByRole('checkbox', { name: /flour/ })).not.toBeChecked();

  const fifthStep = mode.getByRole('button', { name: /Synthetic step 5/ });
  await fifthStep.focus();
  await page.keyboard.press('Enter');
  await expect(fifthStep).toHaveAttribute('aria-current', 'step');
  await expect(checklist.getByRole('checkbox', { name: /flour/ })).not.toBeChecked();
  await checklist.getByRole('checkbox', { name: /flour/ }).check();
  await mode.getByRole('button', { name: 'Next' }).click();
  const sixthStep = mode.getByRole('button', { name: /Synthetic step 6/ });
  await expect(sixthStep).toHaveAttribute('aria-current', 'step');
  await expect(sixthStep).toBeInViewport();
  await expect(checklist.getByRole('checkbox', { name: /flour/ })).toBeChecked();
  await checklist.getByRole('checkbox', { name: /flour/ }).uncheck();
  await expect(checklist.getByRole('checkbox', { name: /flour/ })).not.toBeChecked();
  await mode.getByRole('button', { name: 'Previous' }).click();
  await expect(fifthStep).toHaveAttribute('aria-current', 'step');
  await expect(fifthStep).toBeInViewport();

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(fifthStep).toHaveAttribute('aria-current', 'step');
  const returnButton = mode.getByRole('button', { name: 'Return to current step' });
  await expect(returnButton).toBeEnabled();
  await returnButton.click();
  await expect(fifthStep).toBeInViewport();
  await mode.getByRole('button', { name: 'Timers' }).click();
  await expect(mode.getByRole('status')).toContainText('Timer controls will be available here in a future update.');

  await mode.getByRole('button', { name: 'Exit cooking' }).click();
  await expect(page.getByRole('button', { name: 'Start cooking' })).toBeVisible();
  await expect(page.getByRole('heading', { name: recipe.title })).toBeVisible();
  expect(errors).toEqual([]);
});

test('mobile ingredient sheet preserves scroll and checklist across steps, with fixed kitchen controls', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = await openCookMode(page);
  const mode = page.getByRole('region', { name: 'Cooking mode' });
  const controls = mode.getByRole('navigation', { name: 'Cooking controls' });
  for (const name of ['Ingredients', 'Previous', 'Current step', 'Next', 'Timers']) await expect(controls.getByRole('button', { name, exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (const button of await controls.getByRole('button').all()) expect(await button.evaluate(element => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: testInfo.outputPath('cook-mode-mobile.png'), fullPage: true });

  const lateStep = mode.getByRole('button', { name: /Synthetic finishing step 7/ });
  await lateStep.scrollIntoViewIfNeeded();
  await expect.poll(() => controls.evaluate(element => Math.round(element.getBoundingClientRect().top))).toBe(0);
  const position = await page.evaluate(() => window.scrollY);
  await controls.getByRole('button', { name: 'Ingredients' }).click();
  const sheet = page.getByRole('dialog', { name: 'Ingredients' });
  await expect(sheet).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('cook-mode-ingredients-sheet-mobile.png'), fullPage: true });
  const list = sheet.locator('.cook-ingredient-scroll');
  expect(await list.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  await sheet.getByRole('checkbox', { name: /Sauce ingredient 23/ }).check();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  expect(await page.evaluate(() => window.scrollY)).toBe(position);

  await lateStep.click();
  await expect(lateStep).toHaveAttribute('aria-current', 'step');
  await controls.getByRole('button', { name: 'Ingredients' }).click();
  await expect(sheet.getByRole('checkbox', { name: /Sauce ingredient 23/ })).toBeChecked();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await controls.getByRole('button', { name: 'Next' }).click();
  await expect(mode.getByRole('button', { name: /Synthetic finishing step 8/ })).toHaveAttribute('aria-current', 'step');
  await page.evaluate(() => window.scrollTo(0, 0));
  await controls.getByRole('button', { name: 'Timers' }).click();
  await expect(mode.getByRole('status')).toBeVisible();
  await expect(controls.getByRole('button', { name: 'Current step' })).toBeEnabled();
  await controls.getByRole('button', { name: 'Current step' }).click();
  await expect(mode.getByRole('button', { name: /Synthetic finishing step 8/ })).toBeInViewport();
  expect(errors).toEqual([]);
});

test('cook mode shares serving and measurement display without changing the saved recipe', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  const errors = await openCookMode(page);
  await page.getByLabel('Servings').fill('8');
  await page.getByLabel('Measurements').selectOption('metric');
  const mode = page.getByRole('region', { name: 'Cooking mode' });
  await expect(mode.getByRole('complementary', { name: 'Ingredient checklist' }).getByText('473 ml flour')).toBeVisible();
  await expect(mode.getByRole('button', { name: /Add 237 ml/ })).toBeVisible();
  await expect(mode.getByText('prep 15 minutes')).toBeVisible();
  await expect(mode.getByText(/Target servings\s*8/)).toBeVisible();
  await expect(mode.getByText(/Original yield\s*4 portions/)).toBeVisible();
  await expect(mode.getByText('Only linked instruction quantities adjust; amounts left in prose remain as written when servings or measurement units change.')).toBeVisible();
  await expect(mode.getByRole('button', { name: /Add 237 ml .*and 1 tbsp oil/ })).toBeVisible();
  await expect(mode.getByText('5 minutes', { exact: true })).toBeVisible();
  await expect(mode.getByText('350°F')).toBeVisible();
  expect(record.revision).toBe(8);
  expect(record.payload.recipe.instructionGroups[0].steps[0].text).toBe('Add ½ cup flour and 1 tbsp oil.');
  expect(errors).toEqual([]);
});

test('cook mode preserves non-serving and missing yields without labeling them as servings', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  const nonServingRecord = { ...record, payload: { ...record.payload, recipe: { ...recipe, yield: { display: '500 g', measurement: { quantity: { kind: 'exact' as const, value: { n: 500, d: 1 } }, unit: 'g' } } } } };
  await openCookMode(page, nonServingRecord);
  const mode = page.getByRole('region', { name: 'Cooking mode' });
  await expect(mode.getByText(/Yield\s*500 g/)).toBeVisible();
  await expect(mode.getByText(/Target servings/)).toHaveCount(0);
  await expect(mode.getByText(/Original yield/)).toHaveCount(0);
});

test('cook mode does not invent a yield when the recipe has none', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  const noYieldRecord = { ...record, payload: { ...record.payload, recipe: { ...recipe, yield: undefined } } };
  await openCookMode(page, noYieldRecord);
  const mode = page.getByRole('region', { name: 'Cooking mode' });
  await expect(mode.getByText(/Yield/)).toHaveCount(0);
  await expect(mode.getByText(/Target servings/)).toHaveCount(0);
});

test('desktop checklist scroll chains to the instruction page at its boundary', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCookMode(page);
  const list = page.locator('.cook-ingredient-panel .cook-ingredient-scroll');
  expect(await list.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  await list.evaluate(element => { element.scrollTop = element.scrollHeight; });
  const box = await list.boundingBox();
  if (!box) throw new Error('Desktop ingredient checklist is not visible');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const before = await page.evaluate(() => window.scrollY);
  await page.mouse.wheel(0, 550);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before);
});

test('small phone cook mode keeps the persistent control bar within the viewport', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await openCookMode(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const controls = page.getByRole('navigation', { name: 'Cooking controls' });
  await expect(controls.getByRole('button', { name: 'Ingredients' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('cook-mode-small-phone.png'), fullPage: true });
});

