import type { RecipeRecord, RecipeSearchCriteria, RecipeSearchResult } from './cookbookApi';
import { getRecipe, searchRecipes } from './cookbookApi';
import { publishOfflineCookbook, readOfflineCookbook, searchOfflineCookbook, type OfflineCookbookSnapshot } from './offlineCookbook';

const REFRESH_PAGE_SIZE = 100;

function canUseOfflineCopy(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const reason = error as { status?: unknown; code?: unknown; name?: unknown };
  return reason.name !== 'AbortError' && (reason.code === 'network' || reason.code === 'timeout' || (typeof reason.status === 'number' && reason.status >= 500));
}

export async function searchRecipesWithOfflineFallback(criteria: RecipeSearchCriteria, signal?: AbortSignal): Promise<RecipeSearchResult> {
  try {
    return await searchRecipes(criteria, signal);
  } catch (error) {
    if (!canUseOfflineCopy(error)) throw error;
    const snapshot = await readOfflineCookbook();
    if (!snapshot) throw error;
    return searchOfflineCookbook(snapshot, criteria);
  }
}

export async function getRecipeWithOfflineFallback(id: string, signal?: AbortSignal): Promise<RecipeRecord> {
  try {
    return await getRecipe(id, signal);
  } catch (error) {
    if (!canUseOfflineCopy(error)) throw error;
    const snapshot = await readOfflineCookbook();
    const record = snapshot?.records.find((candidate) => candidate.id === id);
    if (!record) throw error;
    return record;
  }
}

export async function refreshOfflineCookbook(signal?: AbortSignal): Promise<OfflineCookbookSnapshot & { generation: string }> {
  const first = await searchRecipes({ sort: 'added', limit: REFRESH_PAGE_SIZE, offset: 0 }, signal);
  if (!Number.isSafeInteger(first.allTotal) || first.allTotal < 0 || first.total !== first.allTotal || !Array.isArray(first.items)) {
    throw new Error('The cookbook returned an incomplete recipe list. The previous offline cache was kept.');
  }
  const expectedTotal = first.allTotal;
  const records = [...first.items];
  const categoryIdentities = { ...first.categoryIdentities };
  if (records.length > expectedTotal || records.length > REFRESH_PAGE_SIZE) {
    throw new Error('The cookbook returned an invalid recipe page. The previous offline cache was kept.');
  }
  for (let offset = records.length; offset < expectedTotal; offset += REFRESH_PAGE_SIZE) {
    if (signal?.aborted) throw new DOMException('Refresh cancelled.', 'AbortError');
    const next = await searchRecipes({ sort: 'added', limit: REFRESH_PAGE_SIZE, offset }, signal);
    if (next.allTotal !== expectedTotal || next.total !== expectedTotal || !Array.isArray(next.items) || next.items.length === 0 || next.items.length > REFRESH_PAGE_SIZE) {
      throw new Error('The cookbook changed while refreshing. The previous offline cache was kept; retry when it is stable.');
    }
    records.push(...next.items);
    Object.assign(categoryIdentities, next.categoryIdentities);
  }
  if (records.length !== expectedTotal || new Set(records.map((record) => record.id)).size !== records.length) {
    throw new Error('The cookbook returned an incomplete or duplicate recipe list. The previous offline cache was kept.');
  }
  return publishOfflineCookbook({ records, categories: first.categories, tags: first.tags, categoryIdentities });
}
