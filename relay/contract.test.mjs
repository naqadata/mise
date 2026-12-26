import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  canonicalDigest,
  ContractError,
  normalizeRationals,
  parseStrictJson,
  projectRecipeMethod,
  resolveQuantityReference,
  validateEnvelope,
  validateRecipe,
} from './contract.mjs';

const root = new URL('../contracts/', import.meta.url);
const fixture = JSON.parse(await readFile(new URL('fixture-synthetic-a.json', root), 'utf8'));
const fixtureV2 = JSON.parse(await readFile(new URL('fixture-v2-synthetic.json', root), 'utf8'));
const fixtureV3 = JSON.parse(await readFile(new URL('fixture-v3-synthetic.json', root), 'utf8'));
const positive = await Promise.all(['fixture-synthetic-a.json', 'fixture-synthetic-b.json', 'fixture-synthetic-c.json'].map(async (name) => JSON.parse(await readFile(new URL(name, root), 'utf8'))));
const envelope = JSON.parse(await readFile(new URL('fixture-envelope-synthetic.json', root), 'utf8'));
const envelopeV2 = JSON.parse(await readFile(new URL('fixture-envelope-v2-synthetic.json', root), 'utf8'));
const negative = JSON.parse(await readFile(new URL('negative-cases.json', root), 'utf8'));
const negativeV2 = JSON.parse(await readFile(new URL('v2-negative-cases.json', root), 'utf8'));
const vectors = JSON.parse(await readFile(new URL('golden-digests.json', root), 'utf8'));

function setPath(value, path, replacement, remove = false) {
  const parts = path.split('.'); let target = value;
  for (const part of parts.slice(0, -1)) {
    const key = Array.isArray(target) ? Number(part) : part;
    if (!Array.isArray(target) && !Object.hasOwn(target, key)) target[key] = {};
    target = target[key];
  }
  const last = parts.at(-1); const key = Array.isArray(target) ? Number(last) : last;
  if (remove) { if (Array.isArray(target)) target.splice(key, 1); else delete target[key]; } else target[key] = replacement;
}

test('accepts the portable synthetic recipe and envelope', () => {
  assert.equal(validateRecipe(fixture), fixture);
  for (const item of positive) assert.equal(validateRecipe(item), item);
  assert.equal(validateEnvelope(envelope), envelope);
  assert.equal(validateEnvelope(envelopeV2), envelopeV2);
});

test('v3 validates shared and method content and projects only the selected additions', () => {
  assert.equal(validateRecipe(fixtureV3).schemaVersion, 3);
  const oven = projectRecipeMethod(fixtureV3);
  const smoked = projectRecipeMethod(fixtureV3, 'smoked');
  assert.deepEqual(oven.ingredientGroups.flatMap((group) => group.items).map((item) => item.id), ['tomato','flour','salt','oil']);
  assert.equal(smoked.ingredientGroups.flatMap((group) => group.items).at(-1).id, 'pecan-chips');
  assert.deepEqual(oven.instructionGroups.flatMap((group) => group.steps).map((step) => step.id), ['prep','cook-oven','rest']);
  assert.ok(!oven.equipment.includes('smoker box'));
  assert.ok(smoked.equipment.includes('smoker box'));
  const invalid = structuredClone(fixtureV3);
  invalid.recipe.instructionSequence[1].methods[0].instructionGroups[0].steps[0].ingredientIds.push('pecan-chips');
  assert.throws(() => validateRecipe(invalid), ContractError);
});

test('shared v2 conformance fixture validates and keeps repeated quantity references independent', () => {
  assert.equal(validateRecipe(fixtureV2), fixtureV2);
  const candidate = structuredClone(fixtureV2); const step = candidate.recipe.instructionGroups[0].steps[0];
  const reference = step.content.find(part => part.kind === 'ingredient_quantity'); const repeated = {...reference,id:'ref-tomato-repeat'};
  step.content.splice(2, 0, {kind:'text',text:' and '}, repeated); step.text = step.content.map(part => part.kind === 'text' ? part.text : part.original).join('');
  assert.equal(validateRecipe(candidate), candidate);
});

for (const item of negativeV2.cases) test(`v2 rejects ${item.name}`, () => {
  const candidate = structuredClone(fixtureV2); setPath(candidate, item.path, item.value, item.op === 'remove');
  assert.throws(() => validateRecipe(candidate), ContractError);
});

test('quantity resolution preserves exact ranges and falls back when result exceeds contract bounds', () => {
  const references = fixtureV2.recipe.instructionGroups[0].steps[0].content.filter(part => part.kind === 'ingredient_quantity');
  assert.deepEqual(resolveQuantityReference(fixtureV2, references[0]).quantity, {kind:'exact',value:{n:1,d:2}});
  assert.deepEqual(resolveQuantityReference(fixtureV2, references[1]).quantity, {kind:'range',min:{n:30,d:1},max:{n:40,d:1}});
  const candidate = structuredClone(fixtureV2); const ingredient = candidate.recipe.ingredientGroups[0].items.find(item => item.id === 'tomato');
  ingredient.measurement.quantity.value = {n:1,d:999999929};
  const reference = candidate.recipe.instructionGroups[0].steps[0].content.find(part => part.kind === 'ingredient_quantity');
  reference.quantity.value = {n:1,d:999999937};
  assert.deepEqual(resolveQuantityReference(candidate, reference), {resolved:false,original:reference.original});
});

test('malformed versions are controlled and integral decimal JSON versions match Python', () => {
  for (const version of [[],{},true,false]) { const candidate=structuredClone(fixtureV2); candidate.schemaVersion=version; assert.throws(()=>validateRecipe(candidate),ContractError); }
  for (const [payload, version] of [[fixture,1],[fixtureV2,2]]) {
    const json=JSON.stringify(payload).replace(`"schemaVersion":${version}`,`"schemaVersion":${version}.0`);
    assert.equal(validateRecipe(parseStrictJson(json)).schemaVersion,version);
  }
  const candidate=structuredClone(fixtureV2); candidate.recipe.ingredientGroups[0].items[0].measurement.quantity.value.n=1.0;
  assert.equal(validateRecipe(candidate),candidate);
});

test('step IDs must be unique', () => {
  const candidate = structuredClone(fixture); const steps = candidate.recipe.instructionGroups[0].steps;
  steps.push(structuredClone(steps[0]));
  assert.throws(() => validateRecipe(candidate), /step IDs/);
});

test('preserves safe HTTPS metadata without fetching it', () => {
  const candidate = structuredClone(fixture);
  candidate.provenance.sourceUrl = 'https://example.test/recipe?id=synthetic';
  candidate.recipe.photos = [{ kind: 'external_url', reference: 'https://example.test/synthetic.jpg' }];
  assert.equal(validateRecipe(candidate).recipe.photos[0].reference, 'https://example.test/synthetic.jpg');
});

for (const [field, value] of [['submissionId', 'not-a-uuid'], ['payload.provenance.extractedAt', '2026-13-45T25:61:00Z']]) test(`rejects invalid envelope ${field}`, () => {
  const candidate = structuredClone(envelope); setPath(candidate, field, value);
  assert.throws(() => validateEnvelope(candidate), ContractError);
});

for (const item of negative.cases) test(`rejects ${item.name}`, () => {
  const candidate = structuredClone(fixture); setPath(candidate, item.path, item.value, item.op === 'remove');
  assert.throws(() => validateRecipe(candidate), ContractError);
});

for (const item of negative.rawJsonCases) test(`strict parser rejects ${item.name}`, () => {
  assert.throws(() => parseStrictJson(item.json), ContractError);
});

test('enforces UTF-8 byte and depth bounds', () => {
  assert.throws(() => parseStrictJson(`"${'é'.repeat(51_200)}"`), /100 KiB/);
  assert.throws(() => parseStrictJson(`${'['.repeat(33)}0${']'.repeat(33)}`), /nesting/);
});

test('a larger transport limit preserves strict parsing and default limits', () => {
  const input = `"${'x'.repeat(100 * 1024)}"`;
  assert.throws(() => parseStrictJson(input), /100 KiB/);
  assert.equal(parseStrictJson(input, 256 * 1024).length, 100 * 1024);
  assert.throws(() => parseStrictJson('{"a":1,"a":2}', 256 * 1024), /duplicate/);
  assert.throws(() => parseStrictJson(`${'['.repeat(33)}0${']'.repeat(33)}`, 256 * 1024), /nesting/);
});

for (const [collection, field] of [['ingredientGroups', 'items'], ['instructionGroups', 'steps']]) test(`enforces aggregate ${collection} bound`, () => {
  const candidate = structuredClone(fixture); const example = collection === 'ingredientGroups'
    ? { id: 'i', name: 'x', display: '1 x', measurement: { quantity: { kind: 'exact', value: { n: 1, d: 1 } }, unit: 'item', approximate: false }, optional: false }
    : { id: 's', text: 'x' };
  candidate.recipe[collection] = [200, 200, 101].map((size) => ({ [field]: Array.from({ length: size }, () => structuredClone(example)) }));
  assert.throws(() => validateRecipe(candidate), /500 aggregate/);
});

test('normalizes rational copies without silently changing approved input', () => {
  const candidate = structuredClone(fixture);
  const quantity = candidate.recipe.ingredientGroups[0].items[0].measurement.quantity.value;
  quantity.n = 2; quantity.d = 4;
  const normalized = normalizeRationals(candidate);
  assert.deepEqual(quantity, { n: 2, d: 4 });
  assert.deepEqual(normalized.recipe.ingredientGroups[0].items[0].measurement.quantity.value, { n: 1, d: 2 });
  assert.throws(() => validateRecipe(candidate), /reduced/);
});

test('matches checked-in cross-language canonical digest vectors', async () => {
  for (const vector of vectors.vectors) {
    const payload = JSON.parse(await readFile(new URL(vector.payload, root), 'utf8'));
    assert.equal(canonicalDigest(payload), vector.digest);
  }
});
