import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';
import type { Category, RecipeRecord, RecipeSearchCriteria, RecipeSearchResult } from './cookbookApi';

const ACTIVE_GENERATION_KEY = 'mise.offlineCookbook.generation.v1';
const DELETED_RECIPE_IDS_KEY = 'mise.offlineCookbook.deletedRecipeIds.v1';
const CACHE_DIRECTORY_NAME = 'mise-cookbook-cache';
const SNAPSHOT_FILE_NAME = 'snapshot.json';
const MAX_PHOTO_BYTES = 20 * 1024 * 1024;
const MAX_MEDIA_BYTES = 256 * 1024 * 1024;
const PHOTO_TIMEOUT_MS = 15_000;

export type OfflineCookbookSnapshot = {
  version: 1;
  refreshedAt: string;
  records: RecipeRecord[];
  categories: Category[];
  tags: Category[];
  categoryIdentities: Record<string, string>;
  photoFiles: Record<string, string>;
  mediaBytes: number;
};

function generationDirectory(generation: string) {
  return new Directory(Paths.document, CACHE_DIRECTORY_NAME, generation);
}

function removeInactiveGenerations(activeGeneration?: string): void {
  const root = new Directory(Paths.document, CACHE_DIRECTORY_NAME);
  if (!root.exists) return;
  for (const entry of root.list()) {
    if (entry instanceof Directory && entry.name.startsWith('snapshot-') && entry.name !== activeGeneration) {
      try { entry.delete(); } catch { /* Cache generations not selected by the pointer are safe to retry later. */ }
    }
  }
}

function isRecord(value: unknown): value is RecipeRecord {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<RecipeRecord>;
  const recipe = candidate.payload?.recipe;
  const validIngredients = !!recipe && Array.isArray(recipe.ingredientGroups)
    && recipe.ingredientGroups.every((group) => !!group && typeof group === 'object' && Array.isArray(group.items));
  const validInstructions = !!recipe && (recipe.instructionGroups === undefined || (Array.isArray(recipe.instructionGroups)
    && recipe.instructionGroups.every((group) => !!group && typeof group === 'object' && Array.isArray(group.steps))));
  const validPhotos = !!recipe && (recipe.photos === undefined || (Array.isArray(recipe.photos)
    && recipe.photos.every((photo) => !!photo && typeof photo.reference === 'string'
      && (photo.kind === 'external_url' || photo.kind === 'asset_id'))));
  return typeof candidate.id === 'string' && candidate.id.length > 0
    && Number.isInteger(candidate.revision) && (candidate.revision || 0) > 0
    && typeof candidate.created_at === 'string' && typeof candidate.updated_at === 'string'
    && !!recipe && typeof recipe === 'object'
    && typeof recipe.title === 'string' && recipe.title.trim().length > 0
    && validIngredients && validInstructions && validPhotos;
}

function isCategory(value: unknown): value is Category {
  if (!value || typeof value !== 'object') return false;
  const category = value as Partial<Category>;
  return typeof category.identity === 'string' && typeof category.label === 'string'
    && Number.isSafeInteger(category.count) && (category.count || 0) >= 0;
}

function parseSnapshot(raw: string, generation: string): OfflineCookbookSnapshot {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== 'object') throw new Error('Saved cookbook data is invalid.');
  const snapshot = value as Partial<OfflineCookbookSnapshot>;
  if (snapshot.version !== 1 || typeof snapshot.refreshedAt !== 'string'
    || !Number.isFinite(Date.parse(snapshot.refreshedAt))
    || !Array.isArray(snapshot.records) || !snapshot.records.every(isRecord)
    || !Array.isArray(snapshot.categories) || !snapshot.categories.every(isCategory)
    || !Array.isArray(snapshot.tags) || !snapshot.tags.every(isCategory)
    || !snapshot.categoryIdentities || typeof snapshot.categoryIdentities !== 'object'
    || Array.isArray(snapshot.categoryIdentities)
    || !snapshot.photoFiles || typeof snapshot.photoFiles !== 'object'
    || Array.isArray(snapshot.photoFiles)
    || !Object.values(snapshot.categoryIdentities).every((identity) => typeof identity === 'string')
    || !Object.values(snapshot.photoFiles).every((name) => typeof name === 'string' && /^photo-\d+\.(?:jpe?g|png|webp|gif)$/.test(name))
    || !Number.isSafeInteger(snapshot.mediaBytes) || (snapshot.mediaBytes || 0) < 0) {
    throw new Error('Saved cookbook data is incomplete. Refresh to replace it.');
  }
  if (new Set(snapshot.records.map((record) => record.id)).size !== snapshot.records.length) {
    throw new Error('Saved cookbook data contains duplicate recipes. Refresh to replace it.');
  }
  return { ...snapshot, version: 1, generation } as OfflineCookbookSnapshot & { generation: string };
}

export async function readOfflineCookbook(): Promise<(OfflineCookbookSnapshot & { generation: string }) | null> {
  const generation = await AsyncStorage.getItem(ACTIVE_GENERATION_KEY);
  if (!generation) return null;
  if (!/^snapshot-\d+-[a-z0-9]+$/.test(generation)) throw new Error('The saved cookbook cache pointer is invalid. Refresh to replace it.');
  const file = new File(generationDirectory(generation), SNAPSHOT_FILE_NAME);
  if (!file.exists) throw new Error('The saved cookbook cache is missing. Refresh to replace it.');
  const snapshot = parseSnapshot(file.textSync(), generation) as OfflineCookbookSnapshot & { generation: string };
  const deletedIds = await readDeletedRecipeIds();
  return deletedIds.size ? { ...snapshot, records: snapshot.records.filter((record) => !deletedIds.has(record.id)) } : snapshot;
}

async function readDeletedRecipeIds(): Promise<Set<string>> {
  const raw = await AsyncStorage.getItem(DELETED_RECIPE_IDS_KEY);
  if (!raw) return new Set();
  const ids: unknown = JSON.parse(raw);
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new Error('The deleted recipe cache is invalid. Refresh the cookbook before using offline data.');
  return new Set(ids as string[]);
}

export async function readDeletedOfflineRecipeIds(): Promise<Set<string>> {
  return readDeletedRecipeIds();
}

/** Persist a deletion guard before the online DELETE so stale offline snapshots cannot resurrect it. */
export async function suppressDeletedOfflineRecipe(id: string): Promise<void> {
  const deletedIds = await readDeletedRecipeIds();
  deletedIds.add(id);
  await AsyncStorage.setItem(DELETED_RECIPE_IDS_KEY, JSON.stringify([...deletedIds]));
}

/** Remove a deletion guard only after a live GET has confirmed that the recipe still exists. */
export async function clearDeletedOfflineRecipeSuppression(id: string): Promise<void> {
  const deletedIds = await readDeletedRecipeIds();
  if (!deletedIds.delete(id)) return;
  if (deletedIds.size) await AsyncStorage.setItem(DELETED_RECIPE_IDS_KEY, JSON.stringify([...deletedIds]));
  else await AsyncStorage.removeItem(DELETED_RECIPE_IDS_KEY);
}

function fileExtension(uri: string): string {
  try {
    const suffix = new URL(uri).pathname.match(/\.([a-z0-9]{1,5})$/i)?.[1]?.toLowerCase();
    return suffix && ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(suffix) ? suffix : 'jpg';
  } catch {
    throw new Error('A recipe photo URL is invalid. The previous offline cookbook was kept.');
  }
}

async function downloadPhoto(uri: string, file: File, currentMediaBytes: number): Promise<number> {
  let url: URL;
  try { url = new URL(uri); } catch { throw new Error('A recipe photo URL is invalid. The previous offline cookbook was kept.'); }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('A recipe photo URL is not a safe HTTPS address. The previous offline cookbook was kept.');
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PHOTO_TIMEOUT_MS);
  try {
    const response = await fetch(url.toString(), { signal: controller.signal });
    if (!response.ok) throw new Error(`Recipe photo download returned HTTP ${response.status}. The previous offline cookbook was kept.`);
    if (response.url) {
      const finalUrl = new URL(response.url);
      if (finalUrl.protocol !== 'https:' || finalUrl.username || finalUrl.password) {
        throw new Error('A recipe photo redirected to an unsafe address. The previous offline cookbook was kept.');
      }
    }
    const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!contentType || !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(contentType)) {
      throw new Error('A recipe photo URL did not return a supported image. The previous offline cookbook was kept.');
    }
    const announcedSize = Number(response.headers.get('content-length') || 0);
    if (announcedSize > MAX_PHOTO_BYTES || currentMediaBytes + announcedSize > MAX_MEDIA_BYTES) {
      throw new Error('Recipe photos exceed the offline cache size limit. The previous offline cookbook was kept.');
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_PHOTO_BYTES || currentMediaBytes + bytes.byteLength > MAX_MEDIA_BYTES) {
      throw new Error('Recipe photos exceed the offline cache size limit. The previous offline cookbook was kept.');
    }
    await file.write(bytes);
    return bytes.byteLength;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('A recipe photo download timed out. The previous offline cookbook was kept.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function publishOfflineCookbook(input: Omit<OfflineCookbookSnapshot, 'version' | 'refreshedAt' | 'photoFiles' | 'mediaBytes'>): Promise<OfflineCookbookSnapshot & { generation: string }> {
  const previous = await readOfflineCookbook().catch(() => null);
  // Keep the active generation in place while readers may still hold its pointer.
  // Prune older or abandoned generations before staging the next complete copy.
  removeInactiveGenerations(previous?.generation);
  const previousRecords = new Map((previous?.records || []).map((record) => [record.id, record]));
  const generation = `snapshot-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  const directory = generationDirectory(generation);
  directory.create({ idempotent: true, intermediates: true });
  const photoFiles: Record<string, string> = {};
  let mediaBytes = 0;
  try {
    let photoIndex = 0;
    for (const record of input.records) {
      for (const photo of record.payload.recipe.photos || []) {
        if (photo.kind !== 'external_url' || photoFiles[photo.reference]) continue;
        if (mediaBytes >= MAX_MEDIA_BYTES) continue;
        let destination: File | null = null;
        try {
          const name = `photo-${photoIndex++}.${fileExtension(photo.reference)}`;
          destination = new File(directory, name);
          const priorRecord = previousRecords.get(record.id);
          const priorPhoto = priorRecord?.revision === record.revision
            ? priorRecord.payload.recipe.photos?.some((candidate) => candidate.kind === 'external_url' && candidate.reference === photo.reference)
            : false;
          const priorName = previous?.photoFiles[photo.reference];
          const priorFile = previous && priorName ? new File(generationDirectory(previous.generation), priorName) : null;
          const byteCount = priorPhoto && priorFile?.exists && priorFile.size <= MAX_PHOTO_BYTES && mediaBytes + priorFile.size <= MAX_MEDIA_BYTES
            ? (await priorFile.copy(destination), priorFile.size)
            : await downloadPhoto(photo.reference, destination, mediaBytes);
          photoFiles[photo.reference] = destination.name;
          mediaBytes += byteCount;
        } catch {
          try { if (destination?.exists) destination.delete(); } catch { /* An unavailable optional photo cannot invalidate recipe data. */ }
        }
      }
    }
    let snapshot: OfflineCookbookSnapshot = {
      version: 1,
      refreshedAt: new Date().toISOString(),
      records: input.records,
      categories: input.categories,
      tags: input.tags,
      categoryIdentities: input.categoryIdentities,
      photoFiles,
      mediaBytes,
    };
    const file = new File(directory, SNAPSHOT_FILE_NAME);
    file.create();
    await file.write(JSON.stringify(snapshot));
    const deletedIds = await readDeletedRecipeIds();
    if (deletedIds.size) {
      snapshot = { ...snapshot, records: snapshot.records.filter((record) => !deletedIds.has(record.id)) };
      await file.write(JSON.stringify(snapshot));
    }
    parseSnapshot(file.textSync(), generation);
    await AsyncStorage.setItem(ACTIVE_GENERATION_KEY, generation);
    return { ...snapshot, generation };
  } catch (error) {
    try { if (directory.exists) directory.delete(); } catch { /* The active generation remains selected; an orphan is harmless. */ }
    throw error;
  }
}

export async function clearOfflineCookbook(): Promise<void> {
  await AsyncStorage.removeItem(ACTIVE_GENERATION_KEY);
  await AsyncStorage.removeItem(DELETED_RECIPE_IDS_KEY);
  removeInactiveGenerations();
}

export function offlinePhotoUri(snapshot: OfflineCookbookSnapshot & { generation: string } | null, reference: string): string | null {
  if (!snapshot) return null;
  const name = snapshot.photoFiles[reference];
  if (!name) return null;
  const file = new File(generationDirectory(snapshot.generation), name);
  return file.exists ? file.uri : null;
}

const compareText = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase().trim().replace(/\s+/g, ' ');
const tokens = (value: string) => [...new Set(normalize(value).match(/[\p{L}\p{N}_]+/gu) || [])];

function searchableText(record: RecipeRecord): string[] {
  const recipe = record.payload.recipe;
  const values: string[] = [];
  for (const value of [recipe.title, recipe.description, recipe.category, recipe.cuisine, recipe.yield?.display, ...(recipe.tags || []), ...(recipe.equipment || [])]) {
    if (typeof value === 'string') values.push(value);
  }
  for (const duration of Object.values(recipe.times || {})) {
    if (Array.isArray(duration)) for (const item of duration) {
      if ('duration' in item) values.push(item.label, item.duration.display);
      else values.push(item.display);
    }
    else if (duration && !Array.isArray(duration)) values.push(duration.display);
  }
  for (const group of recipe.ingredientGroups || []) {
    if (group.name) values.push(group.name);
    for (const ingredient of group.items) {
      const extended = ingredient as typeof ingredient & { conversionNote?: string; substitutions?: Array<{ name: string; display: string; note?: string }> };
      values.push(ingredient.name, ingredient.display, ingredient.preparation || '', ingredient.originalDisplay || '', extended.conversionNote || '');
      for (const substitution of extended.substitutions || []) values.push(substitution.name, substitution.display, substitution.note || '');
    }
  }
  for (const group of recipe.instructionGroups || []) {
    if (group.name) values.push(group.name);
    for (const step of group.steps) {
      values.push(step.text, step.duration?.display || '', ...(step.temperatures || []).map((item) => item.display));
    }
  }
  for (const note of recipe.notes || []) values.push(note.text);
  for (const photo of recipe.photos || []) if (photo.caption) values.push(photo.caption);
  return values;
}

function totalTimeSeconds(record: RecipeRecord): number | null {
  const times = record.payload.recipe.times || {};
  const durationSeconds = (value: unknown): number | null => {
    if (!value || typeof value !== 'object') return null;
    const duration = value as { minSeconds?: number; maxSeconds?: number };
    return Number.isFinite(duration.maxSeconds) ? duration.maxSeconds! : Number.isFinite(duration.minSeconds) ? duration.minSeconds! : null;
  };
  if (times.total) return durationSeconds(times.total);
  const pieces = [times.prep, times.cook, times.rest, ...(Array.isArray(times.other) ? times.other.flatMap((item) => 'duration' in item ? [item.duration] : []) : [])].filter(Boolean);
  if (!pieces.length) return null;
  const seconds = pieces.map(durationSeconds);
  return seconds.some((value) => value === null) ? null : seconds.reduce<number>((sum, value) => sum + (value || 0), 0);
}

function makeCategories(records: RecipeRecord[], kind: 'category' | 'tag'): Category[] {
  const groups = new Map<string, Map<string, number>>();
  for (const record of records) {
    const labels = kind === 'category'
      ? [record.payload.recipe.category].filter((value): value is string => !!value)
      : record.payload.recipe.tags || [];
    const seen = new Set<string>();
    for (const label of labels) {
      const identity = normalize(label);
      if (!identity || seen.has(identity)) continue;
      seen.add(identity);
      const values = groups.get(identity) || new Map<string, number>();
      values.set(label, (values.get(label) || 0) + 1);
      groups.set(identity, values);
    }
  }
  return [...groups].map(([identity, labels]) => {
    const label = [...labels].sort(([left, leftCount], [right, rightCount]) => rightCount - leftCount
      || Number(left === left.toLocaleUpperCase()) - Number(right === right.toLocaleUpperCase())
      || compareText(normalize(left), normalize(right)) || compareText(left, right))[0][0];
    return { identity, label: kind === 'tag' ? identity : label, count: [...labels.values()].reduce((sum, count) => sum + count, 0) };
  }).sort((left, right) => compareText(normalize(left.label), normalize(right.label)) || compareText(left.identity, right.identity));
}

export function searchOfflineCookbook(snapshot: OfflineCookbookSnapshot, criteria: RecipeSearchCriteria): RecipeSearchResult {
  const query = criteria.query || '';
  const queryTerms = tokens(query);
  const favoriteIds = new Set(criteria.favorite_ids || []);
  const items = snapshot.records.filter((record) => {
    const recipe = record.payload.recipe;
    const terms = new Set(searchableText(record).flatMap(tokens));
    return queryTerms.every((term) => terms.has(term))
      && (!criteria.category || normalize(recipe.category || '') === normalize(criteria.category))
      && (!criteria.tag || (recipe.tags || []).some((tag) => normalize(tag) === normalize(criteria.tag!)))
      && (criteria.max_total_seconds == null || ((totalTimeSeconds(record) ?? Infinity) <= criteria.max_total_seconds))
      && (!criteria.favorites_only || favoriteIds.has(record.id));
  });
  const normalizedQuery = normalize(query);
  const sort = criteria.sort || 'name';
  items.sort((left, right) => {
    const leftTitle = left.payload.recipe.title;
    const rightTitle = right.payload.recipe.title;
    if (sort === 'added' && left.created_at !== right.created_at) return compareText(right.created_at, left.created_at);
    if (sort === 'modified' && left.updated_at !== right.updated_at) return compareText(right.updated_at, left.updated_at);
    if (sort === 'time') {
      const leftTime = totalTimeSeconds(left);
      const rightTime = totalTimeSeconds(right);
      if (leftTime !== rightTime) return leftTime === null ? 1 : rightTime === null ? -1 : leftTime - rightTime;
    }
    if (sort === 'relevance' && queryTerms.length) {
      const score = (title: string) => title === normalizedQuery ? 3 : title.includes(normalizedQuery) ? 2 : queryTerms.reduce((sum, term) => sum + Number(title.includes(term)), 0);
      const relevance = score(normalize(rightTitle)) - score(normalize(leftTitle));
      if (relevance) return relevance;
    }
    return compareText(leftTitle, rightTitle) || compareText(left.id, right.id);
  });
  const offset = Math.max(0, criteria.offset || 0);
  const limit = Math.min(100, Math.max(1, criteria.limit || 100));
  const categoryIdentities = Object.fromEntries(snapshot.records.map((record) => [record.id, normalize(record.payload.recipe.category || '')]));
  return {
    items: items.slice(offset, offset + limit),
    categoryIdentities,
    total: items.length,
    allTotal: snapshot.records.length,
    categories: snapshot.categories,
    tags: snapshot.tags,
  };
}
