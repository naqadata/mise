import { servingScale, type Measurement } from '@mise/core/quantity';

const SESSION_VERSION = 1;
const SESSION_PREFIX = 'mise.cookSession.v1.';
const memorySessions = new Map<string, CookSession>();

export type CookSession = {
  version: 1;
  recipeId: string;
  recipeRevision: number;
  activeStepId: string;
  checkedIngredientIds: string[];
  targetServings: string;
};

export type CookSessionInput = {
  recipeId: string;
  recipeRevision: number;
  stepIds: string[];
  ingredientIds: string[];
  servings?: Measurement;
  defaultTargetServings: string;
};

export function createDefaultCookSession(input: CookSessionInput): CookSession {
  return {
    version: SESSION_VERSION,
    recipeId: input.recipeId,
    recipeRevision: input.recipeRevision,
    activeStepId: input.stepIds[0] || '',
    checkedIngredientIds: [],
    targetServings: input.defaultTargetServings,
  };
}

function storageKey(recipeId: string): string {
  return `${SESSION_PREFIX}${encodeURIComponent(recipeId)}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validTarget(servings: Measurement | undefined, target: unknown): target is string {
  return typeof target === 'string' && target.length <= 64 && !!servingScale(servings, target);
}

function reconcileSession(value: unknown, input: CookSessionInput): CookSession | null {
  if (!isObject(value) || value.version !== SESSION_VERSION || value.recipeId !== input.recipeId) return null;
  if (!Number.isSafeInteger(value.recipeRevision) || (value.recipeRevision as number) > input.recipeRevision) return null;
  if (typeof value.activeStepId !== 'string' || !Array.isArray(value.checkedIngredientIds)) return null;
  if (value.checkedIngredientIds.some(id => typeof id !== 'string')) return null;

  const stepIds = new Set(input.stepIds);
  const ingredientIds = new Set(input.ingredientIds);
  const activeStepId = stepIds.has(value.activeStepId) ? value.activeStepId : input.stepIds[0] || '';
  const checkedIngredientIds = [...new Set(value.checkedIngredientIds.filter((id): id is string => typeof id === 'string' && ingredientIds.has(id)))];
  const targetServings = validTarget(input.servings, value.targetServings) ? value.targetServings : input.defaultTargetServings;

  return {
    version: SESSION_VERSION,
    recipeId: input.recipeId,
    recipeRevision: input.recipeRevision,
    activeStepId,
    checkedIngredientIds,
    targetServings,
  };
}

export function loadCookSession(input: CookSessionInput): { session: CookSession; storageAvailable: boolean } {
  const key = storageKey(input.recipeId);
  if (memorySessions.has(key)) {
    const session = reconcileSession(memorySessions.get(key), input);
    return { session: session || createDefaultCookSession(input), storageAvailable: false };
  }

  let saved: string | null;
  try {
    saved = localStorage.getItem(key);
  } catch {
    return { session: createDefaultCookSession(input), storageAvailable: false };
  }
  if (!saved) {
    const session = createDefaultCookSession(input);
    return { session, storageAvailable: saveCookSession(session) };
  }
  try {
    const session = reconcileSession(JSON.parse(saved) as unknown, input);
    const reconciled = session || createDefaultCookSession(input);
    return { session: reconciled, storageAvailable: saveCookSession(reconciled) };
  } catch {
    const session = createDefaultCookSession(input);
    return { session, storageAvailable: saveCookSession(session) };
  }
}

export function saveCookSession(session: CookSession): boolean {
  const key = storageKey(session.recipeId);
  try {
    localStorage.setItem(key, JSON.stringify(session));
    memorySessions.delete(key);
    return true;
  } catch {
    memorySessions.set(key, session);
    return false;
  }
}
