import { createHash } from 'node:crypto';
import validators from './validators.generated.cjs';
import canonicalize from 'canonicalize';

export const MAX_JSON_BYTES = 100 * 1024;
export const MAX_JSON_DEPTH = 32;
const validateSchema = validators.recipe;
const validateSchemaV2 = validators.recipeV2;
const validateSchemaV3 = validators.recipeV3;
const validateEnvelopeSchema = validators.envelope;
const validateUpdateEnvelopeSchema = validators.updateEnvelope;

export class ContractError extends Error {}

// Recursive descent retains JSON's exact shape while making duplicate member names observable.
export function parseStrictJson(input, maxBytes = MAX_JSON_BYTES) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new ContractError('invalid JSON byte limit');
  if (typeof input === 'string') {
    for (let index = 0; index < input.length; index += 1) {
      const unit = input.charCodeAt(index);
      if (unit >= 0xd800 && unit <= 0xdbff) {
        const next = input.charCodeAt(index + 1);
        if (!Number.isInteger(next) || next < 0xdc00 || next > 0xdfff) throw new ContractError('invalid Unicode surrogate');
        index += 1;
      } else if (unit >= 0xdc00 && unit <= 0xdfff) throw new ContractError('invalid Unicode surrogate');
    }
  }
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  if (bytes.length > maxBytes) throw new ContractError(maxBytes === MAX_JSON_BYTES ? 'JSON exceeds 100 KiB' : 'JSON exceeds byte limit');
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  let at = 0;
  const ws = () => { while (/\s/.test(source[at] ?? '') && source[at] !== '') at += 1; };
  function value(depth) {
    ws();
    if (depth > MAX_JSON_DEPTH) throw new ContractError('JSON nesting exceeds 32 levels');
    const ch = source[at];
    if (ch === '{') {
      at += 1; ws(); const out = Object.create(null); const keys = new Set();
      if (source[at] === '}') { at += 1; return out; }
      while (true) {
        ws(); if (source[at] !== '"') throw new ContractError('expected object key');
        const key = string();
        if (keys.has(key)) throw new ContractError(`duplicate JSON key: ${key}`);
        keys.add(key); ws(); if (source[at++] !== ':') throw new ContractError('expected colon');
        out[key] = value(depth + 1); ws();
        const sep = source[at++]; if (sep === '}') return out; if (sep !== ',') throw new ContractError('expected object separator');
      }
    }
    if (ch === '[') {
      at += 1; ws(); const out = [];
      if (source[at] === ']') { at += 1; return out; }
      while (true) { out.push(value(depth + 1)); ws(); const sep = source[at++]; if (sep === ']') return out; if (sep !== ',') throw new ContractError('expected array separator'); }
    }
    if (ch === '"') return string();
    for (const [literal, parsed] of [['true', true], ['false', false], ['null', null]]) {
      if (source.startsWith(literal, at)) { at += literal.length; return parsed; }
    }
    const match = source.slice(at).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if (!match) throw new ContractError('invalid JSON value');
    at += match[0].length; const number = Number(match[0]);
    if (!Number.isFinite(number)) throw new ContractError('non-finite JSON number');
    if (Number.isInteger(number) && !Number.isSafeInteger(number)) throw new ContractError('integer exceeds interoperable safe range');
    return number;
  }
  function string() {
    const start = at; at += 1; let escaped = false;
    while (at < source.length) {
      const code = source.charCodeAt(at); const ch = source[at++];
      if (!escaped && ch === '"') {
        const parsed = JSON.parse(source.slice(start, at));
        for (let index = 0; index < parsed.length; index += 1) {
          const unit = parsed.charCodeAt(index);
          if (unit >= 0xd800 && unit <= 0xdbff) {
            const next = parsed.charCodeAt(index + 1);
            if (!Number.isInteger(next) || next < 0xdc00 || next > 0xdfff) throw new ContractError('invalid Unicode surrogate');
            index += 1;
          } else if (unit >= 0xdc00 && unit <= 0xdfff) throw new ContractError('invalid Unicode surrogate');
        }
        return parsed;
      }
      if (!escaped && code < 0x20) throw new ContractError('invalid JSON string');
      if (!escaped && ch === '\\') escaped = true; else escaped = false;
    }
    throw new ContractError('unterminated JSON string');
  }
  const parsed = value(0); ws(); if (at !== source.length) throw new ContractError('trailing JSON data');
  return parsed;
}

function rational(value) {
  if (!Number.isSafeInteger(value.n) || !Number.isSafeInteger(value.d) || value.n <= 0 || value.d <= 0) throw new ContractError('rational bounds are invalid');
  if (gcd(value.n, value.d) !== 1) throw new ContractError('rational must be reduced before approval');
  return [BigInt(value.n), BigInt(value.d)];
}
function gcd(a, b) { while (b) [a, b] = [b, a % b]; return a; }
function cmp(left, right) { const [a, b] = rational(left); const [c, d] = rational(right); const delta = a * d - c * b; return delta < 0n ? -1 : delta > 0n ? 1 : 0; }
function multiply(left, right) {
  let [n, d] = rational(left); const [factorN, factorD] = rational(right); n *= factorN; d *= factorD;
  const factor = gcd(n, d); n /= factor; d /= factor;
  if (n > 1_000_000_000n || d > 1_000_000_000n) throw new ContractError('resolved rational exceeds contract range');
  return {n:Number(n),d:Number(d)};
}
function walk(value, fn) { if (Array.isArray(value)) value.forEach((item) => walk(item, fn)); else if (value && typeof value === 'object') { fn(value); Object.values(value).forEach((item) => walk(item, fn)); } }
function safeUrl(value, label) {
  let parsed; try { parsed = new URL(value); } catch { throw new ContractError(`${label} is not a valid HTTPS URL`); }
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password || value.includes('\\')) throw new ContractError(`${label} must be HTTPS without URL credentials`);
}
function schemaOrThrow(validate, value, label) {
  if (!validate(value)) throw new ContractError(`${label}: ${'invalid contract'}`);
}
function checkTree(value, depth = 0) {
  if (depth > MAX_JSON_DEPTH) throw new ContractError('JSON nesting exceeds 32 levels');
  if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) throw new ContractError('number is outside the interoperable safe range');
  if (typeof value === 'string') {
    for (let index = 0; index < value.length; index += 1) {
      const unit = value.charCodeAt(index);
      if (unit >= 0xd800 && unit <= 0xdbff) { const next = value.charCodeAt(index + 1); if (!Number.isInteger(next) || next < 0xdc00 || next > 0xdfff) throw new ContractError('invalid Unicode surrogate'); index += 1; }
      else if (unit >= 0xdc00 && unit <= 0xdfff) throw new ContractError('invalid Unicode surrogate');
    }
  } else if (Array.isArray(value)) value.forEach((item) => checkTree(item, depth + 1));
  else if (value && typeof value === 'object') Object.values(value).forEach((item) => checkTree(item, depth + 1));
}

export function normalizeRationals(payload) {
  const result = structuredClone(payload);
  walk(result, (item) => {
    if (Object.keys(item).length === 2 && Object.hasOwn(item, 'n') && Object.hasOwn(item, 'd')) {
      if (!Number.isSafeInteger(item.n) || !Number.isSafeInteger(item.d) || item.n <= 0 || item.d <= 0) throw new ContractError('rational bounds are invalid');
      const factor = gcd(item.n, item.d); item.n /= factor; item.d /= factor;
    }
  });
  return result;
}

export function validateRecipe(payload) {
  checkTree(payload);
  let encodedSize;
  try { encodedSize = Buffer.byteLength(canonicalize(payload), 'utf8'); } catch { throw new ContractError('payload is not valid interoperable JSON'); }
  if (encodedSize > MAX_JSON_BYTES) throw new ContractError('JSON exceeds 100 KiB');
  const validator = payload?.schemaVersion === 3 ? validateSchemaV3 : payload?.schemaVersion === 2 ? validateSchemaV2 : validateSchema;
  schemaOrThrow(validator, payload, 'schema');
  const ingredients = allIngredientGroups(payload).flatMap((group) => group.items);
  const scopes = scopedSteps(payload);
  const steps = scopes.flatMap((scope) => scope.steps);
  if (ingredients.length > 500) throw new ContractError('recipe exceeds 500 aggregate ingredients');
  if (steps.length > 500) throw new ContractError('recipe exceeds 500 aggregate steps');
  const ingredientIds = ingredients.map((item) => item.id); const stepIds = steps.map((step) => step.id);
  if (new Set(ingredientIds).size !== ingredientIds.length) throw new ContractError('ingredient IDs must be unique');
  if (new Set(stepIds).size !== stepIds.length) throw new ContractError('step IDs must be unique');
  walk(payload, (item) => { if (Object.keys(item).length === 2 && Object.hasOwn(item, 'n') && Object.hasOwn(item, 'd')) rational(item); });
  for (const item of ingredients) {
    const q = item.measurement.quantity;
    if (q.kind === 'range' && cmp(q.min, q.max) > 0) throw new ContractError(`ingredient range is inverted: ${item.id}`);
    const packageQ = item.packageSize?.measurement.quantity;
    if (packageQ && !['exact', 'range'].includes(packageQ.kind)) throw new ContractError(`package size must be numeric: ${item.id}`);
    if (packageQ?.kind === 'range' && cmp(packageQ.min, packageQ.max) > 0) throw new ContractError(`package size range is inverted: ${item.id}`);
  }
  const referenceIds = new Set(), timerIds = new Set();
  for (const scope of scopes) for (const step of scope.steps) {
    const refs = step.ingredientIds ?? [];
    if (new Set(refs).size !== refs.length || refs.some((id) => !scope.ingredientIds.includes(id))) throw new ContractError(`step ingredient references must be unique and resolve: ${step.id}`);
    if (step.duration?.maxSeconds !== undefined && step.duration.minSeconds > step.duration.maxSeconds) throw new ContractError(`duration range is inverted: ${step.id}`);
    for (const temp of step.temperatures ?? []) if (temp.max !== undefined && temp.min > temp.max) throw new ContractError(`temperature range is inverted: ${step.id}`);
    if ([2,3].includes(payload.schemaVersion)) {
      if (step.content) {
        if (step.content.map((part) => part.kind === 'text' ? part.text : part.original).join('') !== step.text) throw new ContractError(`step content must reproduce original text: ${step.id}`);
        for (const part of step.content) if (part.kind === 'ingredient_quantity') {
          if (referenceIds.has(part.id) || !scope.ingredientIds.includes(part.ingredientId)) throw new ContractError(`ingredient quantity reference must be unique and resolve: ${step.id}`);
          referenceIds.add(part.id);
          if (part.quantity.kind === 'fraction') {
            if (cmp(part.quantity.value, {n:1,d:1}) > 0) throw new ContractError(`ingredient quantity fraction must not exceed one: ${part.id}`);
            const ingredient = ingredients.find((item) => item.id === part.ingredientId);
            if (!['exact','range'].includes(ingredient.measurement.quantity.kind)) throw new ContractError(`partial reference requires numeric ingredient quantity: ${part.id}`);
          }
        }
      }
      for (const suggestion of step.timerSuggestions ?? []) {
        if (timerIds.has(suggestion.id)) throw new ContractError(`timer suggestion IDs must be unique: ${suggestion.id}`);
        timerIds.add(suggestion.id);
      }
    }
  }
  if (payload.schemaVersion === 3 && payload.recipe.instructionSequence) {
    const methodBlocks = payload.recipe.instructionSequence.filter((block) => block.kind === 'method');
    if (methodBlocks.length !== 1) throw new ContractError('v3 recipes require exactly one method selection block');
    const methods = methodBlocks[0].methods, methodIds = methods.map((method) => method.id);
    if (new Set(methodIds).size !== methodIds.length || !methodIds.includes(payload.recipe.defaultMethodId)) throw new ContractError('method IDs must be unique and defaultMethodId must name a method');
  }
  if (payload.provenance.sourceUrl !== undefined) safeUrl(payload.provenance.sourceUrl, 'source URL');
  for (const photo of payload.recipe.photos ?? []) {
    if (photo.kind === 'external_url') safeUrl(photo.reference, 'photo URL');
    else if (/^(?:file:|\/|\\\\|[A-Za-z]:[\\/])/i.test(photo.reference)) throw new ContractError('asset references must be opaque IDs, not paths');
  }
  return payload;
}

export function resolveQuantityReference(payload, reference) {
  validateRecipe(payload);
  if (![2,3].includes(payload.schemaVersion) || reference?.kind !== 'ingredient_quantity') throw new ContractError('quantity reference requires a v2 or v3 recipe reference');
  const ingredient = allIngredientGroups(payload).flatMap((group) => group.items).find((item) => item.id === reference.ingredientId);
  if (!ingredient) throw new ContractError('quantity reference ingredient does not exist');
  const measurement = structuredClone(ingredient.measurement);
  if (reference.quantity.kind === 'fraction') {
    if (measurement.quantity.kind === 'exact') {
      try { measurement.quantity.value = multiply(measurement.quantity.value, reference.quantity.value); }
      catch (error) { if (error instanceof ContractError) return {resolved:false,original:reference.original}; throw error; }
    }
    else if (measurement.quantity.kind === 'range') {
      try {
        measurement.quantity.min = multiply(measurement.quantity.min, reference.quantity.value);
        measurement.quantity.max = multiply(measurement.quantity.max, reference.quantity.value);
      } catch (error) { if (error instanceof ContractError) return {resolved:false,original:reference.original}; throw error; }
    } else throw new ContractError('partial reference requires an exact or range quantity');
  }
  return measurement;
}

function allIngredientGroups(payload) {
  const recipe = payload.recipe, groups = [...recipe.ingredientGroups];
  if (payload.schemaVersion === 3) for (const block of recipe.instructionSequence ?? []) if (block.kind === 'method') for (const method of block.methods) groups.push(...(method.ingredientGroups ?? []));
  return groups;
}

function scopedSteps(payload) {
  const recipe = payload.recipe;
  if (payload.schemaVersion !== 3 || !recipe.instructionSequence) return [{methodId:null,ingredientIds:recipe.ingredientGroups.flatMap((group)=>group.items.map((item)=>item.id)),steps:recipe.instructionGroups.flatMap((group)=>group.steps)}];
  const sharedIds = recipe.ingredientGroups.flatMap((group)=>group.items.map((item)=>item.id)), scopes=[];
  for (const block of recipe.instructionSequence) {
    if (block.kind === 'shared') scopes.push({methodId:null,ingredientIds:sharedIds,steps:block.groups.flatMap((group)=>group.steps)});
    else for (const method of block.methods) scopes.push({methodId:method.id,ingredientIds:[...sharedIds,...(method.ingredientGroups??[]).flatMap((group)=>group.items.map((item)=>item.id))],steps:method.instructionGroups.flatMap((group)=>group.steps)});
  }
  return scopes;
}

export function projectRecipeMethod(payload, methodId = payload.recipe.defaultMethodId) {
  validateRecipe(payload);
  if (payload.schemaVersion !== 3) return structuredClone(payload.recipe);
  const recipe=payload.recipe;
  if (!recipe.instructionSequence) return structuredClone(recipe);
  const block=recipe.instructionSequence.find((item)=>item.kind==='method');
  const method=block.methods.find((item)=>item.id===methodId);
  if (!method) throw new ContractError('selected method does not exist');
  const ingredientGroups=[...recipe.ingredientGroups,...(method.ingredientGroups??[])];
  const instructionGroups=[];
  for (const item of recipe.instructionSequence) instructionGroups.push(...(item.kind==='shared'?item.groups:item.methods.find((entry)=>entry.id===methodId).instructionGroups));
  const equipment=[],seen=new Set();
  for (const label of [...(recipe.equipment??[]),...(method.equipment??[])]) { const key=label.trim().replace(/\s+/g,' ').toLocaleLowerCase(); if(!seen.has(key)){seen.add(key);equipment.push(label);} }
  return {...structuredClone(recipe),ingredientGroups,instructionGroups,equipment,...(method.times?{methodTimes:method.times}:{})};
}

export function validateEnvelope(envelope) {
  let encodedSize;
  try { encodedSize = Buffer.byteLength(canonicalize(envelope), 'utf8'); } catch { throw new ContractError('envelope is not valid interoperable JSON'); }
  if (encodedSize > MAX_JSON_BYTES) throw new ContractError('JSON exceeds 100 KiB');
  const isUpdate = envelope?.operation === 'update';
  schemaOrThrow(isUpdate ? validateUpdateEnvelopeSchema : validateEnvelopeSchema, envelope, 'envelope');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(envelope.submissionId)) throw new ContractError('submissionId must be a canonical UUID');
  if (isUpdate) {
    validateRecipe({ ...envelope.payload, provenance: { source: 'chatgpt' } });
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(envelope.recipeId)) throw new ContractError('recipeId must be a canonical UUID');
  } else validateRecipe(envelope.payload);
  return envelope;
}

export function canonicalDigest(payload) {
  validateRecipe(payload);
  const canonical = canonicalize(payload);
  if (canonical === undefined) throw new ContractError('payload cannot be canonicalized');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function submissionDigest(envelope) {
  if (envelope.operation !== 'update') return canonicalDigest(envelope.payload);
  const identity = {
    operation: 'update',
    recipeId: envelope.recipeId.toLowerCase(),
    expectedRevision: envelope.expectedRevision,
    changedFields: envelope.changedFields,
    payload: envelope.payload,
  };
  let canonical;
  try { canonical = canonicalize(identity); } catch { throw new ContractError('update cannot be canonicalized'); }
  if (canonical === undefined) throw new ContractError('update cannot be canonicalized');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
