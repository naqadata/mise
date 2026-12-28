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
    const detail = items.find(item => url.pathname === `/api/recipes/${item.id}`);
    if (detail) return route.fulfill({ json: { ...detail, revision: 1, payload: { ...detail.payload, provenance: { source: 'manual' } } } });
    errors.push(`Unexpected request: ${url.pathname}`);
    return route.abort();
  });
  return errors;
}

async function openFilters(page: Page) {
  await page.getByRole('button', { name: /Filters & sort/ }).click();
  return page.getByRole('dialog', { name: 'Filters & sort' });
}

test('grid and compact list render recipes and persist the chosen view', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const errors = await mockLibrary(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Garden soup/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Filters & sort/ })).toContainText('0');
  await expect(page.getByRole('button', { name: /Quick beans/ })).toContainText('Dinner');
  await page.screenshot({ path: testInfo.outputPath('library-grid-desktop.png'), fullPage: true });
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await expect(page.locator('.recipe-library')).toHaveClass(/recipe-library-list/);
  const desktopLinkRects = await page.locator('.recipe-card-link').evaluateAll(links => links.map(link => ({ x: link.getBoundingClientRect().x, right: link.getBoundingClientRect().right })));
  expect(Math.max(...desktopLinkRects.map(rect => rect.x)) - Math.min(...desktopLinkRects.map(rect => rect.x))).toBeLessThan(2);
  expect(desktopLinkRects.every(rect => rect.right <= 1440)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('library-list-desktop.png'), fullPage: true });
  await page.reload();
  await expect(page.locator('.recipe-library')).toHaveClass(/recipe-library-list/);
  expect(await page.evaluate(() => localStorage.getItem('mise.libraryView'))).toBe('list');
  expect(errors).toEqual([]);
});

test('mobile filter disclosure exposes category controls in a bottom sheet', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = await mockLibrary(page);
  await page.goto('/');
  await expect(page.getByRole('searchbox', { name: 'Search your recipes' })).toBeHidden();
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: 'Search your recipes' })).toBeVisible();
  await expect(page.getByLabel('Category', { exact: true })).toHaveCount(0);
  const dialog = await openFilters(page);
  const box = await page.locator('.filters-dialog').boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThan(100);
  expect(box!.y + box!.height).toBeGreaterThanOrEqual(840);
  await page.screenshot({ path: testInfo.outputPath('library-filters-mobile-open.png'), fullPage: true });
  await dialog.getByLabel('Category', { exact: true }).selectOption('dinner');
  await expect(page.getByRole('button', { name: /Garden soup/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Morning bread/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Quick beans/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Apple cake/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Filters & sort/ })).toContainText('1');
  await dialog.getByRole('button', { name: /Show 3 recipes/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'List', exact: true }).click();
  const mobileLinkRects = await page.locator('.recipe-card-link').evaluateAll(links => links.map(link => ({ x: link.getBoundingClientRect().x, right: link.getBoundingClientRect().right, cardRight: link.closest('.recipe-card')!.getBoundingClientRect().right })));
  expect(Math.max(...mobileLinkRects.map(rect => rect.x)) - Math.min(...mobileLinkRects.map(rect => rect.x))).toBeLessThan(2);
  expect(mobileLinkRects.every(rect => rect.right <= rect.cardRight)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('library-list-mobile-mixed-descriptions.png'), fullPage: true });
  await page.getByRole('button', { name: 'Categories' }).click();
  await expect(page.getByRole('button', { name: /Breakfast 1 recipes/ })).toBeVisible();
  await page.getByRole('button', { name: /Breakfast 1 recipes/ }).click();
  await expect(page.getByRole('button', { name: /Morning bread/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Garden soup/ })).toHaveCount(0);
  const reopened = await openFilters(page);
  await reopened.getByLabel('Category', { exact: true }).selectOption('strasse');
  await expect(page.getByRole('button', { name: /Apple cake/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Berry cake/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Morning bread/ })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('library-filters-mobile-results.png'), fullPage: true });
  await reopened.getByRole('button', { name: /Show 2 recipes/ }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('search filters combine normalized categories, tags and favorite IDs', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mise.favoriteIds', JSON.stringify(['soup'])));
  await mockLibrary(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search your recipes' }).fill('Garden');
  const dialog = await openFilters(page);
  await dialog.getByLabel('Category', { exact: true }).selectOption('dinner');
  await dialog.getByLabel('Tag', { exact: true }).selectOption('weeknight');
  await dialog.getByLabel('Favorites only').check();
  await expect(page.getByRole('button', { name: /Garden soup/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Bean stew/ })).toHaveCount(0);
  await expect(page.getByText('1 of 1 recipe')).toBeVisible();
});

test('filter disclosure resets criteria without clearing search or view and supports Escape and outside dismissal', async ({ page }, testInfo) => {
  await mockLibrary(page);
  await page.route('**/api/recipes/search', async route => {
    await page.waitForTimeout(350);
    await route.fallback();
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Garden soup/ })).toBeVisible();
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Search your recipes' });
  await search.fill('Garden');
  await page.getByRole('button', { name: 'List', exact: true }).click();
  const dialog = await openFilters(page);
  await expect(dialog.getByRole('status')).toHaveText('Updating recipe count…');
  await expect(dialog.getByRole('status')).toHaveText('1 recipe');
  const box = await page.locator('.filters-dialog').boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThan(750);
  await page.screenshot({ path: testInfo.outputPath('library-filters-desktop-open.png') });
  await dialog.getByLabel('Category', { exact: true }).selectOption('dinner');
  await dialog.getByLabel('Maximum total minutes').fill('30');
  await expect(page.getByRole('button', { name: /Filters & sort/ })).toContainText('2');
  await dialog.getByLabel('Sort recipes', { exact: true }).selectOption('time');
  await dialog.getByRole('button', { name: 'Reset filters' }).click();
  await expect(dialog.getByLabel('Category', { exact: true })).toHaveValue('');
  await expect(dialog.getByLabel('Maximum total minutes')).toHaveValue('');
  await expect(dialog.getByLabel('Sort recipes', { exact: true })).toHaveValue('relevance');
  await expect(search).toHaveValue('Garden');
  await expect(page.locator('.recipe-library')).toHaveClass(/recipe-library-list/);
  await expect(page.getByRole('button', { name: /Filters & sort/ })).toContainText('0');
  await dialog.getByLabel('Category', { exact: true }).selectOption('breakfast');
  await expect(page.getByRole('heading', { name: 'No recipes match' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Reset filters' }).click();
  await expect(page.getByRole('button', { name: /Garden soup/ })).toBeVisible();
  await expect(search).toHaveValue('Garden');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Filters & sort/ })).toBeFocused();
  const reopened = await openFilters(page);
  await reopened.getByLabel('Tag', { exact: true }).selectOption('weeknight');
  await page.locator('.filters-overlay').click({ position: { x: 12, y: 12 } });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const finalDialog = await openFilters(page);
  await expect(finalDialog.getByLabel('Tag', { exact: true })).toHaveValue('weeknight');
  await finalDialog.getByRole('button', { name: /Show 1 recipe/ }).click();
  await page.locator('.sidebar').getByLabel('Theme').selectOption('dark');
  const darkDialog = await openFilters(page);
  await page.screenshot({ path: testInfo.outputPath('library-filters-desktop-dark.png') });
  await darkDialog.getByRole('button', { name: /Show 1 recipe/ }).click();
});

test('favorites persist across library, detail, reload, and recent navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockLibrary(page);
  await page.goto('/');
  await page.locator('.recipe-card').filter({ hasText: 'Garden soup' }).getByRole('button', { name: 'Add to favorites' }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('mise.favoriteIds'))).toBe('["soup"]');
  await page.getByRole('button', { name: 'Favorites', exact: true }).click();
  await expect(page.getByRole('button', { name: /Garden soup/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Morning bread/ })).toHaveCount(0);
  await page.getByRole('button', { name: /Garden soup/ }).click();
  await page.getByRole('button', { name: 'Remove favorite' }).click();
  await page.getByRole('button', { name: 'Back to cookbook' }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('mise.favoriteIds'))).toBe('[]');
  await page.reload();
  await expect(page.getByRole('button', { name: /Garden soup/ })).toBeVisible();
  await page.getByRole('button', { name: 'Recently added', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Recently added' })).toBeVisible();
});

test('favorite storage failure preserves state and can be retried', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, '__failFavoriteSave', { value: true, writable: true });
    const nativeSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'mise.favoriteIds' && (window as Window & { __failFavoriteSave?: boolean }).__failFavoriteSave) throw new DOMException('blocked', 'QuotaExceededError');
      nativeSetItem.call(this, key, value);
    };
  });
  await mockLibrary(page);
  await page.goto('/');
  const card = page.locator('.recipe-card').filter({ hasText: 'Garden soup' });
  await card.getByRole('button', { name: 'Add to favorites' }).click();
  await expect(page.getByRole('alert')).toContainText('could not be saved');
  await expect(card.getByRole('button', { name: 'Add to favorites' })).toHaveAttribute('aria-pressed', 'false');
  await page.evaluate(() => { (window as Window & { __failFavoriteSave?: boolean }).__failFavoriteSave = false; });
  await card.getByRole('button', { name: 'Add to favorites' }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('mise.favoriteIds'))).toBe('["soup"]');
});

test('Favorites and Recently added use section criteria for every page with combined filters', async ({ page }) => {
  const items = Array.from({ length: 205 }, (_, index) => ({
    id: `page-${String(index).padStart(3, '0')}`,
    payload: { recipe: { ...source.recipe, title: `Paged recipe ${String(index).padStart(3, '0')}`, category: 'Dinner', tags: ['weeknight'] } },
  })).reverse();
  const allIds = items.map(item => item.id);
  const favorites = allIds.slice(0, 105);
  const requests: Record<string, unknown>[] = [];
  await page.addInitScript(ids => localStorage.setItem('mise.favoriteIds', JSON.stringify(ids)), favorites);
  await page.route('**/api/health', route => route.fulfill({ json: { service: 'mise-api', status: 'ok' } }));
  await page.route('**/api/recipes/search', route => {
    const criteria = route.request().postDataJSON() as Record<string, unknown>;
    requests.push(criteria);
    let matches = items;
    if (criteria.category) matches = matches.filter(item => item.payload.recipe.category === 'Dinner');
    if (criteria.tag) matches = matches.filter(item => item.payload.recipe.tags?.includes('weeknight'));
    if (criteria.favorites_only) matches = matches.filter(item => (criteria.favorite_ids as string[]).includes(item.id));
    const offset = Number(criteria.offset || 0);
    return route.fulfill({ json: { items: matches.slice(offset, offset + 100), categoryIdentities: Object.fromEntries(items.map(item => [item.id, 'dinner'])), total: matches.length, allTotal: items.length, categories: [{ identity: 'dinner', label: 'Dinner', count: items.length }], tags: [{ identity: 'weeknight', label: 'weeknight', count: items.length }] } });
  });
  await page.goto('/');
  const filters = await openFilters(page);
  await filters.getByLabel('Favorites only').check();
  await filters.getByRole('button', { name: /Show 105 recipes/ }).click();
  await page.locator('.sidebar').getByRole('button', { name: 'Favorites' }).click();
  const favoriteFilters = await openFilters(page);
  await favoriteFilters.getByLabel('Category', { exact: true }).selectOption('dinner');
  await favoriteFilters.getByLabel('Tag', { exact: true }).selectOption('weeknight');
  await favoriteFilters.getByRole('button', { name: /Show 105 recipes/ }).click();
  await expect(page.getByText('100 of 105 recipes')).toBeVisible();
  await page.getByRole('button', { name: 'Load more recipes' }).click();
  await expect(page.getByText('105 of 105 recipes')).toBeVisible();
  const favoritePages = requests.filter(request => request.favorites_only === true);
  expect(favoritePages.map(request => [request.offset, request.category, request.tag])).toContainEqual([0, 'dinner', 'weeknight']);
  expect(favoritePages.map(request => [request.offset, request.category, request.tag])).toContainEqual([100, 'dinner', 'weeknight']);
  expect(favoritePages.every(request => (request.favorite_ids as string[]).length === 105)).toBe(true);

  const recentRequest = page.waitForRequest(request => request.url().includes('/api/recipes/search') && request.postDataJSON()?.sort === 'added' && request.postDataJSON()?.offset === 0);
  await page.locator('.sidebar').getByRole('button', { name: 'Recently added' }).click();
  await recentRequest;
  await expect.poll(() => (requests.findLast(request => request.sort === 'added' && request.offset === 0) as Record<string, unknown> | undefined)?.favorites_only, { message: JSON.stringify(requests.slice(-5)) }).toBe(false);
  await expect(page.getByRole('button', { name: /Paged recipe 204/ })).toBeVisible();
  const recentFilters = await openFilters(page);
  await expect(recentFilters.getByLabel('Favorites only', { exact: true })).toHaveCount(0);
  await expect(recentFilters.getByLabel('Sort recipes', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Filters & sort/ })).toContainText('2');
  await recentFilters.getByRole('button', { name: /Show 205 recipes/ }).click();
  expect((requests.at(-1) as Record<string, unknown>).sort).toBe('added');
  expect((requests.at(-1) as Record<string, unknown>).favorites_only, JSON.stringify(requests.slice(-5))).toBe(false);
  expect((requests.at(-1) as Record<string, unknown>).favorite_ids).toEqual([]);
  await page.getByRole('button', { name: 'Load more recipes' }).click();
  await expect(page.getByText('200 of 205 recipes')).toBeVisible();
  const recentPages = requests.filter(request => request.sort === 'added');
  expect(recentPages.map(request => [request.offset, request.category, request.tag])).toContainEqual([0, 'dinner', 'weeknight']);
  expect(recentPages.map(request => [request.offset, request.category, request.tag])).toContainEqual([100, 'dinner', 'weeknight']);
  expect(recentPages.every(request => request.favorites_only === false && JSON.stringify(request.favorite_ids) === '[]')).toBe(true);
});

test('explicit return refreshes a paged Favorites list after unfavoriting and restores scroll after response', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const items = Array.from({ length: 120 }, (_, index) => ({ id: `return-${String(index).padStart(3, '0')}`, payload: { recipe: { ...source.recipe, title: `Return recipe ${String(index).padStart(3, '0')}`, category: 'Dinner' } } }));
  const favoriteIds = items.map(item => item.id);
  let searchCount = 0;
  let releaseReturn!: () => void;
  const delayedReturn = new Promise<void>(resolve => { releaseReturn = resolve; });
  await page.addInitScript(ids => localStorage.setItem('mise.favoriteIds', JSON.stringify(ids)), favoriteIds);
  await page.route('**/api/health', route => route.fulfill({ json: { service: 'mise-api', status: 'ok' } }));
  await page.route('**/api/recipes/search', async route => {
    searchCount += 1;
    const criteria = route.request().postDataJSON();
    if (searchCount === 4 && criteria.favorites_only) await delayedReturn;
    const matches = items.filter(item => !criteria.favorites_only || (criteria.favorite_ids as string[]).includes(item.id));
    const offset = Number(criteria.offset || 0);
    return route.fulfill({ json: { items: matches.slice(offset, offset + 100), categoryIdentities: {}, total: matches.length, allTotal: items.length, categories: [{ identity: 'dinner', label: 'Dinner', count: items.length }], tags: [] } });
  });
  await page.route('**/api/recipes/return-*', route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)!;
    const item = items.find(candidate => candidate.id === id);
    if (item) return route.fulfill({ json: { ...item, revision: 1, payload: { ...item.payload, provenance: {} } } });
    return route.abort();
  });
  await page.goto('/');
  const favoritesResponse = page.waitForResponse(response => response.url().includes('/api/recipes/search') && response.request().postDataJSON()?.favorites_only === true && response.request().postDataJSON()?.offset === 0);
  await page.getByRole('button', { name: 'Favorites', exact: true }).click();
  await favoritesResponse;
  await expect(page.getByText('100 of 120 recipes')).toBeVisible();
  await page.getByRole('button', { name: 'Load more recipes' }).click();
  await expect(page.getByText('120 of 120 recipes')).toBeVisible();
  const target = page.getByRole('button', { name: /Return recipe 105/ });
  await target.scrollIntoViewIfNeeded();
  const savedScroll = await page.evaluate(() => window.scrollY);
  await target.click();
  await page.getByRole('button', { name: 'Remove favorite' }).click();
  await page.getByRole('button', { name: 'Back to cookbook' }).click();
  await expect(page.getByRole('heading', { name: 'Favorites' })).toBeVisible();
  await expect(target).toBeVisible();
  releaseReturn();
  await expect(page.getByRole('button', { name: /Return recipe 105/ })).toHaveCount(0);
  await expect(page.getByText('119 of 119 recipes')).toBeVisible();
  expect(Math.abs(await page.evaluate(() => window.scrollY) - savedScroll)).toBeLessThan(300);
});

test('browser back refreshes Recently added pages and restores scroll after delayed results', async ({ page }) => {
  const items = Array.from({ length: 120 }, (_, index) => ({ id: `back-${String(index).padStart(3, '0')}`, payload: { recipe: { ...source.recipe, title: `Back recipe ${String(index).padStart(3, '0')}`, category: 'Dinner' } } }));
  let searchCount = 0;
  let releaseReturn!: () => void;
  const delayedReturn = new Promise<void>(resolve => { releaseReturn = resolve; });
  await page.route('**/api/health', route => route.fulfill({ json: { service: 'mise-api', status: 'ok' } }));
  await page.route('**/api/recipes/search', async route => {
    searchCount += 1;
    const criteria = route.request().postDataJSON();
    if (searchCount === 4) await delayedReturn;
    const offset = Number(criteria.offset || 0);
    return route.fulfill({ json: { items: items.slice(offset, offset + 100), categoryIdentities: {}, total: items.length, allTotal: items.length, categories: [], tags: [] } });
  });
  await page.route('**/api/recipes/back-*', route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)!;
    const item = items.find(candidate => candidate.id === id);
    if (item) return route.fulfill({ json: { ...item, revision: 1, payload: { ...item.payload, provenance: {} } } });
    return route.abort();
  });
  await page.goto('/');
  const recentResponse = page.waitForResponse(response => response.url().includes('/api/recipes/search') && response.request().postDataJSON()?.sort === 'added' && response.request().postDataJSON()?.offset === 0);
  await page.locator('.sidebar').getByRole('button', { name: 'Recently added' }).click();
  await recentResponse;
  await expect(page.getByText('100 of 120 recipes')).toBeVisible();
  await page.getByRole('button', { name: 'Load more recipes' }).click();
  await expect(page.getByText('120 of 120 recipes')).toBeVisible();
  const target = page.getByRole('button', { name: /Back recipe 105/ });
  await target.scrollIntoViewIfNeeded();
  const savedScroll = await page.evaluate(() => window.scrollY);
  await target.click();
  await expect(page.getByRole('heading', { name: 'Back recipe 105' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Recently added' })).toBeVisible();
  await expect(target).toBeVisible();
  releaseReturn();
  await expect(page.getByRole('button', { name: /Back recipe 105/ })).toBeVisible();
  await expect(page.getByText('120 of 120 recipes')).toBeVisible();
  expect(Math.abs(await page.evaluate(() => window.scrollY) - savedScroll)).toBeLessThan(300);
});

test('filters remain open through refresh and support successive changes', async ({ page }) => {
  await mockLibrary(page);
  await page.route('**/api/recipes/search', async route => {
    await page.waitForTimeout(350);
    await route.fallback();
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Garden soup/ })).toBeVisible();
  const dialog = await openFilters(page);
  const maxMinutes = dialog.getByLabel('Maximum total minutes');
  await maxMinutes.focus();
  await maxMinutes.fill('30');
  await expect(page.getByRole('status').filter({ hasText: 'Loading your recipes' })).toBeVisible();
  await expect(dialog.getByRole('status')).toHaveText('Updating recipe count…');
  await expect(dialog.getByRole('button', { name: 'Updating…' })).toBeDisabled();
  await expect(maxMinutes).toBeFocused();
  await maxMinutes.fill('45');
  await expect(maxMinutes).toBeFocused();
  await dialog.getByLabel('Sort recipes', { exact: true }).selectOption('time');
  await dialog.getByLabel('Category', { exact: true }).selectOption('dinner');
  await expect(page.getByRole('button', { name: /Garden soup/ })).toBeVisible();
  await expect(dialog.getByLabel('Maximum total minutes')).toHaveValue('45');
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
  await page.getByRole('button', { name: 'Search', exact: true }).click();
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
  await page.getByRole('button', { name: 'Search', exact: true }).click();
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
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search your recipes' }).fill('does not exist');
  await expect(page.getByRole('heading', { name: 'No recipes match' })).toBeVisible();

  await page.unroute('**/api/recipes/search');
  await page.route('**/api/recipes/search', route => route.fulfill({ status: 503, json: { detail: 'unavailable' } }));
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('could not be loaded');
  const errorDialog = await openFilters(page);
  await expect(errorDialog.getByRole('status')).toHaveText('Recipe count unavailable');
  await expect(errorDialog.getByRole('button', { name: 'Results unavailable' })).toBeDisabled();
});

test('search disclosure retains and clears its query', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockLibrary(page);
  await page.goto('/');
  const toggle = page.getByRole('button', { name: 'Search', exact: true });
  const search = page.getByRole('searchbox', { name: 'Search your recipes' });
  await expect(search).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath('toolbar-closed.png') });
  await toggle.click();
  await expect(search).toBeFocused();
  await search.fill('Garden');
  await page.waitForTimeout(250);
  await page.screenshot({ path: testInfo.outputPath('toolbar-open.png') });
  await toggle.click();
  await expect(search).toBeHidden();
  await expect(toggle).toHaveAttribute('data-active', 'true');
  await toggle.click();
  await expect(search).toHaveValue('Garden');
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(search).toHaveValue('');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('compact toolbar fits dark desktop and mobile viewports', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('mise.theme', 'dark'));
  await mockLibrary(page);
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await page.locator(width === 320 ? '.mobile-header' : '.sidebar').getByLabel('Theme').selectOption('dark');
    await expect(page.getByRole('button', { name: 'Search', exact: true })).toBeVisible();
    const rects = await page.locator('.compact-toolbar button').evaluateAll(elements => elements.map(element => { const rect = element.getBoundingClientRect(); return { left: rect.left, right: rect.right }; }));
    expect(rects.every(rect => rect.left >= 0 && rect.right <= width)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`toolbar-dark-${width}.png`) });
  }
});
