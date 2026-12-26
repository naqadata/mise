import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const fixture = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '../../contracts/fixture-synthetic-a.json'), 'utf8'));
const id = '00000000-0000-4000-8000-000000000001';
const fixtureV2 = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '../../contracts/fixture-v2-synthetic.json'), 'utf8'));
const fixtureV3 = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), '../../contracts/fixture-v3-synthetic.json'), 'utf8'));

function instructionFixture(text: string, content: unknown[], timers: unknown[] = []) {
  const document = JSON.parse(JSON.stringify(fixtureV2));
  const step = document.recipe.instructionGroups[0].steps[0];
  step.text = text;
  step.content = content;
  step.timerSuggestions = timers;
  return document;
}

async function basicRoutes(page: import('@playwright/test').Page) {
  await page.route('**/api/health', route => route.fulfill({ json: { service: 'mise-api', status: 'ok' } }));
  await page.route('**/api/recipes?limit=100', route => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/taxonomy**', route => route.fulfill({ json: { categories: ['main dish'], tags: ['dinner', 'café'] } }));
}

test('creates a structured recipe and retains the draft after server validation failure', async ({ page }) => {
  await basicRoutes(page);
  let posted: typeof fixture | undefined;
  await page.route('**/api/recipes', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: { items: [] } });
    posted = route.request().postDataJSON();
    return route.fulfill({ status: 422, json: { detail: 'Example invalid recipe' } });
  });
  const taxonomyResponse = page.waitForResponse('**/api/taxonomy');
  await page.goto('/?editor=new');
  await taxonomyResponse;
  await page.getByLabel('Title').fill('Synthetic lentil bowl');
  await page.getByLabel('Primary category').fill('Main Dish');
  await expect(page.getByLabel('Primary category')).toHaveValue('Main Dish');
  await page.getByLabel('Tags, separated by commas').fill('Dinner, dinner, Ｃａｆé');
  await page.getByLabel('Ingredient', { exact: true }).fill('Lentils');
  await page.getByLabel('Display text').fill('2 cups lentils');
  await page.getByLabel('Structured quantity').selectOption('exact');
  await page.getByRole('combobox', { name: 'Unit' }).selectOption('cup_us');
  await page.locator('.editor-step textarea').fill('Rinse the lentils.');
  await page.getByLabel('Notes, one per line').fill('A synthetic personal note.');
  await page.getByRole('button', { name: 'Create recipe' }).click();
  await expect(page.getByRole('alert')).toContainText('Example invalid recipe');
  await expect(page.getByLabel('Title')).toHaveValue('Synthetic lentil bowl');
  expect(posted?.recipe.tags).toEqual(['dinner', 'café']);
  expect(posted?.recipe.category).toBe('main dish');
  expect(posted?.recipe.ingredientGroups[0].items[0].measurement).toMatchObject({ quantity: { kind: 'exact', value: { n: 1, d: 1 } }, unit: 'cup_us' });
  expect(posted?.provenance).toEqual({ source: 'manual' });
});

test('updates by stable ID and expected revision while preserving unrelated canonical data', async ({ page }) => {
  await basicRoutes(page);
  let updated: typeof fixture | undefined;
  let condition: string | undefined;
  let saved = false;
  await page.route('**/api/recipes?limit=100', route => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/recipes', route => route.fulfill({ json: { items: [] } }));
  await page.route(`**/api/recipes/${id}`, route => {
    if (route.request().method() === 'GET') return route.fulfill({ status: 200, headers: { etag: saved ? '"8"' : '"7"' }, json: { id, revision: saved ? 8 : 7, payload: saved ? updated : fixture } });
    updated = route.request().postDataJSON(); condition = route.request().headers()['if-match']; saved = true;
    return route.fulfill({ status: 204 });
  });
  await page.goto(`/?editor=${id}`);
  await expect(page.getByRole('heading', { name: 'Edit recipe' })).toBeVisible();
  await page.getByLabel('Title').fill('Corrected synthetic title');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('heading', { name: 'Corrected synthetic title' })).toBeVisible();
  expect(condition).toBe('"7"');
  expect(updated?.provenance).toEqual(fixture.provenance);
  expect(updated?.recipe.ingredientGroups).toEqual(fixture.recipe.ingredientGroups);
  expect(updated?.recipe.category).toEqual(fixture.recipe.category);
});

test('keeps a conflicting draft and offers deliberate latest reload', async ({ page }) => {
  await basicRoutes(page);
  await page.route(`**/api/recipes/${id}`, route => route.request().method() === 'GET'
    ? route.fulfill({ status: 200, headers: { etag: '"7"' }, json: { id, revision: 7, payload: fixture } })
    : route.fulfill({ status: 409, json: { detail: 'conflict' } }));
  await page.goto(`/?editor=${id}`);
  await page.getByLabel('Title').fill('My local draft');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('alert')).toContainText('changed elsewhere');
  await expect(page.getByLabel('Title')).toHaveValue('My local draft');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Reload latest recipe' }).click();
  await expect(page.getByLabel('Title')).toHaveValue(fixture.recipe.title);
});

test('v2 editor preserves matching reference IDs and lets the cook review timer suggestions on mobile', async ({ page }, testInfo) => {
  await basicRoutes(page); let updated: typeof fixtureV2 | undefined;
  await page.route(`**/api/recipes/${id}`, route => route.request().method() === 'GET'
    ? route.fulfill({status:200,headers:{etag:'"4"'},json:{id,revision:4,payload:fixtureV2}})
    : (updated=route.request().postDataJSON(),route.fulfill({status:204})));
  await page.setViewportSize({width:390,height:844}); await page.goto(`/?editor=${id}`);
  const textarea=page.locator('.editor-step textarea').first();
  await textarea.fill(fixtureV2.recipe.instructionGroups[0].steps[0].text.replace('Combine','Gently combine'));
  await expect(page.getByRole('button',{name:'Save changes'})).toBeDisabled();
  await page.getByRole('button',{name:'Review instruction changes'}).click();
  await expect(page.getByRole('group',{name:'Resolve instruction changes'}).getByLabel(/Keep structured reference to/)).toHaveCount(2);
  await expect(page.getByRole('group',{name:'Resolve instruction changes'}).getByLabel(/Keep structured reference to/).nth(0)).toBeChecked();
  await expect(page.getByRole('group',{name:'Resolve instruction changes'}).getByLabel(/Keep structured reference to/).nth(1)).toBeChecked();
  await expect(page.getByLabel('Label').first()).toHaveValue('Simmer gently');
  await page.screenshot({path:testInfo.outputPath('v2-editor-review-mobile.png'),fullPage:true});
  await page.getByLabel('Label').first().fill('Covered simmer');
  await page.getByRole('button',{name:'Remove suggestion'}).last().click();
  await page.getByRole('button',{name:'Apply reviewed changes'}).click();
  await page.getByRole('button',{name:'Save changes'}).click();
  expect(updated.recipe.instructionGroups[0].steps[0].content.filter((part: {kind:string})=>part.kind==='ingredient_quantity').map((part: {id:string})=>part.id)).toEqual(['ref-tomato-half','ref-flour-half']);
  expect(updated.recipe.instructionGroups[0].steps[0].timerSuggestions).toEqual([{id:'timer-simmer-covered',label:'Covered simmer',seconds:300}]);
});

test('v3 editor edits the selected method and preserves shared sequence and other methods', async ({ page }, testInfo) => {
  await basicRoutes(page); let updated: typeof fixtureV3 | undefined;
  await page.route(`**/api/recipes/${id}`, route => route.request().method() === 'GET'
    ? route.fulfill({status:200,headers:{etag:'"9"'},json:{id,revision:9,payload:fixtureV3}})
    : (updated=route.request().postDataJSON(),route.fulfill({status:204})));
  const loadedRecipe = page.waitForResponse(response => response.url().endsWith(`/api/recipes/${id}`));
  await page.goto(`/?editor=${id}`);
  await loadedRecipe;
  await expect(page.getByRole('heading', { name: 'Edit recipe' })).toBeVisible();
  await page.getByLabel('Ingredient scope').selectOption('grill');
  await page.getByRole('button', { name: 'Add ingredient group' }).click();
  await page.getByLabel('Ingredient', { exact: true }).last().fill('Pecan chips');
  await page.getByLabel('Display text').last().fill('1 tablespoon pecan chips');
  await page.getByLabel('Ingredient scope').selectOption('shared');
  await expect(page.getByLabel('Instruction scope')).toHaveValue('oven');
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:testInfo.outputPath('v3-editor-method-scope-mobile.png'),fullPage:true});
  await page.locator('.editor-step textarea').fill('Roast in the convection oven until the tomatoes soften.');
  await page.getByRole('button',{name:'Review instruction changes'}).click();
  await page.getByRole('button',{name:'Apply reviewed changes'}).click();
  await page.getByLabel('Instruction scope').selectOption('shared-0');
  await page.locator('.editor-step textarea').first().fill('Prepare the tomatoes and spices.');
  await page.getByRole('button',{name:'Save changes'}).click();
  const shared = updated.recipe.instructionSequence.filter((block: {kind:string})=>block.kind==='shared');
  expect(shared[0].groups[0].steps[0].text).toBe('Prepare the tomatoes and spices.');
  expect(shared[1]).toEqual(fixtureV3.recipe.instructionSequence[2]);
  const methods = updated.recipe.instructionSequence.find((block: {kind:string})=>block.kind==='method').methods;
  expect(methods.find((method: {id:string})=>method.id==='oven').instructionGroups[0].steps[0].text).toBe('Roast in the convection oven until the tomatoes soften.');
  expect(methods.find((method: {id:string})=>method.id==='grill').ingredientGroups.at(-1).items[0].name).toBe('Pecan chips');
  expect(methods.find((method: {id:string;instructionGroups:unknown})=>method.id==='grill').instructionGroups).toEqual(fixtureV3.recipe.instructionSequence[1].methods[1].instructionGroups);
});

test('creates, saves, and reopens a three-method recipe with a chosen default', async ({ page }) => {
  await basicRoutes(page);
  const newId = '00000000-0000-4000-8000-000000000060';
  let posted: typeof fixtureV3 | undefined;
  await page.route(`**/api/recipes/${newId}`, route => route.fulfill({ status: 200, headers: { etag: '"2"' }, json: { id: newId, revision: 2, payload: posted } }));
  await page.route('**/api/recipes', route => {
    if (route.request().method() === 'POST') { posted = route.request().postDataJSON(); return route.fulfill({ status: 201, json: { id: newId } }); }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto('/?editor=new');
  await page.getByLabel('Title').fill('Synthetic multi-method chicken');
  await page.getByLabel('Ingredient', { exact: true }).fill('Chicken');
  await page.getByLabel('Display text').fill('1 whole chicken');
  await page.locator('.editor-step textarea').fill('Spatchcock and season the chicken.');
  await page.getByRole('button', { name: 'Create alternative methods' }).click();
  await page.getByLabel('Method 1 name').fill('Convection oven');
  await page.getByLabel('Method 2 name').fill('Indirect grill');
  await page.getByRole('button', { name: 'Add method' }).click();
  await page.getByLabel('Method 3 name').fill('Pecan-smoked grill');
  await page.getByRole('button', { name: 'Add shared section after current sequence' }).click();
  await page.locator('.editor-step textarea').first().fill('Rest the chicken before serving.');
  for (const [name, instruction] of [
    ['Convection oven', 'Roast until the chicken is cooked through.'],
    ['Indirect grill', 'Grill over indirect heat until cooked through.'],
    ['Pecan-smoked grill', 'Smoke with pecan chips until cooked through.'],
  ]) {
    await page.getByLabel('Instruction scope').selectOption({ label: name });
    await page.locator('.editor-step textarea').first().fill(instruction);
  }
  await page.getByLabel('Instruction scope').selectOption({ label: 'Shared steps · section 3' });
  await expect(page.locator('.editor-step textarea').first()).toHaveValue('Rest the chicken before serving.');
  await page.getByLabel('Default method').selectOption({ label: 'Pecan-smoked grill' });
  await page.getByRole('button', { name: 'Create recipe' }).click();
  expect(posted?.schemaVersion).toBe(3);
  expect(posted?.recipe.defaultMethodId).toBe(posted?.recipe.instructionSequence.find((block: {kind:string}) => block.kind === 'method').methods[2].id);
  expect(posted?.recipe.instructionSequence.map((block: {kind:string}) => block.kind)).toEqual(['shared', 'method', 'shared']);
  expect(posted?.recipe.instructionSequence.find((block: {kind:string}) => block.kind === 'method').methods.map((method: {name:string}) => method.name)).toEqual(['Convection oven', 'Indirect grill', 'Pecan-smoked grill']);
  await page.getByRole('button', { name: 'Edit recipe' }).click();
  await expect(page.getByRole('heading', { name: 'Edit recipe' })).toBeVisible();
  await expect(page.getByLabel('Default method')).toHaveValue(posted?.recipe.defaultMethodId);
  await expect(page.getByLabel('Instruction scope')).toHaveValue(posted?.recipe.defaultMethodId);
});

test('converting a v2 recipe retains shared step, ingredient, reference, and timer identities', async ({ page }) => {
  await basicRoutes(page); let updated: typeof fixtureV3 | undefined;
  await page.route(`**/api/recipes/${id}`, route => route.request().method() === 'GET'
    ? route.fulfill({ status: 200, headers: { etag: '"5"' }, json: { id, revision: 5, payload: fixtureV2 } })
    : (updated = route.request().postDataJSON(), route.fulfill({ status: 204 })));
  await page.goto(`/?editor=${id}`);
  await page.getByRole('button', { name: 'Create alternative methods' }).click();
  await page.getByLabel('Instruction scope').selectOption({ label: 'Oven' });
  await page.locator('.editor-step textarea').first().fill('Roast using the existing shared ingredients.');
  await page.getByLabel('Instruction scope').selectOption({ label: 'Grill' });
  await page.locator('.editor-step textarea').first().fill('Grill using the existing shared ingredients.');
  await page.getByRole('button', { name: 'Save changes' }).click();
  expect(updated?.schemaVersion).toBe(3);
  const shared = updated?.recipe.instructionSequence.find((block: {kind:string}) => block.kind === 'shared');
  expect(shared?.groups).toEqual(fixtureV2.recipe.instructionGroups);
  expect(updated?.recipe.ingredientGroups).toEqual(fixtureV2.recipe.ingredientGroups);
  const firstStep = shared?.groups[0].steps[0];
  expect(firstStep.content.map((part: {kind:string;id?:string}) => part.kind === 'ingredient_quantity' ? part.id : null).filter(Boolean)).toEqual(['ref-tomato-half', 'ref-flour-half']);
  expect(firstStep.timerSuggestions.map((timer: {id:string}) => timer.id)).toEqual(['timer-simmer-covered', 'timer-simmer-uncovered']);
});

test('v2 editor resolves invalidated references to readable text on desktop', async ({ page }, testInfo) => {
  await basicRoutes(page); let updated: typeof fixtureV2 | undefined;
  await page.route(`**/api/recipes/${id}`, route => route.request().method() === 'GET'
    ? route.fulfill({status:200,headers:{etag:'"4"'},json:{id,revision:4,payload:fixtureV2}})
    : (updated=route.request().postDataJSON(),route.fulfill({status:204})));
  await page.setViewportSize({width:1440,height:900}); await page.goto(`/?editor=${id}`);
  await page.locator('.editor-step textarea').first().fill('Stir gently for five minutes.');
  await page.getByRole('button',{name:'Review instruction changes'}).click();
  await expect(page.getByRole('group',{name:'Resolve instruction changes'})).toContainText('2 references could not be matched');
  await page.screenshot({path:testInfo.outputPath('v2-editor-resolution-desktop.png'),fullPage:true});
  await page.getByRole('button',{name:'Apply reviewed changes'}).click();
  await page.getByRole('button',{name:'Save changes'}).click();
  expect(updated.recipe.instructionGroups[0].steps[0].content).toEqual([{kind:'text',text:'Stir gently for five minutes.'}]);
  expect(updated.recipe.instructionGroups[0].steps[0].timerSuggestions.map((item: {id:string})=>item.id)).toEqual(['timer-simmer-covered','timer-simmer-uncovered']);
});

test('v2 quantity reference is invalidated when a numeric prefix changes its boundary', async ({ page }) => {
  const document = instructionFixture('Add 200 g flour.', [
    {kind:'text',text:'Add '},
    {kind:'ingredient_quantity',id:'ref-flour',ingredientId:'flour',original:'200 g',quantity:{kind:'full'}},
    {kind:'text',text:' flour.'},
  ]);
  let updated: typeof fixtureV2 | undefined;
  await basicRoutes(page);
  await page.route(`**/api/recipes/${id}`, route => route.request().method() === 'GET'
    ? route.fulfill({status:200,headers:{etag:'"4"'},json:{id,revision:4,payload:document}})
    : (updated=route.request().postDataJSON(),route.fulfill({status:204})));
  await page.goto(`/?editor=${id}`);
  await page.locator('.editor-step textarea').first().fill('Add 1200 g flour.');
  await page.getByRole('button',{name:'Review instruction changes'}).click();
  await expect(page.getByRole('group',{name:'Resolve instruction changes'})).toContainText('1 reference could not be matched');
  await page.getByRole('button',{name:'Apply reviewed changes'}).click();
  await page.getByRole('button',{name:'Save changes'}).click();
  expect(updated.recipe.instructionGroups[0].steps[0].content).toEqual([{kind:'text',text:'Add 1200 g flour.'}]);
});

for (const scenario of [
  {name:'comma-separated number',source:'Add 200 g flour.',edited:'Add 1,200 g flour.',original:'200 g'},
  {name:'mixed fraction',source:'Add 1/2 cup flour.',edited:'Add 1 1/2 cup flour.',original:'1/2 cup'},
  {name:'adjacent ingredient name',source:'Add 1/2 cup flour.',edited:'Add 1/2 cup sugar.',original:'1/2 cup'},
]) test(`v2 ${scenario.name} change proposes a named reference for explicit removal`, async ({ page }, testInfo) => {
  const start = scenario.source.indexOf(scenario.original);
  const document = instructionFixture(scenario.source, [
    {kind:'text',text:scenario.source.slice(0,start)},
    {kind:'ingredient_quantity',id:'ref-flour',ingredientId:'flour',original:scenario.original,quantity:{kind:'full'}},
    {kind:'text',text:scenario.source.slice(start+scenario.original.length)},
  ]);
  let updated: typeof fixtureV2 | undefined;
  await basicRoutes(page);
  await page.route(`**/api/recipes/${id}`, route => route.request().method() === 'GET'
    ? route.fulfill({status:200,headers:{etag:'"4"'},json:{id,revision:4,payload:document}})
    : (updated=route.request().postDataJSON(),route.fulfill({status:204})));
  await page.goto(`/?editor=${id}`);
  await page.locator('.editor-step textarea').first().fill(scenario.edited);
  await page.getByRole('button',{name:'Review instruction changes'}).click();
  const proposed = page.getByRole('group',{name:'Resolve instruction changes'}).getByLabel('Keep structured reference to flour');
  await expect(proposed).toBeVisible();
  await expect(proposed).not.toBeChecked();
  if (scenario.name === 'adjacent ingredient name') await page.screenshot({path:testInfo.outputPath('v2-reference-identity-resolution.png'),fullPage:true});
  await page.getByRole('button',{name:'Apply reviewed changes'}).click();
  await page.getByRole('button',{name:'Save changes'}).click();
  const content = updated.recipe.instructionGroups[0].steps[0].content;
  expect(content.some((part: {kind:string}) => part.kind === 'ingredient_quantity')).toBe(false);
  expect(content.map((part: {text?:string;original?:string}) => part.text ?? part.original ?? '').join('')).toBe(scenario.edited);
});

test('v2 repeated spans with distinct ingredient IDs require resolution when reordered', async ({ page }) => {
  const document = instructionFixture('Add 1 tbsp oil, then 1 tbsp vinegar.', [
    {kind:'text',text:'Add '},
    {kind:'ingredient_quantity',id:'ref-oil',ingredientId:'oil',original:'1 tbsp',quantity:{kind:'full'}},
    {kind:'text',text:' oil, then '},
    {kind:'ingredient_quantity',id:'ref-vinegar',ingredientId:'tomato',original:'1 tbsp',quantity:{kind:'full'}},
    {kind:'text',text:' vinegar.'},
  ]);
  let updated: typeof fixtureV2 | undefined;
  await basicRoutes(page);
  await page.route(`**/api/recipes/${id}`, route => route.request().method() === 'GET'
    ? route.fulfill({status:200,headers:{etag:'"4"'},json:{id,revision:4,payload:document}})
    : (updated=route.request().postDataJSON(),route.fulfill({status:204})));
  await page.goto(`/?editor=${id}`);
  await page.locator('.editor-step textarea').first().fill('Add 1 tbsp vinegar, then 1 tbsp oil.');
  await page.getByRole('button',{name:'Review instruction changes'}).click();
  await expect(page.getByRole('group',{name:'Resolve instruction changes'})).toContainText('2 references could not be matched');
  await page.getByRole('button',{name:'Apply reviewed changes'}).click();
  await page.getByRole('button',{name:'Save changes'}).click();
  expect(updated.recipe.instructionGroups[0].steps[0].content).toEqual([{kind:'text',text:'Add 1 tbsp vinegar, then 1 tbsp oil.'}]);
});

test('v2 edit then revert clears pending review and preserves references', async ({ page }) => {
  let updated: typeof fixtureV2 | undefined;
  await basicRoutes(page);
  await page.route(`**/api/recipes/${id}`, route => route.request().method() === 'GET'
    ? route.fulfill({status:200,headers:{etag:'"4"'},json:{id,revision:4,payload:fixtureV2}})
    : (updated=route.request().postDataJSON(),route.fulfill({status:204})));
  await page.goto(`/?editor=${id}`);
  const textarea = page.locator('.editor-step textarea').first();
  await textarea.fill('Temporary changed instruction.');
  await expect(page.getByRole('button',{name:'Save changes'})).toBeDisabled();
  await textarea.fill(fixtureV2.recipe.instructionGroups[0].steps[0].text);
  await expect(page.getByRole('button',{name:'Save changes'})).toBeEnabled();
  await expect(page.getByRole('button',{name:'Review instruction changes'})).toHaveCount(0);
  await page.getByRole('button',{name:'Save changes'}).click();
  expect(updated.recipe.instructionGroups[0].steps[0].content).toEqual(fixtureV2.recipe.instructionGroups[0].steps[0].content);
});

test('v2 literal-only content remains synchronized after references and timers are removed', async ({ page }) => {
  let updated: typeof fixtureV2 | undefined;
  await basicRoutes(page);
  await page.route(`**/api/recipes/${id}`, route => route.request().method() === 'GET'
    ? route.fulfill({status:200,headers:{etag:'"4"'},json:{id,revision:4,payload:fixtureV2}})
    : (updated=route.request().postDataJSON(),route.fulfill({status:204})));
  await page.goto(`/?editor=${id}`);
  await page.locator('.editor-step textarea').first().fill('Stir gently.');
  await page.getByRole('button',{name:'Review instruction changes'}).click();
  await page.getByRole('button',{name:'Apply reviewed changes'}).click();
  while (await page.getByRole('button',{name:'Remove suggestion'}).count()) await page.getByRole('button',{name:'Remove suggestion'}).first().click();
  await page.locator('.editor-step textarea').first().fill('Stir slowly.');
  await expect(page.getByRole('button',{name:'Save changes'})).toBeEnabled();
  await page.getByRole('button',{name:'Save changes'}).click();
  expect(updated.recipe.instructionGroups[0].steps[0].content).toEqual([{kind:'text',text:'Stir slowly.'}]);
});

test('v2 pending instruction changes trigger the unsaved-draft confirmation', async ({ page }) => {
  await basicRoutes(page);
  await page.route(`**/api/recipes/${id}`, route => route.fulfill({status:200,headers:{etag:'"4"'},json:{id,revision:4,payload:fixtureV2}}));
  await page.goto(`/?editor=${id}`);
  await page.locator('.editor-step textarea').first().fill('Unapplied instruction edit.');
  page.once('dialog', dialog => dialog.dismiss());
  await page.locator('.recipe-editor > .actions').getByRole('button',{name:'Cancel',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Edit recipe'})).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('.recipe-editor > .actions').getByRole('button',{name:'Cancel',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Cookbook',exact:true})).toBeVisible();
});

test('v2 conflict reload remounts same-ID step editors with latest text and timers', async ({ page }) => {
  const latest = JSON.parse(JSON.stringify(fixtureV2));
  const latestStep = latest.recipe.instructionGroups[0].steps[0];
  latestStep.text = 'Stir and simmer for 8 minutes.';
  latestStep.content = [{kind:'text',text:latestStep.text}];
  latestStep.timerSuggestions = [{id:'timer-simmer-covered',label:'Latest covered simmer',seconds:480}];
  let gets = 0;
  let puts = 0;
  let updated: typeof fixtureV2 | undefined;
  await basicRoutes(page);
  await page.route(`**/api/recipes/${id}`, route => {
    if (route.request().method() === 'GET') {
      gets += 1;
      const payload = gets === 1 ? fixtureV2 : latest;
      return route.fulfill({status:200,headers:{etag:gets === 1 ? '"4"' : '"5"'},json:{id,revision:gets === 1 ? 4 : 5,payload}});
    }
    if (route.request().method() === 'PUT' && ++puts === 1) return route.fulfill({status:409,json:{detail:'conflict'}});
    updated=route.request().postDataJSON();
    return route.fulfill({status:204});
  });
  await page.goto(`/?editor=${id}`);
  await page.getByLabel('Label').first().fill('Local stale timer');
  await page.getByRole('button',{name:'Save changes'}).click();
  await expect(page.getByRole('alert')).toContainText('changed elsewhere');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button',{name:'Reload latest recipe'}).click();
  await expect(page.locator('.editor-step textarea').first()).toHaveValue(latestStep.text);
  await expect(page.getByLabel('Label').first()).toHaveValue('Latest covered simmer');
  await expect(page.getByLabel('Seconds').first()).toHaveValue('480');
  await page.getByRole('button',{name:'Save changes'}).click();
  expect(updated.recipe.instructionGroups[0].steps[0]).toEqual(latestStep);
});
