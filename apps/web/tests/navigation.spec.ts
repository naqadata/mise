import { expect, test } from '@playwright/test';

for (const viewport of [
  { name: 'phone', width: 390, height: 844 },
  { name: 'small phone', width: 320, height: 720 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1440, height: 900 },
]) {
  test(`${viewport.name} shell navigation and layout`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => errors.push(request.url()));
    await page.route('**/api/health', route => route.fulfill({ json: { service: 'mise-api', status: 'ok' } }));
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Cookbook', level: 1 })).toBeVisible();
    const desktopNav = page.locator('.sidebar nav');
    const mobileNav = page.locator('.mobile-nav');
    expect(await desktopNav.isVisible()).toBe(viewport.width >= 720);
    expect(await mobileNav.isVisible()).toBe(viewport.width < 720);
    await expect(page.getByRole('searchbox', { name: /search your recipes/i })).toBeHidden();
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByRole('searchbox', { name: /search your recipes/i })).toBeVisible();
    await page.getByRole('button', { name: 'Favorites' }).last().click();
    await expect(page.getByRole('heading', { name: 'Favorites', level: 1 })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Favorites' }).last()).toHaveAttribute('aria-current', 'page');
    await page.getByRole('button', { name: 'Categories' }).last().focus();
    await expect(page.getByRole('button', { name: 'Categories' }).last()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Categories', level: 1 })).toBeVisible();
    await page.getByRole('button', { name: 'Cookbook' }).last().click();
    await page.getByRole('button', { name: 'New recipe' }).click();
    await expect(page.getByRole('heading', { name: 'New recipe' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`${viewport.name}.png`), fullPage: true });
    expect(errors).toEqual([]);
  });
}
