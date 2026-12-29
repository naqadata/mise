import Constants from 'expo-constants';
import type { Ingredient, Measurement } from '@mise/core/quantity';

const API_ORIGIN = Constants.expoConfig?.extra?.miseApiOrigin as string | undefined;
const REQUEST_TIMEOUT_MS = 10_000;

export type Category = { identity: string; label: string; count: number };
export type DisplayDuration = { display: string };
export type RecipeStep = {
  id: string;
  text: string;
  content?: Array<
    | { kind: 'text'; text: string }
    | { kind: 'ingredient_quantity'; id: string; ingredientId: string; original: string; quantity: { kind: 'full' | 'fraction'; value?: { n: number; d: number } } }
  >;
  duration?: DisplayDuration;
  temperatures?: DisplayDuration[];
  timerSuggestions?: Array<{ id: string; label: string; seconds: number }>;
};
export type RecipeGroup<T> = { name?: string; items: T[] };
export type RecipeInstructionGroup = { name?: string; steps: RecipeStep[] };
export type RecipePhoto = { kind: 'asset_id' | 'external_url'; reference: string; caption?: string };
export type Recipe = {
  title: string;
  description?: string;
  category?: string;
  cuisine?: string;
  tags?: string[];
  yield?: { display: string; measurement?: Measurement };
  times?: Record<string, DisplayDuration | DisplayDuration[] | Array<{ label: string; duration: DisplayDuration }> | undefined>;
  methodTimes?: Record<string, DisplayDuration>;
  equipment?: string[];
  ingredientGroups: RecipeGroup<Ingredient>[];
  instructionGroups?: RecipeInstructionGroup[];
  instructionSequence?: unknown[];
  defaultMethodId?: string;
  selectedMethod?: { id: string; name: string };
  photos?: RecipePhoto[];
  notes?: Array<{ kind: string; text: string }>;
};
export type RecipeRecord = {
  id: string;
  revision: number;
  created_at: string;
  updated_at: string;
  payload: { schemaVersion?: 1 | 2 | 3; recipe: Recipe; provenance?: Record<string, string> };
};
export type RecipeSearchResult = {
  items: RecipeRecord[];
  categoryIdentities: Record<string, string>;
  total: number;
  allTotal: number;
  categories: Category[];
  tags: Category[];
};
export type RecipeSearchCriteria = {
  query?: string;
  category?: string | null;
  tag?: string | null;
  max_total_seconds?: number | null;
  sort?: 'relevance' | 'name' | 'added' | 'modified' | 'time';
  favorite_ids?: string[];
  favorites_only?: boolean;
  limit?: number;
  offset?: number;
};

export class CookbookApiError extends Error {
  constructor(message: string, readonly status?: number, readonly code?: 'timeout' | 'network' | 'http') {
    super(message);
    this.name = 'CookbookApiError';
  }
}

function endpoint(path: string): string {
  if (!API_ORIGIN) throw new CookbookApiError('Cookbook origin is not configured. Rebuild the development app.', undefined, 'network');
  return `${API_ORIGIN}${path}`;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const externalSignal = init?.signal;
  const abortFromCaller = () => controller.abort();
  if (externalSignal?.aborted) controller.abort();
  else externalSignal?.addEventListener('abort', abortFromCaller, { once: true });
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(endpoint(path), { ...init, signal: controller.signal });
    if (!response.ok) {
      throw new CookbookApiError(
        response.status === 404 ? 'This recipe was not found.' : `The cookbook service returned HTTP ${response.status}.`,
        response.status,
        'http',
      );
    }
    return await response.json() as T;
  } catch (error) {
    if (error instanceof CookbookApiError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new CookbookApiError('The cookbook service did not respond within 10 seconds.', undefined, 'timeout');
    }
    throw new CookbookApiError('Could not reach the cookbook service. Check the trusted LAN connection and try again.', undefined, 'network');
  } finally {
    clearTimeout(timeout);
    externalSignal?.removeEventListener('abort', abortFromCaller);
  }
}

export function checkCookbookHealth(signal?: AbortSignal): Promise<{ status: string; service: string }> {
  return requestJson('/api/health', { signal });
}

export function searchRecipes(criteria: RecipeSearchCriteria, signal?: AbortSignal): Promise<RecipeSearchResult> {
  return requestJson('/api/recipes/search', {
    method: 'POST',
    // The private API requires an exact same-origin header for unsafe methods.
    // Native fetch does not add the browser Origin header automatically.
    headers: { 'Content-Type': 'application/json', Origin: API_ORIGIN || '' },
    body: JSON.stringify(criteria),
    signal,
  });
}

export function getRecipe(id: string, signal?: AbortSignal): Promise<RecipeRecord> {
  return requestJson(`/api/recipes/${encodeURIComponent(id)}`, { signal });
}

export async function deleteRecipe(id: string, revision: number): Promise<void> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(endpoint(`/api/recipes/${encodeURIComponent(id)}`), {
      method: 'DELETE',
      cache: 'no-store',
      headers: { 'If-Match': `"${revision}"`, Origin: API_ORIGIN || '' },
      signal: controller.signal,
    });
    if (response.status === 409) throw new CookbookApiError('This recipe changed since you opened it. Reload and review it before deleting.', 409, 'http');
    if (response.status === 404) throw new CookbookApiError('This recipe no longer exists. Return to the cookbook to refresh.', 404, 'http');
    if (response.status !== 204) {
      throw new CookbookApiError(`The recipe could not be deleted (HTTP ${response.status}). Try again.`, response.status, 'http');
    }
  } catch (error) {
    if (error instanceof CookbookApiError) throw error;
    if (error instanceof Error && error.name === 'AbortError') throw new CookbookApiError('The delete request timed out. Check the cookbook before trying again.', undefined, 'timeout');
    throw new CookbookApiError('Could not reach the cookbook service. Check the trusted LAN connection and try again.', undefined, 'network');
  } finally {
    clearTimeout(timeout);
  }
}
