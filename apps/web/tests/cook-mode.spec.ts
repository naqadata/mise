import { expect, test } from '@playwright/test';
import { createKitchenTimer } from '@mise/core/kitchen-timers';
import { readFile } from 'node:fs/promises';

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
  const mobilePlay = page.getByRole('button', { name: 'Start or resume cooking' });
  if (await mobilePlay.isVisible()) await mobilePlay.click();
  else await page.getByRole('button', { name: 'Start cooking', exact: true }).click();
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
  await mode.getByRole('button', { name: 'Next step' }).click();
  const sixthStep = mode.getByRole('button', { name: /Synthetic step 6/ });
  await expect(sixthStep).toHaveAttribute('aria-current', 'step');
  await expect(sixthStep).toBeInViewport();
  await expect(checklist.getByRole('checkbox', { name: /flour/ })).toBeChecked();
  await checklist.getByRole('checkbox', { name: /flour/ }).uncheck();
  await expect(checklist.getByRole('checkbox', { name: /flour/ })).not.toBeChecked();
  await mode.getByRole('button', { name: 'Previous step' }).click();
  await expect(fifthStep).toHaveAttribute('aria-current', 'step');
  await expect(fifthStep).toBeInViewport();

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(fifthStep).toHaveAttribute('aria-current', 'step');
  const returnButton = mode.getByRole('button', { name: /Return to active step 5 of 20/ });
  await expect(returnButton).toBeEnabled();
  await returnButton.click();
  await expect(fifthStep).toBeInViewport();
  await mode.getByRole('button', { name: 'Timers' }).click();
  const timerPanel = page.getByRole('dialog', { name: 'Timers' });
  await expect(timerPanel).toBeVisible();
  await timerPanel.getByRole('button', { name: 'Close' }).click();

  await mode.getByRole('button', { name: 'Exit cooking' }).click();
  await expect(page.getByRole('button', { name: 'Start cooking' })).toBeVisible();
  await expect(page.getByRole('heading', { name: recipe.title })).toBeVisible();
  expect(errors).toEqual([]);
});

test('step timer starts in one tap with recipe association and can be adjusted first', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T12:00:00Z') });
  await openCookMode(page);
  const mode = page.getByRole('region', { name: 'Cooking mode' });
  const suggestion = mode.locator('.step-timer-suggestion').filter({ hasText: 'Mix' });
  await suggestion.getByRole('button', { name: 'Start timer' }).click();
  await page.getByRole('button', { name: /Timers · 1/ }).click();
  const panel = page.getByRole('dialog', { name: 'Timers' });
  await expect(panel.getByText('Mix', { exact: true })).toBeVisible();
  await expect(panel.getByText(/Synthetic Long Cook · Step 1/)).toBeVisible();
  await expect(panel.getByLabel('Mix remaining')).toHaveText('5:00');
  await panel.getByRole('button', { name: 'Pause' }).click();
  await expect(panel.getByLabel('Mix remaining')).toHaveText('Paused · 5:00');
  await panel.getByRole('button', { name: 'Resume' }).click();
  await page.clock.fastForward(300_000);
  await expect(panel.getByLabel('Mix remaining')).toHaveText('Finished');
  await panel.getByRole('button', { name: 'Dismiss' }).click();
  await expect(panel.getByText('No timers yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await suggestion.getByRole('button', { name: 'Adjust' }).click();
  const adjusted = page.getByRole('dialog', { name: 'Timers' });
  await expect(adjusted.getByLabel('Name')).toHaveValue('Mix');
  await expect(adjusted.getByLabel('Seconds')).toHaveValue('300');
  await adjusted.getByLabel('Seconds').fill('30');
  await adjusted.getByRole('button', { name: 'Start timer' }).click();
  await expect(adjusted.getByLabel('Mix remaining')).toHaveText('0:30');
});

test('global manual timers work without a recipe and persist through reload', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T12:00:00Z') });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === '/api/recipes/search') return route.fulfill({ json: { items: [], total: 0, allTotal: 0, categories: [], tags: [], categoryIdentities: {} } });
    return route.abort();
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Timers' }).first().click();
  let panel = page.getByRole('dialog', { name: 'Timers' });
  await panel.getByLabel('Name').fill('Legacy manual timer');
  await panel.getByLabel('Seconds').fill('120');
  await panel.getByRole('button', { name: 'Start timer' }).click();
  await expect(panel.getByLabel('Legacy manual timer remaining')).toHaveText('2:00');
  await page.reload();
  await page.getByRole('button', { name: 'Timers' }).first().click();
  panel = page.getByRole('dialog', { name: 'Timers' });
  await expect(panel.getByLabel('Legacy manual timer remaining')).toHaveText('2:00');
  await panel.getByRole('button', { name: 'Cancel' }).click();
});

test('timer storage failures remain visible while manual timers work in memory', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('blocked', 'SecurityError'); } }));
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === '/api/recipes/search') return route.fulfill({ json: { items: [], total: 0, allTotal: 0, categories: [], tags: [], categoryIdentities: {} } });
    return route.abort();
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Timers' }).first().click();
  const panel = page.getByRole('dialog', { name: 'Timers' });
  await expect(panel.getByText(/Timers will stay in memory/)).toBeVisible();
  await panel.getByLabel('Name').fill('In-memory timer');
  await panel.getByRole('button', { name: 'Start timer' }).click();
  await expect(panel.getByLabel('In-memory timer remaining')).toBeVisible();
});

test('foreground expiry requests audible alarm after explicit sound activation', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T12:00:00Z') });
  await page.addInitScript(() => {
    (window as Window & { __beeps?: number }).__beeps = 0;
    class FakeAudioContext {
      state = 'suspended'; currentTime = 0; destination = {};
      async resume() { this.state = 'running'; }
      createOscillator() { return { frequency: { value: 0 }, connect() {}, start: () => { (window as Window & { __beeps?: number }).__beeps! += 1; }, stop() {} }; }
      createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    }
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: FakeAudioContext });
  });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === '/api/recipes/search') return route.fulfill({ json: { items: [], total: 0, allTotal: 0, categories: [], tags: [], categoryIdentities: {} } });
    return route.abort();
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Timers' }).first().click();
  const panel = page.getByRole('dialog', { name: 'Timers' });
  await panel.getByRole('button', { name: 'Enable alarm sound' }).click();
  await expect(panel.getByText(/Alarm sound is enabled/)).toBeVisible();
  await panel.getByLabel('Name').fill('Short foreground timer');
  await panel.getByLabel('Seconds').fill('1');
  await panel.getByRole('button', { name: 'Start timer' }).click();
  await page.clock.fastForward(1_250);
  await expect(panel.getByLabel('Short foreground timer remaining')).toHaveText('Finished');
  await expect.poll(() => page.evaluate(() => (window as Window & { __beeps?: number }).__beeps)).toBe(2);
});

test('screen wake opt-in reacquires on visibility and releases on exit without persisting', async ({ page }) => {
  await page.addInitScript(() => {
    const state = window as Window & { __wakeRequests?: number; __wakeReleases?: number; __setVisibility?: (value: DocumentVisibilityState) => void };
    let visibility: DocumentVisibilityState = 'visible';
    state.__wakeRequests = 0; state.__wakeReleases = 0;
    state.__setVisibility = value => { visibility = value; document.dispatchEvent(new Event('visibilitychange')); };
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => {
      state.__wakeRequests! += 1;
      const listeners = new Set<() => void>();
      return { addEventListener: (_type: string, listener: () => void) => listeners.add(listener), release: async () => { state.__wakeReleases! += 1; for (const listener of listeners) listener(); } };
    } } });
  });
  await openCookMode(page);
  const wakeButton = page.getByRole('button', { name: 'Keep screen awake' });
  const wakeStatus = page.locator('.screen-wake-control').getByRole('status');
  await wakeButton.click();
  await expect(wakeStatus).toContainText('Screen wake is active while this tab stays visible');
  await expect(page.getByRole('button', { name: 'Turn off screen wake' })).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => (window as Window & { __wakeRequests: number }).__wakeRequests)).toBe(1);

  await page.evaluate(() => (window as Window & { __setVisibility: (value: DocumentVisibilityState) => void }).__setVisibility('hidden'));
  await expect(wakeStatus).toContainText('paused while this tab is hidden');
  expect(await page.evaluate(() => (window as Window & { __wakeReleases: number }).__wakeReleases)).toBe(1);
  await page.evaluate(() => (window as Window & { __setVisibility: (value: DocumentVisibilityState) => void }).__setVisibility('visible'));
  await expect(wakeStatus).toContainText('Screen wake is active while this tab stays visible');
  expect(await page.evaluate(() => (window as Window & { __wakeRequests: number }).__wakeRequests)).toBe(2);

  await page.getByRole('button', { name: 'Exit cooking' }).click();
  await expect(page.getByRole('button', { name: 'Start cooking' })).toBeVisible();
  expect(await page.evaluate(() => (window as Window & { __wakeReleases: number }).__wakeReleases)).toBe(2);
  await page.getByRole('button', { name: 'Start cooking' }).click();
  await expect(page.getByRole('button', { name: 'Keep screen awake' })).toHaveAttribute('aria-pressed', 'false');
  await page.reload();
  await openCookMode(page);
  await expect(page.getByRole('button', { name: 'Keep screen awake' })).toHaveAttribute('aria-pressed', 'false');
});

test('screen wake lock reports unsupported and denied browser states clearly', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => { throw new DOMException('Denied', 'NotAllowedError'); } } }));
  await openCookMode(page);
  const wakeStatus = page.locator('.screen-wake-control').getByRole('status');
  await page.getByRole('button', { name: 'Keep screen awake' }).click();
  await expect(wakeStatus).toContainText('Screen wake could not be enabled. The screen may sleep normally.');

  await page.reload();
  await page.addInitScript(() => Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: undefined }));
  await openCookMode(page);
  await page.getByRole('button', { name: 'Keep screen awake' }).click();
  await expect(page.locator('.screen-wake-control').getByRole('status')).toContainText('Screen wake lock is not available in this browser.');
});

test('short landscape cook mode keeps wake and timer controls clear of floating actions', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await openCookMode(page);
  await page.getByRole('button', { name: 'Session settings' }).click();
  await expect(page.getByRole('button', { name: 'Keep screen awake' })).toBeVisible();
  await expect(page.locator('.global-timer-trigger')).toBeHidden();
  await expect(page.locator('.timer-nav-link')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Cooking controls' })).toBeVisible();
  const overflow = await page.evaluate(() => Array.from(document.querySelectorAll('*')).filter(element => { const bounds = element.getBoundingClientRect(); return bounds.left < -1 || bounds.right > innerWidth + 1; }).map(element => { const bounds = element.getBoundingClientRect(); return `${element.tagName.toLowerCase()}.${String(element.className).replaceAll(' ', '.')}[${element.textContent?.trim().slice(0, 30)}] ${Math.round(bounds.left)}..${Math.round(bounds.right)} parent=${element.parentElement?.className}`; }));
  expect(overflow, JSON.stringify(overflow)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('cook-mode-short-landscape.png'), fullPage: true });
});

test('mobile cook mode anchors one five-control toolbar and moves session actions into the header', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => ({ addEventListener() {}, release: async () => undefined }) } }));
  await openCookMode(page);
  const mode = page.getByRole('region', { name: 'Cooking mode' });
  const controls = mode.getByRole('navigation', { name: 'Cooking controls' });
  await expect(controls).toBeVisible();
  const buttons = controls.getByRole('button');
  await expect(buttons).toHaveCount(5);
  await expect(buttons.nth(0)).toHaveAccessibleName(/Ingredients 0 of \d+ checked/);
  await expect(buttons.nth(1)).toHaveAccessibleName('Previous step');
  await expect(buttons.nth(1)).toBeDisabled();
  await expect(buttons.nth(2)).toHaveAccessibleName(/Return to active step 1 of 20/);
  await expect(buttons.nth(3)).toHaveAccessibleName('Next step');
  await expect(buttons.nth(4)).toHaveAccessibleName('Timers');
  await expect(mode.getByRole('button', { name: 'Exit cooking' })).toBeVisible();
  await expect(mode.locator('.cook-mode-header-actions')).toBeHidden();
  await expect(mode.getByRole('button', { name: 'Session settings' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('cook-mode-mobile-toolbar.png'), fullPage: true });

  await buttons.nth(3).click();
  const secondStep = mode.getByRole('button', { name: /Synthetic step 2/ });
  await expect(secondStep).toHaveAttribute('aria-current', 'step');
  await expect(buttons.nth(2)).toHaveText('2 / 20');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(buttons.nth(2)).toHaveAccessibleName(/currently off screen/);
  const toolbarTop = await controls.evaluate(element => element.getBoundingClientRect().top);
  expect(toolbarTop).toBeLessThan(2);
  await buttons.nth(2).click();
  await expect(secondStep).toBeInViewport();

  await mode.locator('.step-timer-suggestion').filter({ hasText: 'Mix' }).getByRole('button', { name: 'Start timer' }).click();
  await expect(buttons.nth(4)).toHaveAccessibleName('Timers, 1 running');
  await buttons.nth(4).click();
  await expect(page.getByRole('dialog', { name: 'Timers' })).toBeVisible();
  await page.getByRole('dialog', { name: 'Timers' }).getByRole('button', { name: 'Close' }).click();

  await mode.getByRole('button', { name: 'Session settings' }).click();
  const wakeButton = page.getByRole('button', { name: 'Keep screen awake' });
  await expect(wakeButton).toBeVisible();
  await wakeButton.click();
  await expect(page.locator('.cook-session-settings-panel').getByRole('status')).toContainText('Screen wake is active');
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath('cook-mode-mobile-toolbar-dark.png'), fullPage: true });
  await mode.getByRole('button', { name: 'Exit cooking' }).click();
  await expect(page.getByRole('button', { name: 'Start or resume cooking' })).toBeVisible();
});

test('v3 method projection hides other additions and preserves method progress across confirmed switches', async ({ page }) => {
  const payload = JSON.parse(await readFile(new URL('../../../contracts/fixture-v3-synthetic.json', import.meta.url), 'utf8'));
  const sourceRecord = { id: recipeId, revision: 1, payload };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === `/api/recipes/${recipeId}`) return route.fulfill({ json: sourceRecord });
    return route.abort();
  });
  await page.goto(`/?recipe=${recipeId}`);
  const method = page.getByRole('combobox', { name: 'Cooking method' });
  await expect(method).toHaveValue('oven');
  await expect(page.getByText('pecan chips')).toHaveCount(0);
  await page.getByRole('button', { name: 'Start cooking' }).click();
  const mode = page.getByRole('region', { name: 'Cooking mode' });
  await mode.getByRole('button', { name: /Roast in the convection oven/ }).click();
  await mode.getByRole('checkbox', { name: /tomatoes/ }).check();
  await mode.getByRole('combobox', { name: 'Cooking method' }).selectOption('smoked');
  await page.getByRole('dialog', { name: 'Switch cooking method?' }).getByRole('button', { name: 'Switch method' }).click();
  await expect(mode.getByRole('checkbox', { name: /tomatoes/ })).toBeChecked();
  await expect(mode.getByRole('checkbox', { name: /pecan chips/ })).toBeVisible();
  await expect(mode.getByRole('button', { name: /Smoke over pecan chips/ })).toBeVisible();
  await mode.getByRole('checkbox', { name: /pecan chips/ }).check();
  await mode.getByRole('combobox', { name: 'Cooking method' }).selectOption('oven');
  await page.getByRole('dialog', { name: 'Switch cooking method?' }).getByRole('button', { name: 'Switch method' }).click();
  await expect(mode.getByRole('button', { name: /Roast in the convection oven/ })).toHaveAttribute('aria-current', 'step');
  await mode.getByRole('combobox', { name: 'Cooking method' }).selectOption('smoked');
  await page.getByRole('dialog', { name: 'Switch cooking method?' }).getByRole('button', { name: 'Switch method' }).click();
  await expect(mode.getByRole('checkbox', { name: /pecan chips/ })).toBeChecked();
});

test('reload preserves a nondefault method-only active marker instead of migrating the default fallback over it', async ({ page }) => {
  const payload = JSON.parse(await readFile(new URL('../../../contracts/fixture-v3-synthetic.json', import.meta.url), 'utf8'));
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === `/api/recipes/${recipeId}`) return route.fulfill({ json: { id: recipeId, revision: 1, payload } });
    return route.abort();
  });
  await page.goto(`/?recipe=${recipeId}`);
  await page.getByRole('button', { name: 'Start cooking' }).click();
  const mode = page.getByRole('region', { name: 'Cooking mode' });
  await mode.getByRole('combobox', { name: 'Cooking method' }).selectOption('smoked');
  await page.getByRole('dialog', { name: 'Switch cooking method?' }).getByRole('button', { name: 'Switch method' }).click();
  const smokedStep = mode.getByRole('button', { name: /Smoke over pecan chips/ });
  await smokedStep.click();
  await expect(smokedStep).toHaveAttribute('aria-current', 'step');
  await page.getByRole('button', { name: 'Exit cooking' }).click();
  await page.reload();
  await expect(page.getByLabel('Cooking method')).toHaveValue('smoked');
  await page.getByRole('button', { name: 'Start cooking' }).click();
  const resumed = page.getByRole('region', { name: 'Cooking mode' });
  await expect(resumed.getByRole('button', { name: /Smoke over pecan chips/ })).toHaveAttribute('aria-current', 'step');
});

test('first v1 session migrates onto the default method when no method progress exists yet', async ({ page }) => {
  const payload = JSON.parse(await readFile(new URL('../../../contracts/fixture-v3-synthetic.json', import.meta.url), 'utf8'));
  await page.addInitScript(({ id }) => localStorage.setItem(`mise.cookSession.v1.${encodeURIComponent(id)}`, JSON.stringify({ version: 1, recipeId: id, recipeRevision: 1, activeStepId: 'prep', checkedIngredientIds: ['tomato'], targetServings: '4' })), { id: recipeId });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === `/api/recipes/${recipeId}`) return route.fulfill({ json: { id: recipeId, revision: 1, payload } });
    return route.abort();
  });
  await page.goto(`/?recipe=${recipeId}`);
  await expect(page.getByLabel('Cooking method')).toHaveValue('oven');
  await page.getByRole('button', { name: 'Start cooking' }).click();
  const mode = page.getByRole('region', { name: 'Cooking mode' });
  await expect(mode.getByRole('button', { name: /Prepare the shared base/ })).toHaveAttribute('aria-current', 'step');
  await expect(mode.getByRole('checkbox', { name: /tomatoes/ })).toBeChecked();
});

test('finished timer alert stays visible after closing the panel and switching recipes without sound', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T12:00:00Z') });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === '/api/recipes/search') return route.fulfill({ json: { items: [], total: 0, allTotal: 0, categories: [], tags: [], categoryIdentities: {} } });
    if (path === `/api/recipes/${recipeId}`) return route.fulfill({ json: record });
    return route.abort();
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Timers' }).first().click();
  const panel = page.getByRole('dialog', { name: 'Timers' });
  await panel.getByLabel('Name').fill('Visible finished alert');
  await panel.getByLabel('Seconds').fill('5');
  await panel.getByRole('button', { name: 'Start timer' }).click();
  await panel.getByRole('button', { name: 'Close' }).click();
  await page.goto(`/?recipe=${recipeId}`);
  await expect(page.getByRole('button', { name: 'Start cooking' })).toBeVisible();
  await page.clock.fastForward(5_000);
  const alert = page.getByRole('status').filter({ hasText: '1 timer finished' });
  await expect(alert).toBeVisible();
  await expect(page.locator('.timer-nav-link')).toContainText('1 finished');
  await expect(page.locator('.global-timer-trigger')).toContainText('1 finished');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(alert).toBeVisible();
  await expect(page.locator('.mobile-timer-button')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await alert.getByRole('button', { name: 'Review timers' }).click();
  await expect(page.getByRole('dialog', { name: 'Timers' }).getByLabel('Visible finished alert remaining')).toHaveText('Finished');
  await page.getByRole('dialog', { name: 'Timers' }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(alert).toBeHidden();
});

test('one-tap suggestion failures explain invalid input and the global timer limit', async ({ page }) => {
  const invalidRecord = structuredClone(record);
  invalidRecord.payload.recipe.instructionGroups[0].steps[0].timerSuggestions = [{ id: 'invalid-suggestion', label: 'Invalid timer', seconds: 0 }];
  await openCookMode(page, invalidRecord);
  const mode = page.getByRole('region', { name: 'Cooking mode' });
  await mode.getByRole('button', { name: 'Start timer' }).click();
  await expect(mode.locator('.cook-timer-error')).toContainText('Timer not started: Enter a duration');

  const fullStorage = Array.from({ length: 100 }, (_, index) => createKitchenTimer({ label: `Existing ${index}`, seconds: 3600 }, Date.now(), `existing-${index}`, 'fixture'));
  await page.addInitScript(value => localStorage.setItem('mise.kitchenTimers.v1', value), JSON.stringify(fullStorage));
  await openCookMode(page);
  const fullMode = page.getByRole('region', { name: 'Cooking mode' });
  await fullMode.getByRole('button', { name: 'Start timer' }).click();
  await expect(fullMode.locator('.cook-timer-error')).toContainText('100 timers');
});

test('two tabs reconcile timer additions, updates and removals without storage echo', async ({ page }) => {
  const context = page.context();
  const pageTwo = await context.newPage();
  const watchScript = () => {
    const state = window as Window & { __timerWrites?: number; __timerEvents?: number };
    state.__timerWrites = 0; state.__timerEvents = 0;
    const originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) { if (key.startsWith('mise.kitchenTimers.v1')) state.__timerWrites! += 1; return originalSetItem.call(this, key, value); };
    addEventListener('storage', event => { if (event.key?.startsWith('mise.kitchenTimers.v1')) state.__timerEvents! += 1; });
  };
  await page.addInitScript(watchScript);
  await pageTwo.addInitScript(watchScript);
  const routeApi = (target: import('@playwright/test').Page) => target.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === '/api/recipes/search') return route.fulfill({ json: { items: [], total: 0, allTotal: 0, categories: [], tags: [], categoryIdentities: {} } });
    return route.abort();
  });
  await routeApi(page); await routeApi(pageTwo);
  await page.goto('/'); await pageTwo.goto('/');
  await page.getByRole('button', { name: 'Timers' }).first().click();
  const panelOne = page.getByRole('dialog', { name: 'Timers' });
  await panelOne.getByLabel('Name').fill('First tab timer'); await panelOne.getByRole('button', { name: 'Start timer' }).click();
  await pageTwo.getByRole('button', { name: /Timers/ }).first().click();
  const panelTwo = pageTwo.getByRole('dialog', { name: 'Timers' });
  await expect(panelTwo.getByLabel('First tab timer remaining')).toBeVisible();
  await panelTwo.getByLabel('Name').fill('Second tab timer'); await panelTwo.getByRole('button', { name: 'Start timer' }).click();
  await expect(panelOne.getByLabel('Second tab timer remaining')).toBeVisible();
  await panelOne.locator('.timer-card').filter({ hasText: 'Second tab timer' }).getByRole('button', { name: 'Pause' }).click();
  await expect(panelTwo.getByLabel('Second tab timer remaining')).toContainText('Paused');
  await panelTwo.locator('.timer-card').filter({ hasText: 'First tab timer' }).getByRole('button', { name: 'Cancel' }).click();
  await expect(panelOne.getByLabel('First tab timer remaining')).toHaveCount(0);
  await page.waitForTimeout(300);
  const writes = await Promise.all([page.evaluate(() => (window as Window & { __timerWrites: number }).__timerWrites), pageTwo.evaluate(() => (window as Window & { __timerWrites: number }).__timerWrites)]);
  await page.waitForTimeout(500);
  expect(await Promise.all([page.evaluate(() => (window as Window & { __timerWrites: number }).__timerWrites), pageTwo.evaluate(() => (window as Window & { __timerWrites: number }).__timerWrites)])).toEqual(writes);
  expect(await page.evaluate(() => (window as Window & { __timerEvents: number }).__timerEvents)).toBeLessThan(10);
  await pageTwo.close();
});

test('two tabs repair a stale snapshot durably so it survives reload', async ({ page }) => {
  const context = page.context();
  const pageTwo = await context.newPage();
  const routeApi = (target: import('@playwright/test').Page) => target.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (path === '/api/recipes/search') return route.fulfill({ json: { items: [], total: 0, allTotal: 0, categories: [], tags: [], categoryIdentities: {} } });
    return route.abort();
  });
  await routeApi(page); await routeApi(pageTwo);
  await page.goto('/'); await pageTwo.goto('/');
  await page.getByRole('button', { name: 'Timers' }).first().click();
  const panelOne = page.getByRole('dialog', { name: 'Timers' });
  await panelOne.getByLabel('Name').fill('Durable first timer'); await panelOne.getByRole('button', { name: 'Start timer' }).click();
  await pageTwo.getByRole('button', { name: /Timers/ }).first().click();
  const panelTwo = pageTwo.getByRole('dialog', { name: 'Timers' });
  await expect(panelTwo.getByLabel('Durable first timer remaining')).toBeVisible();
  await panelTwo.getByLabel('Name').fill('Durable second timer'); await panelTwo.getByRole('button', { name: 'Start timer' }).click();
  await expect(panelOne.getByLabel('Durable second timer remaining')).toBeVisible();

  await pageTwo.evaluate(() => {
    const key = 'mise.kitchenTimers.v1';
    const timers = JSON.parse(localStorage.getItem(key) || '[]');
    localStorage.setItem(key, JSON.stringify(timers.filter((timer: { label: string }) => timer.label === 'Durable second timer')));
  });
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mise.kitchenTimers.v1') || '[]').length)).toBe(2);
  await pageTwo.reload();
  await pageTwo.getByRole('button', { name: /Timers/ }).first().click();
  const reloadedPanel = pageTwo.getByRole('dialog', { name: 'Timers' });
  await expect(reloadedPanel.getByLabel('Durable first timer remaining')).toBeVisible();
  await expect(reloadedPanel.getByLabel('Durable second timer remaining')).toBeVisible();
  await pageTwo.close();
});

test('rapid suggestion starts enforce deduplication and capacity synchronously', async ({ page }) => {
  const suggestedRecord = structuredClone(record);
  suggestedRecord.payload.recipe.instructionGroups[0].steps[0].timerSuggestions = [{ id: 'rapid-suggestion', label: 'Rapid timer', seconds: 60 }];
  await openCookMode(page, suggestedRecord);
  const mode = page.getByRole('region', { name: 'Cooking mode' });
  await mode.getByRole('button', { name: 'Start timer' }).dblclick();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mise.kitchenTimers.v1') || '[]').filter((timer: { sourceKey?: string; status: string }) => timer.sourceKey?.endsWith(':rapid-suggestion') && ['running', 'paused'].includes(timer.status)).length)).toBe(1);

  await page.close();
  const capacityPage = await page.context().newPage();
  const fullStorage = Array.from({ length: 99 }, (_, index) => createKitchenTimer({ label: `Existing ${index}`, seconds: 3600 }, Date.now(), `existing-${index}`, 'fixture'));
  await capacityPage.addInitScript(value => localStorage.setItem('mise.kitchenTimers.v1', value), JSON.stringify(fullStorage));
  await openCookMode(capacityPage);
  await capacityPage.getByRole('button', { name: 'Timers' }).first().click();
  const capacityPanel = capacityPage.getByRole('dialog', { name: 'Timers' });
  await capacityPanel.getByLabel('Name').fill('Last available timer');
  await capacityPanel.getByRole('button', { name: 'Start timer' }).dblclick();
  await expect(capacityPanel.locator('.timer-card')).toHaveCount(100);
  await expect(capacityPanel.getByRole('alert')).toContainText('100 timers');
});

test('mobile ingredient sheet preserves scroll and checklist across steps, with fixed kitchen controls', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = await openCookMode(page);
  const mode = page.getByRole('region', { name: 'Cooking mode' });
  const controls = mode.getByRole('navigation', { name: 'Cooking controls' });
  const mobileControls = controls.getByRole('button');
  await expect(mobileControls).toHaveCount(5);
  await expect(mobileControls.nth(0)).toHaveAccessibleName(/Ingredients 0 of \d+ checked/);
  await expect(mobileControls.nth(1)).toHaveAccessibleName('Previous step');
  await expect(mobileControls.nth(2)).toHaveAccessibleName(/Return to active step/);
  await expect(mobileControls.nth(3)).toHaveAccessibleName('Next step');
  await expect(mobileControls.nth(4)).toHaveAccessibleName('Timers');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (const button of await controls.getByRole('button').all()) expect(await button.evaluate(element => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: testInfo.outputPath('cook-mode-mobile.png'), fullPage: true });

  const lateStep = mode.getByRole('button', { name: /Synthetic finishing step 7/ });
  await lateStep.scrollIntoViewIfNeeded();
  await expect.poll(() => controls.evaluate(element => Math.round(element.getBoundingClientRect().top))).toBe(0);
  const position = await page.evaluate(() => window.scrollY);
  await controls.getByRole('button', { name: /Ingredients/ }).click();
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
  await controls.getByRole('button', { name: 'Next step' }).click();
  await expect(mode.getByRole('button', { name: /Synthetic finishing step 8/ })).toHaveAttribute('aria-current', 'step');
  await page.evaluate(() => window.scrollTo(0, 0));
  await controls.getByRole('button', { name: 'Timers' }).click();
  const timerPanel = page.getByRole('dialog', { name: 'Timers' });
  await expect(timerPanel).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('cook-mode-timers-mobile.png'), fullPage: true });
  await timerPanel.getByRole('button', { name: 'Close' }).click();
  await expect(controls.getByRole('button', { name: /Return to active step/ })).toBeEnabled();
  await controls.getByRole('button', { name: /Return to active step/ }).click();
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

