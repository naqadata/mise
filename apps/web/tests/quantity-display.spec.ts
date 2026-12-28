import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

const v2Fixture = JSON.parse(readFileSync(new URL('../../../contracts/fixture-v2-synthetic.json', import.meta.url), 'utf8')) as { recipe: { instructionGroups: { steps: unknown[] }[]; [key: string]: unknown }; schemaVersion: number; provenance: unknown };

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('mise.testStorageReset')) {
      localStorage.clear();
      sessionStorage.setItem('mise.testStorageReset', 'true');
    }
  });
});

const record = {
  id: 'synthetic-quantity-recipe', revision: 1,
  payload: { recipe: {
    title: 'Synthetic Scaled Supper',
    yield: { display: '4 portions', measurement: { quantity: { kind: 'exact', value: { n: 4, d: 1 } }, unit: 'portion', approximate: false } },
    ingredientGroups: [{ name: 'Base', items: [
      { id: 'flour', name: 'flour', display: '1 cup flour', measurement: { quantity: { kind: 'exact', value: { n: 1, d: 1 } }, unit: 'cup_us', approximate: false }, optional: false },
      { id: 'broth', name: 'broth', display: '240 ml broth', measurement: { quantity: { kind: 'exact', value: { n: 240, d: 1 } }, unit: 'ml', approximate: false }, optional: false },
      { id: 'sugar', name: 'sugar', display: '500 g sugar', measurement: { quantity: { kind: 'exact', value: { n: 500, d: 1 } }, unit: 'g', approximate: false }, optional: false },
      { id: 'berries', name: 'berries', display: '½–¾ cup berries', measurement: { quantity: { kind: 'range', min: { n: 1, d: 2 }, max: { n: 3, d: 4 } }, unit: 'cup_us', approximate: false }, optional: false },
      { id: 'butter', name: 'butter', display: '¾ cup butter', measurement: { quantity: { kind: 'exact', value: { n: 3, d: 4 } }, unit: 'cup_us', approximate: false }, optional: false },
      { id: 'oil', name: 'oil', display: '1 tbsp oil', measurement: { quantity: { kind: 'exact', value: { n: 1, d: 1 } }, unit: 'tbsp_us', approximate: false }, optional: true },
      { id: 'salt', name: 'salt', display: 'Salt to taste', measurement: { quantity: { kind: 'qualitative', text: 'to taste' }, approximate: false }, optional: false },
      { id: 'mystery', name: 'special spice', display: '1 scoop special spice', measurement: { quantity: { kind: 'exact', value: { n: 1, d: 1 } }, unit: 'other', unitText: 'scoop', approximate: false }, optional: false },
    ] }],
    instructionGroups: [{ name: 'Cook', steps: [
      { id: 'step-1', text: 'Add ½ cup flour.', content: [
        { kind: 'text', text: 'Add ' },
        { kind: 'ingredient_quantity', id: 'flour-half', ingredientId: 'flour', original: '½ cup flour', quantity: { kind: 'fraction', value: { n: 1, d: 2 } } },
        { kind: 'text', text: '.' },
      ], timerSuggestions: [{ id: 'timer-1', label: 'Rest', seconds: 30 }], temperatures: [{ display: '350°F' }] },
      { id: 'step-2', text: 'Bake for 20 minutes.', duration: { display: '20 minutes' } },
    ] }],
  } },
};

test('serving scaling updates ingredient and structured instruction quantities without changing legacy prose or cooking values', async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.method() !== 'GET') errors.push(`Unexpected ${request.method()} request ${request.url()}`); });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === `/api/recipes/${record.id}`) return route.fulfill({ json: record });
    errors.push(`Unexpected API request ${path}`);
    return route.abort();
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/?recipe=${record.id}`);
  await expect(page.getByRole('heading', { name: 'Synthetic Scaled Supper' })).toBeVisible();
  await expect(page.getByText('1 cup flour')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('measurements-desktop.png'), fullPage: true });
  await page.getByLabel('Servings').fill('8');
  await expect(page.getByText('2 cups flour')).toBeVisible();
  await expect(page.getByText('1 cup (adjusted from original reference “½ cup flour”)')).toBeVisible();
  await expect(page.getByText('2 tbsp oil')).toBeVisible();
  await expect(page.getByText('2 scoop special spice')).toBeVisible();
  await expect(page.getByText('1–1 1/2 cups berries')).toBeVisible();
  await expect(page.getByText('1 1/2 cups butter')).toBeVisible();
  await expect(page.getByText('Salt to taste')).toBeVisible();
  await expect(page.getByText(/Only linked instruction quantities adjust; amounts left in prose remain as written/)).toBeVisible();
  await expect(page.getByText('20 minutes', { exact: true })).toBeVisible();
  await expect(page.getByText('350°F')).toBeVisible();
  await expect(page.getByText('Add ½ cup flour.')).toHaveCount(0);
  await page.getByLabel('Measurements').selectOption('original');
  await expect(page.getByText('2 cups flour')).toBeVisible();
  await expect(page.getByText('1 cup (adjusted from original reference “½ cup flour”)')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('measurements-mobile.png'), fullPage: true });
  expect(errors).toEqual([]);
});

test('preferred unit choices persist and unsupported measurements retain their unit wording', async ({ page }) => {
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === `/api/recipes/${record.id}`) return route.fulfill({ json: record });
    return route.abort();
  });
  await page.goto(`/?recipe=${record.id}`);
  await expect(page.getByText('1 cup broth')).toBeVisible();
  await page.getByLabel('Servings').fill('8');
  await expect(page.getByText('2 cups broth')).toBeVisible();
  await page.getByLabel('Measurements').selectOption('metric');
  await expect(page.getByText('480 ml broth')).toBeVisible();
  await expect(page.getByText('1 kg sugar')).toBeVisible();
  await page.getByLabel('Measurements').selectOption('us');
  await expect(page.getByText('2 cups broth')).toBeVisible();
  await expect(page.getByText('2.2 lb sugar')).toBeVisible();
  await page.getByLabel('Measurements').selectOption('preferred');
  await page.getByLabel('Preferred mass units').selectOption('us');
  await expect(page.getByText('2.2 lb sugar')).toBeVisible();
  await expect(page.getByText('2 scoop special spice')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Preferred mass units')).toHaveValue('us');
  await expect(page.getByLabel('Measurements')).toHaveValue('preferred');
  await page.getByLabel('Measurements').selectOption('original');
  await page.reload();
  await expect(page.getByLabel('Measurements')).toHaveValue('original');
});

test('renders the actual v2 contract fixture with identities retained in complete inline instructions', async ({ page }) => {
  const fixture = structuredClone(v2Fixture);
  fixture.recipe.instructionGroups[0].steps.push({
    id: 'quantity-only-step', text: 'Add ½.', content: [
      { kind: 'text', text: 'Add ' },
      { kind: 'ingredient_quantity', id: 'tomato-quantity-only', ingredientId: 'tomato', original: '½', quantity: { kind: 'fraction', value: { n: 1, d: 2 } } },
      { kind: 'text', text: '.' },
    ],
  });
  fixture.recipe.instructionGroups[0].steps.push({
    id: 'literal-only-v2-step', text: 'Add a little more salt.', content: [{ kind: 'text', text: 'Add a little more salt.' }],
  });
  fixture.recipe.instructionGroups[0].steps.push({
    id: 'mixed-structured-and-prose-step', text: 'Add ½ flour and 1 tbsp oil.', content: [
      { kind: 'text', text: 'Add ' },
      { kind: 'ingredient_quantity', id: 'mixed-flour-reference', ingredientId: 'flour', original: '½', quantity: { kind: 'fraction', value: { n: 1, d: 2 } } },
      { kind: 'text', text: ' flour and 1 tbsp oil.' },
    ],
  });
  const record = { id: 'synthetic-v2-fixture', revision: 7, payload: fixture };
  const originalTimers = JSON.stringify(fixture.recipe.instructionGroups[0].steps[0]);
  const writes: string[] = [];
  page.on('request', request => { if (request.method() !== 'GET') writes.push(`${request.method()} ${request.url()}`); });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === `/api/recipes/${record.id}`) return route.fulfill({ json: record });
    return route.abort();
  });
  await page.goto(`/?recipe=${record.id}`);
  await page.getByLabel('Servings').fill('4');
  const step = page.locator('.instruction-list li').first();
  await expect(step).toContainText('Combine 1 can (adjusted from original reference “½ can of tomatoes”) and about 60–80 g (adjusted from original reference “½ of the flour”). Simmer gently for 5 minutes, then simmer uncovered for 10 minutes.');
  await expect(page.locator('.instruction-list li').nth(1)).toContainText('Add 1 can (tomatoes; original amount “½”).');
  await expect(page.getByText(/Only linked instruction quantities adjust; amounts left in prose remain as written/)).toBeVisible();
  await expect(page.locator('.instruction-list li').nth(2)).toContainText('Add a little more salt.');
  await expect(page.locator('.instruction-list li').nth(3)).toContainText('Add about 60–80 g (flour; original amount “½”) flour and 1 tbsp oil.');
  expect(record.revision).toBe(7);
  expect(JSON.stringify(fixture.recipe.instructionGroups[0].steps[0])).toBe(originalTimers);
  expect(writes).toEqual([]);
});

test('keeps small positive quantities readable and nonzero in every display mode', async ({ page }) => {
  const tinyRecord = {
    id: 'synthetic-small-quantities', revision: 1, payload: { recipe: {
      title: 'Synthetic Small Quantities',
      yield: { display: '4 portions', measurement: { quantity: { kind: 'exact', value: { n: 4, d: 1 } }, unit: 'portion', approximate: false } },
      ingredientGroups: [{ items: [
        { id: 'vanilla-half', name: 'vanilla', display: '½ tsp vanilla', measurement: { quantity: { kind: 'exact', value: { n: 1, d: 2 } }, unit: 'tsp_us', approximate: false } },
        { id: 'vanilla-eighth', name: 'vanilla', display: '⅛ tsp vanilla', measurement: { quantity: { kind: 'exact', value: { n: 1, d: 8 } }, unit: 'tsp_us', approximate: false } },
        { id: 'vanilla-sixteenth', name: 'vanilla', display: '1/16 tsp vanilla', measurement: { quantity: { kind: 'exact', value: { n: 1, d: 16 } }, unit: 'tsp_us', approximate: false } },
        { id: 'tiny-range', name: 'spice', display: '1/64–1/32 tsp spice', measurement: { quantity: { kind: 'range', min: { n: 1, d: 64 }, max: { n: 1, d: 32 } }, unit: 'tsp_us', approximate: false } },
        { id: 'saffron', name: 'saffron', display: '0.05 g saffron', measurement: { quantity: { kind: 'exact', value: { n: 1, d: 20 } }, unit: 'g', approximate: false } },
      ] }], instructionGroups: [{ steps: [{ id: 'small-inline', text: 'Add ½ tsp vanilla.', content: [
        { kind: 'text', text: 'Add ' },
        { kind: 'ingredient_quantity', id: 'small-inline-reference', ingredientId: 'vanilla-sixteenth', original: '½ tsp vanilla', quantity: { kind: 'fraction', value: { n: 1, d: 2 } } },
        { kind: 'text', text: '.' },
      ] }] }],
    } } };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === `/api/recipes/${tinyRecord.id}`) return route.fulfill({ json: tinyRecord });
    return route.abort();
  });
  await page.goto(`/?recipe=${tinyRecord.id}`);
  await expect(page.getByText('1/2 tsp vanilla')).toBeVisible();
  await expect(page.getByText('1/8 tsp vanilla')).toBeVisible();
  await expect(page.getByText('1/16 tsp vanilla')).toBeVisible();
  await expect(page.getByText('1/64–1/32 tsp spice')).toBeVisible();
  await page.getByLabel('Measurements').selectOption('original');
  await page.getByLabel('Servings').fill('2');
  await expect(page.getByText('0.025 g saffron')).toBeVisible();
  await expect(page.getByText('1/4 tsp vanilla')).toBeVisible();
  await expect(page.getByText('1/16 tsp vanilla')).toBeVisible();
  await expect(page.getByText('0.00781–1/64 tsp spice')).toBeVisible();
  await expect(page.getByText('1/64 tsp (adjusted from original reference “½ tsp vanilla”)')).toBeVisible();
  await page.getByLabel('Measurements').selectOption('preferred');
  await expect(page.getByText('25 mg saffron')).toBeVisible();
  await expect(page.getByText('1/32 tsp vanilla')).toBeVisible();
  for (const mode of ['metric', 'us', 'preferred']) {
    await page.getByLabel('Measurements').selectOption(mode);
    const text = await page.locator('.ingredient-list').innerText();
    expect(text).not.toMatch(/(?:^|\s)0(?:\.0+)?\s+(?:g|mg|tsp|fl oz)/);
  }
});

test('converts units without a serving yield and keeps base quantities on invalid serving input', async ({ page }) => {
  const noYieldRecord = { ...record, id: 'synthetic-no-yield', payload: { recipe: { ...record.payload.recipe, yield: undefined } } };
  const ambiguousYieldRecord = { ...record, id: 'synthetic-ambiguous-yield', payload: { recipe: { ...record.payload.recipe, yield: { display: '2–4 portions', measurement: { quantity: { kind: 'range', min: { n: 2, d: 1 }, max: { n: 4, d: 1 } }, unit: 'portion', approximate: false } } } } };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === `/api/recipes/${noYieldRecord.id}`) return route.fulfill({ json: noYieldRecord });
    if (path === `/api/recipes/${ambiguousYieldRecord.id}`) return route.fulfill({ json: ambiguousYieldRecord });
    if (path === `/api/recipes/${record.id}`) return route.fulfill({ json: record });
    return route.abort();
  });
  await page.goto(`/?recipe=${noYieldRecord.id}`);
  await expect(page.getByLabel('Servings')).toHaveCount(0);
  await expect(page.getByText(/Measurement conversion remains available/)).toBeVisible();
  await page.getByLabel('Measurements').selectOption('original');
  await page.getByLabel('Measurements').selectOption('metric');
  await expect(page.getByText('240 ml broth')).toBeVisible();
  await expect(page.getByText('237 ml flour')).toBeVisible();
  await page.getByLabel('Measurements').selectOption('us');
  await expect(page.getByText('1 cup broth')).toBeVisible();
  await expect(page.getByText(/Only linked instruction quantities adjust; amounts left in prose remain as written/)).toBeVisible();
  await page.goto(`/?recipe=${ambiguousYieldRecord.id}`);
  await expect(page.getByLabel('Servings')).toHaveCount(0);
  await page.getByLabel('Measurements').selectOption('metric');
  await expect(page.getByText('237 ml flour')).toBeVisible();
  await page.goto(`/?recipe=${record.id}`);
  await page.getByLabel('Servings').fill('0');
  await expect(page.getByText(/Enter a positive serving count/)).toBeVisible();
  await page.getByLabel('Measurements').selectOption('metric');
  await expect(page.getByText('237 ml flour')).toBeVisible();
  await expect(page.getByText('240 ml broth')).toBeVisible();
  await expect(page.getByText('500 g sugar')).toBeVisible();
});

test('keeps fractional yields exact, multipliers reversible, and non-serving yield out of serving controls', async ({ page }) => {
  const fractionYield = { ...record, id: 'synthetic-fraction-yield', payload: { recipe: { ...record.payload.recipe, yield: { display: '⅓ portion', measurement: { quantity: { kind: 'exact', value: { n: 1, d: 3 } }, unit: 'portion', approximate: false } } } } };
  const massYield = { ...record, id: 'synthetic-mass-yield', payload: { recipe: { ...record.payload.recipe, yield: { display: '500 g', measurement: { quantity: { kind: 'exact', value: { n: 500, d: 1 } }, unit: 'g', approximate: false } } } } };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === `/api/recipes/${fractionYield.id}`) return route.fulfill({ json: fractionYield });
    if (path === `/api/recipes/${massYield.id}`) return route.fulfill({ json: massYield });
    return route.abort();
  });
  await page.goto(`/?recipe=${fractionYield.id}`);
  await expect(page.getByLabel('Servings')).toHaveValue('1/3');
  await expect(page.getByLabel('Servings')).toHaveAttribute('aria-invalid', 'false');
  await page.getByLabel('Servings').fill('1.001');
  await page.getByRole('button', { name: '½×' }).click();
  await page.getByRole('button', { name: '2×' }).click();
  await expect(page.getByLabel('Servings')).toHaveValue('1001/1000');
  await page.getByLabel('Measurements').selectOption('metric');
  await expect(page.getByLabel('Servings')).toHaveValue('1001/1000');
  await page.goto(`/?recipe=${massYield.id}`);
  await expect(page.getByLabel('Servings')).toHaveCount(0);
  await expect(page.getByText(/Measurement conversion remains available/)).toBeVisible();
});

test('scales an explicitly structured count yield and resets to its canonical quantity', async ({ page }) => {
  const sandwichRecord = { ...record, id: 'synthetic-count-yield', payload: { recipe: { ...record.payload.recipe,
    title: 'Synthetic Sandwiches',
    yield: { display: '2 sandwiches', measurement: { quantity: { kind: 'exact' as const, value: { n: 2, d: 1 } }, unit: 'count', approximate: false } },
    ingredientGroups: [{ items: [
      { id: 'chicken', name: 'chicken', display: '450 g chicken', measurement: { quantity: { kind: 'exact' as const, value: { n: 450, d: 1 } }, unit: 'g', approximate: false } },
      { id: 'oil', name: 'olive oil', display: '14.8 ml olive oil', measurement: { quantity: { kind: 'exact' as const, value: { n: 74, d: 5 } }, unit: 'ml', approximate: false } },
      { id: 'salt', name: 'kosher salt', display: '¾ tsp kosher salt', measurement: { quantity: { kind: 'exact' as const, value: { n: 3, d: 4 } }, unit: 'tsp_us', approximate: false } },
      { id: 'pepper', name: 'black pepper', display: '½ tsp black pepper', measurement: { quantity: { kind: 'exact' as const, value: { n: 1, d: 2 } }, unit: 'tsp_us', approximate: false } },
      { id: 'garlic', name: 'garlic powder', display: '¾ tsp garlic powder', measurement: { quantity: { kind: 'exact' as const, value: { n: 3, d: 4 } }, unit: 'tsp_us', approximate: false } },
      { id: 'onion', name: 'onion powder', display: '¼ tsp onion powder', measurement: { quantity: { kind: 'exact' as const, value: { n: 1, d: 4 } }, unit: 'tsp_us', approximate: false } },
      { id: 'paprika', name: 'sweet paprika', display: '¼ tsp sweet paprika', measurement: { quantity: { kind: 'exact' as const, value: { n: 1, d: 4 } }, unit: 'tsp_us', approximate: false } },
      { id: 'thyme', name: 'dried thyme', display: '¼ tsp dried thyme', measurement: { quantity: { kind: 'exact' as const, value: { n: 1, d: 4 } }, unit: 'tsp_us', approximate: false } },
      { id: 'chips', name: 'pecan wood chips', display: '¼ cup pecan wood chips', measurement: { quantity: { kind: 'exact' as const, value: { n: 1, d: 4 } }, unit: 'cup_us', approximate: false }, optional: true },
      { id: 'buns', name: 'buns', display: '2 buns', measurement: { quantity: { kind: 'exact' as const, value: { n: 2, d: 1 } }, unit: 'count', approximate: false } },
      { id: 'pickles', name: 'pickle spears', display: '2 pickle spears', measurement: { quantity: { kind: 'exact' as const, value: { n: 2, d: 1 } }, unit: 'item', approximate: false } },
      { id: 'stock', name: 'stock', display: '59.147 ml stock', measurement: { quantity: { kind: 'exact' as const, value: { n: 473176473, d: 8000000 } }, unit: 'ml', approximate: false } },
    ] }],
    instructionGroups: [{ name: 'Prepare', steps: [{ id: 'sandwich-step', text: 'Brush chicken with olive oil and add pecan wood chips.', content: [
      { kind: 'text', text: 'Brush chicken with ' },
      { kind: 'ingredient_quantity', id: 'oil-reference', ingredientId: 'oil', original: '14.8 ml olive oil', quantity: { kind: 'full' } },
      { kind: 'text', text: ' and add ' },
      { kind: 'ingredient_quantity', id: 'chips-reference', ingredientId: 'chips', original: '¼ cup pecan wood chips', quantity: { kind: 'full' } },
      { kind: 'text', text: '.' },
    ] }] }],
  } } };
  const canonicalQuantities = JSON.stringify(sandwichRecord.payload.recipe.ingredientGroups);
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === `/api/recipes/${sandwichRecord.id}`) return route.fulfill({ json: sandwichRecord });
    return route.abort();
  });
  await page.goto(`/?recipe=${sandwichRecord.id}`);
  await expect(page.getByLabel('Servings')).toHaveValue('2');
  await expect(page.getByText('450 g chicken')).toBeVisible();
  await expect(page.getByText('1 tbsp olive oil')).toBeVisible();
  for (const quantity of ['3/4 tsp kosher salt', '1/2 tsp black pepper', '3/4 tsp garlic powder', '1/4 tsp onion powder', '1/4 tsp sweet paprika', '1/4 tsp dried thyme', '1/4 cup pecan wood chips', '2 buns', '2 pickle spears']) {
    await expect(page.getByText(quantity)).toBeVisible();
  }
  await expect(page.getByText('2 fl oz stock')).toBeVisible();
  await expect(page.locator('.instruction-list li').first()).toContainText('1 tbsp (original phrase “14.8 ml olive oil”)');
  await expect(page.locator('.instruction-list li').first()).toContainText('1/4 cup (original phrase “¼ cup pecan wood chips”)');
  await page.getByLabel('Servings').fill('4');
  await expect(page.getByText('900 g chicken')).toBeVisible();
  await expect(page.getByText('2 tbsp olive oil')).toBeVisible();
  await expect(page.getByText('1 1/2 tsp kosher salt')).toBeVisible();
  await expect(page.getByText('1 tsp black pepper')).toBeVisible();
  await expect(page.getByText('1 1/2 tsp garlic powder')).toBeVisible();
  await expect(page.getByText('1/2 tsp onion powder')).toBeVisible();
  await expect(page.getByText('1/2 tsp sweet paprika')).toBeVisible();
  await expect(page.getByText('1/2 tsp dried thyme')).toBeVisible();
  await expect(page.getByText('1/2 cup pecan wood chips')).toBeVisible();
  await expect(page.getByText('4 buns')).toBeVisible();
  await expect(page.getByText('4 pickle spears')).toBeVisible();
  await expect(page.getByText('4 fl oz stock')).toBeVisible();
  await expect(page.locator('.instruction-list li').first()).toContainText('2 tbsp (adjusted from original reference “14.8 ml olive oil”)');
  await expect(page.locator('.instruction-list li').first()).toContainText('1/2 cup (adjusted from original reference “¼ cup pecan wood chips”)');
  await page.getByLabel('Measurements').selectOption('metric');
  await expect(page.getByText('29.6 ml olive oil')).toBeVisible();
  await expect(page.getByText('118 ml pecan wood chips')).toBeVisible();
  await expect(page.getByText('118 ml stock')).toBeVisible();
  await page.getByLabel('Measurements').selectOption('preferred');
  await expect(page.getByText('2 tbsp olive oil')).toBeVisible();
  await page.getByLabel('Preferred volume units').selectOption('metric');
  await expect(page.getByText('29.6 ml olive oil')).toBeVisible();
  await expect(page.getByText('118 ml pecan wood chips')).toBeVisible();
  await page.getByLabel('Preferred volume units').selectOption('us');
  await expect(page.getByText('1/2 cup pecan wood chips')).toBeVisible();
  expect(JSON.stringify(sandwichRecord.payload.recipe.ingredientGroups)).toBe(canonicalQuantities);
  await page.getByLabel('Servings').fill('2');
  await expect(page.getByText('450 g chicken')).toBeVisible();
  await expect(page.getByText('1 tbsp olive oil')).toBeVisible();
});

test('disables out-of-bounds quick multipliers and marks a cleared serving count invalid', async ({ page }) => {
  const boundedRecord = { ...record, id: 'synthetic-bounded-serving-count', payload: { recipe: { ...record.payload.recipe, ingredientGroups: [{ items: [
    { id: 'yeast', name: 'yeast', display: '⅛ tsp yeast', measurement: { quantity: { kind: 'exact', value: { n: 1, d: 8 } }, unit: 'tsp_us', approximate: false } },
  ] }] } } };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === `/api/recipes/${boundedRecord.id}`) return route.fulfill({ json: boundedRecord });
    return route.abort();
  });
  await page.goto(`/?recipe=${boundedRecord.id}`);
  const servings = page.getByLabel('Servings');
  await servings.fill('1/8');
  await expect(page.getByRole('button', { name: '½×' })).toBeDisabled();
  await expect(servings).toHaveValue('1/8');
  await servings.fill('4000');
  await expect(page.getByRole('button', { name: '3×' })).toBeDisabled();
  await expect(servings).toHaveValue('4000');
  await servings.fill('');
  await expect(servings).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText(/Enter a positive serving count/)).toBeVisible();
  await expect(page.getByRole('button', { name: '½×' })).toBeDisabled();
});

test('uses a decimal when a kitchen fraction would substantially overstate a small scaled amount', async ({ page }) => {
  const smallScaledRecord = { ...record, id: 'synthetic-small-scaled-amount', payload: { recipe: { ...record.payload.recipe, ingredientGroups: [{ items: [
    { id: 'yeast', name: 'yeast', display: '⅛ tsp yeast', measurement: { quantity: { kind: 'exact', value: { n: 1, d: 8 } }, unit: 'tsp_us', approximate: false } },
  ] }] } } };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === `/api/recipes/${smallScaledRecord.id}`) return route.fulfill({ json: smallScaledRecord });
    return route.abort();
  });
  await page.goto(`/?recipe=${smallScaledRecord.id}`);
  await page.getByLabel('Measurements').selectOption('original');
  await page.getByLabel('Servings').fill('1.1');
  await expect(page.getByText('0.0344 tsp yeast')).toBeVisible();
});
