import { expect, test } from '@playwright/test';

type TestRecipe = {
  title: string;
  yield?: { display: string; measurement?: { quantity: { kind: 'exact'; value: { n: number; d: number } }; unit: string } };
  ingredientGroups: { name: string; items: { id: string; name: string; display: string }[] }[];
  instructionGroups: { name: string; steps: { id: string; text: string }[] }[];
};

function makeRecord(id: string, title: string, revision = 1) {
  const recipe: TestRecipe = {
    title,
    yield: { display: '4 portions', measurement: { quantity: { kind: 'exact', value: { n: 4, d: 1 } }, unit: 'portion' } },
    ingredientGroups: [{ name: 'Main', items: [
      { id: `${id}-flour`, name: 'flour', display: '1 cup flour' },
      { id: `${id}-salt`, name: 'salt', display: '1 tsp salt' },
    ] }],
    instructionGroups: [{ name: 'Prepare', steps: [
      { id: `${id}-step-one`, text: `${title} first synthetic step.` },
      { id: `${id}-step-two`, text: `${title} second synthetic step.` },
      { id: `${id}-step-three`, text: `${title} third synthetic step.` },
    ] }],
  };
  return { id, revision, payload: { recipe } };
}

const first = makeRecord('session-recipe-a', 'Synthetic Session A');
const second = makeRecord('session-recipe-b', 'Synthetic Session B');

async function routeRecipes(page: import('@playwright/test').Page, records: ReturnType<typeof makeRecord>[]) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => {
    const path = new URL(request.url()).pathname;
    // A page reload intentionally aborts the prior route's in-flight read.
    if (path.startsWith('/api/') && path !== '/api/health' && request.failure()?.errorText !== 'net::ERR_ABORTED') errors.push(request.url());
  });
  page.on('request', request => { if (request.method() !== 'GET') errors.push(`${request.method()} ${request.url()}`); });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    const record = records.find(item => path === `/api/recipes/${item.id}`);
    if (record) return route.fulfill({ json: record });
    return route.abort();
  });
  return errors;
}

async function openCookMode(page: import('@playwright/test').Page, id: string) {
  await page.goto(`/?recipe=${id}`);
  await expect(page.getByRole('heading', { name: recordsById(id).payload.recipe.title })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start cooking' })).toBeEnabled();
  await page.getByRole('button', { name: 'Start cooking' }).click();
  return page.getByRole('region', { name: 'Cooking mode' });
}

function recordsById(id: string) {
  const found = [first, second].find(record => record.id === id);
  if (!found) throw new Error(`Missing synthetic recipe ${id}`);
  return found;
}

test('resumes per-recipe step, checklist, and servings after exit and reload without recipe writes', async ({ page }) => {
  const errors = await routeRecipes(page, [first]);
  await page.setViewportSize({ width: 1024, height: 900 });
  const mode = await openCookMode(page, first.id);
  await mode.getByRole('checkbox', { name: /flour/ }).check();
  const secondStep = mode.getByRole('button', { name: /Session A second synthetic step/ });
  await secondStep.click();
  await expect(secondStep).toHaveAttribute('aria-current', 'step');
  await page.getByLabel('Servings').fill('8');
  await page.getByRole('button', { name: 'Exit cooking' }).click();
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null'), `mise.cookSession.v1.${encodeURIComponent(first.id)}`);
  expect(saved).toMatchObject({ version: 1, recipeId: first.id, recipeRevision: 1, activeStepId: `${first.id}-step-two`, checkedIngredientIds: [`${first.id}-flour`], targetServings: '8' });

  await page.getByRole('button', { name: 'Start cooking' }).click();
  await expect(secondStep).toHaveAttribute('aria-current', 'step');
  await expect(mode.getByRole('checkbox', { name: /flour/ })).toBeChecked();
  await expect(mode.getByText(/Target servings\s*8/)).toBeVisible();
  await page.reload();
  const resumed = await openCookMode(page, first.id);
  await expect(resumed.getByRole('button', { name: /Session A second synthetic step/ })).toHaveAttribute('aria-current', 'step');
  await expect(resumed.getByRole('checkbox', { name: /flour/ })).toBeChecked();
  await expect(resumed.getByText(/Target servings\s*8/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('recipes keep independent sessions and Start over resets only the selected recipe', async ({ page }) => {
  const errors = await routeRecipes(page, [first, second]);
  await page.setViewportSize({ width: 1024, height: 900 });
  let mode = await openCookMode(page, first.id);
  await mode.getByRole('checkbox', { name: /flour/ }).check();
  await mode.getByRole('button', { name: /Session A second synthetic step/ }).click();
  await page.getByLabel('Servings').fill('8');
  await page.getByRole('button', { name: 'Exit cooking' }).click();

  mode = await openCookMode(page, second.id);
  await mode.getByRole('checkbox', { name: /salt/ }).check();
  await mode.getByRole('button', { name: /Session B third synthetic step/ }).click();
  await page.getByLabel('Servings').fill('6');
  await page.getByRole('button', { name: 'Exit cooking' }).click();

  mode = await openCookMode(page, first.id);
  await expect(mode.getByRole('button', { name: /Session A second synthetic step/ })).toHaveAttribute('aria-current', 'step');
  await expect(mode.getByRole('checkbox', { name: /flour/ })).toBeChecked();
  await expect(mode.getByRole('checkbox', { name: /salt/ })).not.toBeChecked();
  await page.getByLabel('Measurements').selectOption('metric');
  await mode.getByRole('button', { name: 'Start over' }).click();
  const confirm = page.getByRole('dialog', { name: /Start over with Synthetic Session A/ });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Start over', exact: true }).click();
  await expect(mode.getByRole('button', { name: /Session A first synthetic step/ })).toHaveAttribute('aria-current', 'step');
  await expect(mode.getByRole('checkbox', { name: /flour/ })).not.toBeChecked();
  await expect(mode.getByText(/Target servings\s*4/)).toBeVisible();
  await expect(page.getByLabel('Measurements')).toHaveValue('metric');

  const secondSaved = await page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null'), `mise.cookSession.v1.${encodeURIComponent(second.id)}`);
  expect(secondSaved).toMatchObject({ activeStepId: `${second.id}-step-three`, checkedIngredientIds: [`${second.id}-salt`], targetServings: '6' });
  await page.getByRole('button', { name: 'Exit cooking' }).click();
  mode = await openCookMode(page, second.id);
  await expect(mode.getByRole('button', { name: /Session B third synthetic step/ })).toHaveAttribute('aria-current', 'step');
  await expect(mode.getByRole('checkbox', { name: /salt/ })).toBeChecked();
  await expect(mode.getByText(/Target servings\s*6/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('reconciles old sessions by stable IDs after revision and reorder, dropping removed identities', async ({ page }) => {
  const updated = makeRecord(first.id, first.payload.recipe.title, 2);
  updated.payload.recipe.ingredientGroups[0].items = [first.payload.recipe.ingredientGroups[0].items[1]];
  updated.payload.recipe.instructionGroups[0].steps.reverse();
  await page.addInitScript(({ id }) => localStorage.setItem(`mise.cookSession.v1.${encodeURIComponent(id)}`, JSON.stringify({
    version: 1, recipeId: id, recipeRevision: 1, activeStepId: `${id}-step-two`, checkedIngredientIds: [`${id}-flour`, `${id}-salt`, `${id}-removed`], targetServings: '8',
  })), { id: first.id });
  await routeRecipes(page, [updated]);
  await page.setViewportSize({ width: 1024, height: 900 });
  const mode = await openCookMode(page, first.id);
  await expect(mode.getByRole('button', { name: /Session A second synthetic step/ })).toHaveAttribute('aria-current', 'step');
  await expect(mode.getByRole('button', { name: /Session A first synthetic step/ })).not.toHaveAttribute('aria-current', 'step');
  await expect(mode.getByRole('checkbox', { name: /salt/ })).toBeChecked();
  await expect(mode.getByRole('checkbox', { name: /flour/ })).toHaveCount(0);
  await expect(mode.getByText(/Target servings\s*8/)).toBeVisible();
  const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null'), `mise.cookSession.v1.${encodeURIComponent(first.id)}`);
  expect(saved).toMatchObject({ recipeRevision: 2, activeStepId: `${first.id}-step-two`, checkedIngredientIds: [`${first.id}-salt`] });
});

test('a removed active step returns to the first step in the revised recipe', async ({ page }) => {
  const updated = makeRecord(first.id, first.payload.recipe.title, 2);
  updated.payload.recipe.instructionGroups[0].steps = updated.payload.recipe.instructionGroups[0].steps.slice(1);
  await page.addInitScript(({ id }) => localStorage.setItem(`mise.cookSession.v1.${encodeURIComponent(id)}`, JSON.stringify({
    version: 1, recipeId: id, recipeRevision: 1, activeStepId: `${id}-step-one`, checkedIngredientIds: [], targetServings: '8',
  })), { id: first.id });
  await routeRecipes(page, [updated]);
  await page.setViewportSize({ width: 1024, height: 900 });
  const mode = await openCookMode(page, first.id);
  await expect(mode.getByRole('button', { name: /Session A second synthetic step/ })).toHaveAttribute('aria-current', 'step');
});

test('a deleted recipe cannot resume its stale cooking session', async ({ page }) => {
  await page.addInitScript(({ id }) => localStorage.setItem(`mise.cookSession.v1.${encodeURIComponent(id)}`, JSON.stringify({
    version: 1, recipeId: id, recipeRevision: 1, activeStepId: `${id}-step-two`, checkedIngredientIds: [`${id}-flour`], targetServings: '8',
  })), { id: first.id });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === `/api/recipes/${first.id}`) return route.fulfill({ status: 404, json: { detail: 'recipe not found' } });
    return route.abort();
  });
  await page.goto(`/?recipe=${first.id}`);
  await expect(page.getByRole('heading', { name: 'Recipe unavailable' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start cooking' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Cooking mode' })).toHaveCount(0);
});

test('corrupt session data falls back to a safe default', async ({ page }) => {
  await page.addInitScript(id => localStorage.setItem(`mise.cookSession.v1.${encodeURIComponent(id)}`, '{bad json'), first.id);
  await routeRecipes(page, [first]);
  await page.setViewportSize({ width: 1024, height: 900 });
  const mode = await openCookMode(page, first.id);
  await expect(mode.getByRole('button', { name: /Session A first synthetic step/ })).toHaveAttribute('aria-current', 'step');
  await expect(mode.getByRole('checkbox', { name: /flour/ })).not.toBeChecked();
  await expect(mode.locator('.quantity-notice[role="status"]')).toHaveCount(0);
});

test('unavailable storage keeps an in-memory session across cook-mode exits', async ({ page }) => {
  const errors = await routeRecipes(page, [first]);
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.addInitScript(id => {
    const key = `mise.cookSession.v1.${encodeURIComponent(id)}`;
    const get = Storage.prototype.getItem;
    const set = Storage.prototype.setItem;
    Storage.prototype.getItem = function (name) { if (name === key) throw new Error('storage blocked'); return get.call(this, name); };
    Storage.prototype.setItem = function (name, value) { if (name === key) throw new Error('storage blocked'); return set.call(this, name, value); };
  }, first.id);
  const mode = await openCookMode(page, first.id);
  await expect(mode.locator('.quantity-notice[role="status"]')).toContainText('Browser storage is unavailable');
  const thirdStep = mode.getByRole('button', { name: /Session A third synthetic step/ });
  await thirdStep.click();
  await mode.getByRole('checkbox', { name: /salt/ }).check();
  await page.getByRole('button', { name: 'Exit cooking' }).click();
  await page.getByRole('button', { name: 'Start cooking' }).click();
  await expect(thirdStep).toHaveAttribute('aria-current', 'step');
  await expect(mode.getByRole('checkbox', { name: /salt/ })).toBeChecked();
  expect(errors).toEqual([]);
});
