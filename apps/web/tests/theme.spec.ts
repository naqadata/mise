import { expect, test } from '@playwright/test';

const background = { light: 'rgb(247, 245, 239)', dark: 'rgb(24, 29, 25)' };

function luminance(rgb: string) {
  const [r, g, b] = rgb.match(/[\d.]+/g)!.map(Number).map(value => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

for (const scheme of ['light', 'dark'] as const) {
  test(`system ${scheme}, local fonts and persistent override`, async ({ page }, testInfo) => {
    const opposite = scheme === 'dark' ? 'light' : 'dark';
    const fonts: string[] = [];
    const errors: string[] = [];
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => errors.push(request.url()));
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== testInfo.project.use.baseURL) {
        errors.push(request.url());
        return route.abort();
      }
      if (url.pathname === '/api/health') return route.fulfill({ json: { service: 'mise-api', status: 'ok' } });
      if (url.pathname === '/api/recipes/search') return route.fulfill({ json: { items: [], categoryIdentities: {}, total: 0, allTotal: 0, categories: [], tags: [] } });
      if (request.resourceType() === 'font') fonts.push(url.pathname);
      return route.continue();
    });
    await page.setViewportSize(scheme === 'dark' ? { width: 390, height: 844 } : { width: 1280, height: 850 });
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/');
    const theme = page.locator('.theme-control select:visible');
    const root = page.locator('html');
    await expect(theme).toHaveValue('system');
    await expect(root).toHaveCSS('background-color', background[scheme]);
    await expect(page.getByRole('heading', { name: 'Service is responding' })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    for (const family of ['Lora', 'Inter']) {
      expect(fonts.some(path => path.includes(family.toLowerCase()))).toBeTruthy();
      expect(await page.evaluate(name => [...document.fonts].some(face =>
        face.family === name && face.status === 'loaded'), family)).toBeTruthy();
    }

    await page.getByLabel('Recipe JSON').fill('{}');
    for (const [foreground, surface] of [
      ['.eyebrow', 'html'], ['.status-detail', '.status-card'], ['.theme-control', 'html'],
      ['button.secondary', '.import-card'], ['.import-card button:not(:disabled)', '.import-card button:not(:disabled)'], ['textarea', 'textarea'], ['.status-tag', '.status-tag'],
    ]) {
      const fg = await page.locator(foreground).first().evaluate(el => getComputedStyle(el).color);
      const bg = await page.locator(surface).first().evaluate(el => getComputedStyle(el).backgroundColor);
      const values = [luminance(fg), luminance(bg)].sort((a, b) => a - b);
      expect((values[1] + 0.05) / (values[0] + 0.05), foreground).toBeGreaterThanOrEqual(4.5);
    }
    await page.getByLabel('Recipe JSON').clear();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`${scheme}.png`), fullPage: true });
    await page.emulateMedia({ colorScheme: opposite });
    await expect(root).toHaveCSS('background-color', background[opposite]);
    await theme.selectOption(scheme);
    await page.reload();
    await expect(theme).toHaveValue(scheme);
    await expect(root).toHaveCSS('background-color', background[scheme]);
    await theme.selectOption('system');
    await page.reload();
    await expect(theme).toHaveValue('system');
    await expect(root).toHaveCSS('background-color', background[opposite]);
    expect(errors).toEqual([]);
  });
}
