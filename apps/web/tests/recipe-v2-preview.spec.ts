import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const payload = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '../../contracts/fixture-v2-synthetic.json'), 'utf8'));

test('v2 preview shows version, original text, every timer and requires exact snapshot approval', async ({ page }, testInfo) => {
  let submitted: unknown;
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/health') return route.fulfill({json:{service:'mise-api',status:'ok'}});
    if (url.pathname === '/api/recipes') return route.fulfill({json:{items:[]}});
    if (url.pathname === '/api/taxonomy') return route.fulfill({json:{categories:[],tags:[]}});
    if (url.pathname === '/api/imports/preview') return route.fulfill({json:{submissionId:'00000000-0000-4000-8000-000000000003',payload,duplicate:null}});
    if (url.pathname === '/api/imports/confirm') { submitted=route.request().postDataJSON(); return route.fulfill({json:{status:'imported',recipeId:'00000000-0000-4000-8000-000000000004'}}); }
    return route.abort();
  });
  for (const viewport of [{width:390,height:844},{width:1440,height:900}]) {
    await page.setViewportSize(viewport); await page.goto('/');
    await page.getByLabel('Recipe JSON').fill(JSON.stringify(payload));
    await page.getByRole('button',{name:'Preview recipe'}).click();
    const review=page.getByRole('heading',{name:`Review: ${payload.recipe.title}`}); await expect(review).toBeVisible();
    await expect(page.getByText('Recipe contract version 2')).toBeVisible();
    for (const timer of payload.recipe.instructionGroups[0].steps[0].timerSuggestions) await expect(page.getByText(`${timer.label} — ${timer.seconds} seconds`)).toBeVisible();
    await expect(page.getByRole('listitem').filter({hasText: payload.recipe.instructionGroups[0].steps[0].text})).toBeVisible();
    await page.screenshot({path:testInfo.outputPath(`v2-preview-${viewport.width}.png`),fullPage:true});
    const approval=page.getByLabel(/I reviewed this recipe/); await expect(approval).not.toBeChecked();
    await approval.check(); await page.getByRole('button',{name:'Save recipe as shown'}).click();
  }
  expect((submitted as {submission:{payload:{schemaVersion:number}}}).submission.payload.schemaVersion).toBe(2);
});
