import { expect, test } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(process.cwd(), '../..');
const fixture = JSON.parse(fs.readFileSync(path.join(root, 'contracts/fixture-synthetic-a.json'), 'utf8'));
let server: ChildProcess;
let directory: string;
let origin: string;

// Exercise the compiled UI and real API with a disposable database, never the home deployment.
test.beforeAll(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mise-lifecycle-'));
  const listener = net.createServer();
  await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve));
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('Could not reserve a local port');
  origin = `http://127.0.0.1:${address.port}`;
  await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  server = spawn(path.join(root, '.venv/bin/python'), ['-m', 'uvicorn', 'mise_api.main:app', '--host', '127.0.0.1', '--port', String(address.port)], {
    cwd: root,
    env: { ...process.env, PYTHONPATH: path.join(root, 'services/api'), MISE_DATABASE_PATH: path.join(directory, 'recipes.sqlite3'), MISE_ALLOWED_HOSTS: '127.0.0.1', MISE_ALLOWED_ORIGINS: origin },
    stdio: 'ignore',
  });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error('Local API exited during startup');
    try { if ((await fetch(`${origin}/api/health`)).ok) return; } catch { /* Wait for startup. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Local API did not start');
});

test.afterAll(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise<void>(resolve => server.once('exit', () => resolve()));
    server.kill('SIGTERM');
    await exited;
  }
  if (directory) fs.rmSync(directory, { recursive: true, force: true });
});

test('downloads canonical bytes and refreshes a populated library after deletion', async ({ page, request }) => {
  const headers = { origin, 'Content-Type': 'application/json' };
  const created = await request.post(`${origin}/api/recipes`, { headers, data: fixture });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const recipeUrl = `${origin}/api/recipes/${id}`;
  const apiExport = await request.get(`${recipeUrl}/export`);
  expect(apiExport.ok()).toBeTruthy();
  const canonicalBytes = await apiExport.body();
  expect(JSON.parse(canonicalBytes.toString('utf8'))).toEqual(fixture);
  expect(fixture.recipe.ingredientGroups[0].items[0].measurement.quantity).toBeDefined();
  expect(fixture.recipe.notes.length).toBeGreaterThan(0);
  expect(fixture.provenance.source).toBeTruthy();

  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => {
    // Chromium reports a successful attachment navigation as aborted when it becomes a download.
    if (request.url() !== `${recipeUrl}/export` || request.failure()?.errorText !== 'net::ERR_ABORTED') errors.push(request.url());
  });
  let pageLoads = 0;
  page.on('load', () => pageLoads++);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin);
  const card = page.getByRole('button', { name: new RegExp(fixture.recipe.title) });
  await expect(card).toBeVisible();
  await card.click();
  await page.locator('summary[aria-label="More recipe actions"]').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Export JSON' }).click()]);
  const downloadPath = await download.path();
  expect(downloadPath).not.toBeNull();
  expect(fs.readFileSync(downloadPath!)).toEqual(canonicalBytes);

  // Change the saved revision after opening detail, so the first delete must fail.
  expect((await request.put(recipeUrl, { headers: { ...headers, 'If-Match': '"1"' }, data: fixture })).status()).toBe(204);
  if (!(await page.getByRole('button', { name: 'Delete recipe' }).isVisible())) await page.locator('summary[aria-label="More recipe actions"]').click();
  await page.getByRole('button', { name: 'Delete recipe' }).click();
  await page.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.getByRole('alert')).toContainText('changed since');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Back to cookbook' }).click();
  await expect(card).toBeVisible();
  await card.click();
  if (!(await page.getByRole('button', { name: 'Delete recipe' }).isVisible())) await page.locator('summary[aria-label="More recipe actions"]').click();
  await page.getByRole('button', { name: 'Delete recipe' }).click();
  await page.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.getByRole('heading', { name: 'Cookbook', level: 1 })).toBeVisible();
  await expect(card).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Your cookbook is ready' })).toBeVisible();
  expect(pageLoads).toBe(1);
  expect((await request.get(recipeUrl)).status()).toBe(404);
  expect(errors).toEqual([]);
});
