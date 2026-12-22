import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  canonicalDigest,
  ContractError,
  normalizeRationals,
  parseStrictJson,
  validateEnvelope,
  validateRecipe,
} from './contract.mjs';

const root = new URL('../contracts/', import.meta.url);
const fixture = JSON.parse(await readFile(new URL('fixture-synthetic-a.json', root), 'utf8'));
const positive = await Promise.all(['fixture-synthetic-a.json', 'fixture-synthetic-b.json', 'fixture-synthetic-c.json'].map(async (name) => JSON.parse(await readFile(new URL(name, root), 'utf8'))));
const envelope = JSON.parse(await readFile(new URL('fixture-envelope-synthetic.json', root), 'utf8'));
const negative = JSON.parse(await readFile(new URL('negative-cases.json', root), 'utf8'));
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
