import AsyncStorage from '@react-native-async-storage/async-storage';
import { servingScale, type Measurement } from '@mise/core/quantity';

const SESSION_VERSION = 1;
export const SESSION_PREFIX = 'mise.cookSession.v1.';
export const METHOD_PREFIX = 'mise.cookMethods.v1.';

export type MethodProgress = { activeStepId: string; checkedIngredientIds: string[] };
export type CookSession = {
  version: 1;
  recipeId: string;
  recipeRevision: number;
  recipeTitle: string;
  activeStepId: string;
  checkedIngredientIds: string[];
  targetServings: string;
  selectedMethodId: string;
  updatedAt: string;
};
export type CookSessionInput = {
  recipeId: string;
  recipeRevision: number;
  recipeTitle: string;
  stepIds: string[];
  ingredientIds: string[];
  servings?: Measurement;
  defaultTargetServings: string;
  requestedTargetServings?: string;
  selectedMethodId: string;
};
export type MethodState = { version: 1; methodProgress: Record<string, MethodProgress>; selectedMethodId: string };

export function sessionKey(recipeId: string): string { return `${SESSION_PREFIX}${encodeURIComponent(recipeId)}`; }
export function methodKey(recipeId: string): string { return `${METHOD_PREFIX}${encodeURIComponent(recipeId)}`; }

function isObject(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function validTarget(servings: Measurement | undefined, target: unknown): target is string {
  return typeof target === 'string' && target.length <= 64 && !!servingScale(servings, target);
}
function defaultSession(input: CookSessionInput): CookSession {
  return {
    version: SESSION_VERSION, recipeId: input.recipeId, recipeRevision: input.recipeRevision,
    recipeTitle: input.recipeTitle, activeStepId: input.stepIds[0] || '', checkedIngredientIds: [],
    targetServings: validTarget(input.servings, input.requestedTargetServings) ? input.requestedTargetServings : input.defaultTargetServings,
    selectedMethodId: input.selectedMethodId, updatedAt: new Date().toISOString(),
  };
}
function reconcile(value: unknown, input: CookSessionInput): CookSession | null {
  if (!isObject(value) || value.version !== SESSION_VERSION || value.recipeId !== input.recipeId) return null;
  if (!Number.isSafeInteger(value.recipeRevision) || (value.recipeRevision as number) > input.recipeRevision) return null;
  if (typeof value.activeStepId !== 'string' || !Array.isArray(value.checkedIngredientIds) || value.checkedIngredientIds.some((id) => typeof id !== 'string')) return null;
  const steps = new Set(input.stepIds);
  const ingredients = new Set(input.ingredientIds);
  return {
    version: SESSION_VERSION, recipeId: input.recipeId, recipeRevision: input.recipeRevision,
    recipeTitle: input.recipeTitle,
    activeStepId: steps.has(value.activeStepId) ? value.activeStepId : input.stepIds[0] || '',
    checkedIngredientIds: [...new Set((value.checkedIngredientIds as string[]).filter((id) => ingredients.has(id)))],
    targetServings: validTarget(input.servings, value.targetServings) ? value.targetServings : input.defaultTargetServings,
    selectedMethodId: input.selectedMethodId,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString(),
  };
}

export async function loadCookSession(input: CookSessionInput, options: { allowPersistence?: boolean } = {}): Promise<{ session: CookSession; storageAvailable: boolean; storageReadable: boolean }> {
  let raw: string | null;
  try {
    raw = await AsyncStorage.getItem(sessionKey(input.recipeId));
  } catch {
    return { session: defaultSession(input), storageAvailable: false, storageReadable: false };
  }

  let session: CookSession;
  try {
    const saved = raw ? reconcile(JSON.parse(raw) as unknown, input) : null;
    session = saved || defaultSession(input);
  } catch {
    session = defaultSession(input);
  }

  if (options.allowPersistence === false) return { session, storageAvailable: false, storageReadable: true };

  try {
    await AsyncStorage.setItem(sessionKey(input.recipeId), JSON.stringify(session));
    return { session, storageAvailable: true, storageReadable: true };
  } catch {
    return { session, storageAvailable: false, storageReadable: true };
  }
}

export async function saveCookSession(session: CookSession): Promise<boolean> {
  try { await AsyncStorage.setItem(sessionKey(session.recipeId), JSON.stringify({ ...session, updatedAt: new Date().toISOString() })); return true; }
  catch { return false; }
}

export function parseMethodState(raw: string | null, methodIds: string[], fallbackMethodId: string, stepIdsByMethod: Record<string, Set<string>>, ingredientIdsByMethod: Record<string, Set<string>>): MethodState {
  let value: unknown;
  try { value = JSON.parse(raw || 'null'); } catch { value = null; }
  const object = isObject(value) && value.version === 1 ? value : {};
  const rawProgress = isObject(object.methodProgress) ? object.methodProgress : {};
  const methodProgress: Record<string, MethodProgress> = {};
  for (const id of methodIds) {
    const saved = rawProgress[id];
    const fallbackStep = [...(stepIdsByMethod[id] || [])][0] || '';
    const activeStepId = isObject(saved) && typeof saved.activeStepId === 'string' && stepIdsByMethod[id]?.has(saved.activeStepId) ? saved.activeStepId : fallbackStep;
    const checkedIngredientIds = isObject(saved) && Array.isArray(saved.checkedIngredientIds)
      ? [...new Set(saved.checkedIngredientIds.filter((item): item is string => typeof item === 'string' && ingredientIdsByMethod[id]?.has(item)))]
      : [];
    methodProgress[id] = { activeStepId, checkedIngredientIds };
  }
  const selectedMethodId = typeof object.selectedMethodId === 'string' && methodIds.includes(object.selectedMethodId) ? object.selectedMethodId : fallbackMethodId;
  return { version: 1, methodProgress, selectedMethodId };
}

export async function listCookSessions(): Promise<CookSession[]> {
  const keys = await AsyncStorage.getAllKeys();
  const sessionKeys = keys.filter((key) => key.startsWith(SESSION_PREFIX));
  const values = await AsyncStorage.multiGet(sessionKeys);
  return values.flatMap(([, raw]) => {
    if (!raw) return [];
    try {
      const value: unknown = JSON.parse(raw);
      if (!isObject(value) || value.version !== SESSION_VERSION || typeof value.recipeId !== 'string' || typeof value.recipeTitle !== 'string'
        || !Number.isSafeInteger(value.recipeRevision) || typeof value.activeStepId !== 'string'
        || !Array.isArray(value.checkedIngredientIds) || value.checkedIngredientIds.some((id) => typeof id !== 'string')
        || typeof value.targetServings !== 'string' || typeof value.selectedMethodId !== 'string'
        || typeof value.updatedAt !== 'string') return [];
      return [value as unknown as CookSession];
    } catch { return []; }
  }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
