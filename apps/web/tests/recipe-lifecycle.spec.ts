import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const fixture = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '../../contracts/fixture-synthetic-a.json'), 'utf8'));
const id = '00000000-0000-4000-8000-000000000001';
const copyId = '00000000-0000-4000-8000-000000000002';

test('duplicate requires explicit identical-copy consent and cancel makes no write', async ({ page }) => {
  let confirms = 0;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (url.pathname === '/api/taxonomy') return route.fulfill({ json: { categories: [], tags: [] } });
    if (url.pathname === '/api/recipes') return route.fulfill({ json: { items: [] } });
    if (url.pathname === `/api/recipes/${id}` || url.pathname === `/api/recipes/${copyId}`) return route.fulfill({ json: { id, revision: 7, payload: fixture } });
    if (url.pathname === '/api/imports/preview') return route.fulfill({ json: { submissionId: id, payload: route.request().postDataJSON(), duplicate: { id, title: fixture.recipe.title } } });
    if (url.pathname === '/api/imports/confirm') { confirms++; expect(route.request().postDataJSON().submission.duplicatePolicy).toBe('allow_identical'); return route.fulfill({ json: { status: 'imported', recipeId: copyId } }); }
    errors.push(`Unexpected ${url.pathname}`); return route.abort();
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/?recipe=${id}`);
  await page.locator('summary[aria-label="More recipe actions"]').click();
  await page.getByRole('button', { name: 'Duplicate' }).click();
  await expect(page.getByRole('heading', { name: 'Duplicate recipe' })).toBeVisible();
  await page.getByRole('button', { name: 'Create recipe' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'identical recipe' })).toBeVisible();
  expect(confirms).toBe(0);
  await page.getByRole('button', { name: 'Continue editing' }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(confirms).toBe(0);
  await expect(page).toHaveURL(new RegExp(`recipe=${id}`));
  await expect(page.getByRole('heading', { name: fixture.recipe.title })).toBeVisible();
  if (!(await page.getByRole('button', { name: 'Duplicate' }).isVisible())) await page.locator('summary[aria-label="More recipe actions"]').click();
  await page.getByRole('button', { name: 'Duplicate' }).click();
  await page.getByRole('button', { name: 'Create recipe' }).click();
  await page.getByRole('button', { name: 'Save another copy' }).click();
  await expect(page).toHaveURL(new RegExp(copyId));
  expect(confirms).toBe(1);
  expect(errors).toEqual([]);
});

test('delete uses the viewed revision, preserves the page on conflict, and allows cancellation', async ({ page }, testInfo) => {
  let deletes = 0;
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (url.pathname === '/api/recipes') return route.fulfill({ json: { items: [] } });
    if (url.pathname === `/api/recipes/${id}` && route.request().method() === 'GET') return route.fulfill({ json: { id, revision: 7, payload: fixture } });
    if (url.pathname === `/api/recipes/${id}` && route.request().method() === 'DELETE') { deletes++; expect(route.request().headers()['if-match']).toBe('"7"'); return route.fulfill({ status: deletes === 1 ? 409 : 204 }); }
    return route.abort();
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/?recipe=${id}`);
  await page.locator('summary[aria-label="More recipe actions"]').click();
  await expect(page.getByRole('link', { name: 'Export JSON' })).toHaveAttribute('href', `/api/recipes/${id}/export`);
  await page.getByRole('button', { name: 'Delete recipe' }).click();
  await expect(page.getByRole('dialog')).toContainText(fixture.recipe.title);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(deletes).toBe(0);
  await page.locator('summary[aria-label="More recipe actions"]').click();
  await page.getByRole('button', { name: 'Delete recipe' }).click();
  await page.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.getByRole('alert')).toContainText('changed since');
  await page.screenshot({ path: testInfo.outputPath('delete-conflict-mobile.png') });
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.locator('summary[aria-label="More recipe actions"]').click();
  await page.getByRole('button', { name: 'Delete recipe' }).click();
  await page.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.getByRole('heading', { name: 'Cookbook', level: 1 })).toBeVisible();
});

test('desktop dark dialog supports keyboard cancellation and missing source recovery', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('mise.theme', 'dark'));
  let missing = false;
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
    if (url.pathname === '/api/recipes') return route.fulfill({ json: { items: [] } });
    if (url.pathname === '/api/taxonomy') return route.fulfill({ json: { categories: [], tags: [] } });
    if (url.pathname === `/api/recipes/${id}`) return missing ? route.fulfill({ status: 404, json: { detail: 'not found' } }) : route.fulfill({ json: { id, revision: 7, payload: fixture } });
    return route.abort();
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?recipe=${id}`);
  await page.getByRole('button', { name: 'Delete recipe' }).click();
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath('delete-desktop-dark.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  missing = true;
  await page.getByRole('button', { name: 'Duplicate' }).click();
  await expect(page.getByRole('alert')).toContainText('no longer exists');
  await expect(page.getByRole('button', { name: 'Back to recipe' })).toBeVisible();
});
