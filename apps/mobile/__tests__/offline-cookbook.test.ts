import AsyncStorage from '@react-native-async-storage/async-storage';
import { getRecipe, searchRecipes } from '../src/cookbook/cookbookApi';
import { clearOfflineCookbook, offlinePhotoUri, publishOfflineCookbook, readOfflineCookbook, searchOfflineCookbook, suppressDeletedOfflineRecipe } from '../src/cookbook/offlineCookbook';
import { getRecipeWithOfflineFallback, refreshOfflineCookbook, searchRecipesWithOfflineFallback } from '../src/cookbook/offlineCookbookRepository';
import { syntheticRecipe, syntheticSearchResult } from '../testUtils/cookbookFixtures';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-file-system', () => {
  const directories = new Set<string>();
  const files = new Map<string, string | Uint8Array>();
  const uri = (parts: string[]) => parts.join('/').replace(/([^:])\/+/g, '$1/');
  class Directory {
    uri: string;
    name: string;
    constructor(...parts: string[]) { this.uri = uri(parts); this.name = parts[parts.length - 1]; }
    get exists() { return directories.has(this.uri); }
    create() {
      const parts = this.uri.split('/');
      for (let index = 3; index <= parts.length; index += 1) directories.add(parts.slice(0, index).join('/'));
    }
    list() {
      const prefix = `${this.uri}/`;
      const children = new Set<string>();
      for (const entry of directories) if (entry.startsWith(prefix)) children.add(entry.slice(prefix.length).split('/')[0]);
      for (const entry of files.keys()) if (entry.startsWith(prefix)) children.add(entry.slice(prefix.length).split('/')[0]);
      return [...children].map((name) => directories.has(`${prefix}${name}`) ? new Directory(`${prefix}${name}`) : new File(`${prefix}${name}`));
    }
    delete() {
      for (const entry of directories) if (entry === this.uri || entry.startsWith(`${this.uri}/`)) directories.delete(entry);
      for (const entry of files.keys()) if (entry.startsWith(`${this.uri}/`)) files.delete(entry);
    }
  }
  class File {
    uri: string;
    name: string;
    constructor(...parts: Array<string | Directory | File>) {
      const strings = parts.map((part) => typeof part === 'string' ? part : part.uri);
      this.uri = uri(strings);
      this.name = strings[strings.length - 1];
    }
    get exists() { return files.has(this.uri); }
    get size() { const content = files.get(this.uri); return content instanceof Uint8Array ? content.byteLength : (content || '').length; }
    create() { files.set(this.uri, ''); }
    async write(content: string | Uint8Array) { files.set(this.uri, content); }
    textSync() { const content = files.get(this.uri); return typeof content === 'string' ? content : new TextDecoder().decode(content); }
    async copy(destination: File) { files.set(destination.uri, files.get(this.uri)!); }
  }
  return { Directory, File, Paths: { document: 'file:///documents' }, __reset: () => { directories.clear(); files.clear(); } };
});
jest.mock('../src/cookbook/cookbookApi', () => require('../testUtils/cookbookApiMock'));

const fsMock = jest.requireMock('expo-file-system') as { __reset: () => void };
const originalFetch = globalThis.fetch;

beforeEach(async () => {
  await AsyncStorage.clear();
  fsMock.__reset();
  jest.mocked(searchRecipes).mockReset().mockResolvedValue(syntheticSearchResult);
  jest.mocked(getRecipe).mockReset().mockResolvedValue(syntheticRecipe);
});

afterEach(() => { globalThis.fetch = originalFetch; });

it('stores a complete snapshot before atomically switching the active generation pointer', async () => {
  const cached = await publishOfflineCookbook({
    records: [syntheticRecipe],
    categories: syntheticSearchResult.categories,
    tags: syntheticSearchResult.tags,
    categoryIdentities: syntheticSearchResult.categoryIdentities,
  });

  expect(await AsyncStorage.getItem('mise.offlineCookbook.generation.v1')).toBe(cached.generation);
  expect(await readOfflineCookbook()).toMatchObject({ records: [syntheticRecipe], version: 1 });
  expect(searchOfflineCookbook(cached, { query: 'beans', category: 'dinner', tag: 'quick', favorites_only: true, favorite_ids: [syntheticRecipe.id] })).toMatchObject({ total: 1, items: [syntheticRecipe] });
  expect(searchOfflineCookbook(cached, { favorites_only: true, favorite_ids: [] })).toMatchObject({ total: 0, items: [] });
});

it('fetches every API page and replaces the complete snapshot only after validation', async () => {
  const many = Array.from({ length: 101 }, (_, index) => ({
    ...syntheticRecipe,
    id: `${String(index + 1).padStart(8, '0')}-1111-4111-8111-111111111111`,
    payload: { ...syntheticRecipe.payload, recipe: { ...syntheticRecipe.payload.recipe, title: `Recipe ${String(index + 1).padStart(3, '0')}` } },
  }));
  jest.mocked(searchRecipes)
    .mockResolvedValueOnce({ ...syntheticSearchResult, items: many.slice(0, 100), total: 101, allTotal: 101 })
    .mockResolvedValueOnce({ ...syntheticSearchResult, items: many.slice(100), total: 101, allTotal: 101 });

  const result = await refreshOfflineCookbook();

  expect(jest.mocked(searchRecipes)).toHaveBeenNthCalledWith(1, { sort: 'added', limit: 100, offset: 0 }, undefined);
  expect(jest.mocked(searchRecipes)).toHaveBeenNthCalledWith(2, { sort: 'added', limit: 100, offset: 100 }, undefined);
  expect(result.records).toHaveLength(101);
  expect((await readOfflineCookbook())?.records).toHaveLength(101);
});

it('keeps the previous snapshot when a full refresh fails and uses it for offline reads', async () => {
  await publishOfflineCookbook({ records: [syntheticRecipe], categories: syntheticSearchResult.categories, tags: syntheticSearchResult.tags, categoryIdentities: syntheticSearchResult.categoryIdentities });
  const before = await readOfflineCookbook();
  const unavailable = Object.assign(new Error('Could not reach the cookbook service.'), { code: 'network' });
  jest.mocked(searchRecipes).mockRejectedValueOnce(unavailable);

  await expect(refreshOfflineCookbook()).rejects.toThrow('Could not reach the cookbook service.');
  jest.mocked(searchRecipes).mockRejectedValue(unavailable);
  await expect(searchRecipesWithOfflineFallback({ query: 'beans' })).resolves.toMatchObject({ items: [syntheticRecipe], total: 1 });
  jest.mocked(getRecipe).mockRejectedValueOnce(unavailable);
  await expect(getRecipeWithOfflineFallback(syntheticRecipe.id)).resolves.toEqual(syntheticRecipe);
  expect(await readOfflineCookbook()).toEqual(before);
});

it('keeps the old snapshot when a later page is incomplete', async () => {
  await publishOfflineCookbook({ records: [syntheticRecipe], categories: syntheticSearchResult.categories, tags: syntheticSearchResult.tags, categoryIdentities: syntheticSearchResult.categoryIdentities });
  const previous = await readOfflineCookbook();
  jest.mocked(searchRecipes)
    .mockResolvedValueOnce({ ...syntheticSearchResult, total: 2, allTotal: 2 })
    .mockResolvedValueOnce({ ...syntheticSearchResult, items: [], total: 2, allTotal: 2 });

  await expect(refreshOfflineCookbook()).rejects.toThrow('changed while refreshing');
  expect(await readOfflineCookbook()).toEqual(previous);
});

it('does not fall back to a stale recipe when the server confirms it is missing', async () => {
  await publishOfflineCookbook({ records: [syntheticRecipe], categories: syntheticSearchResult.categories, tags: syntheticSearchResult.tags, categoryIdentities: syntheticSearchResult.categoryIdentities });
  jest.mocked(getRecipe).mockRejectedValueOnce(Object.assign(new Error('This recipe was not found.'), { status: 404, code: 'http' }));

  await expect(getRecipeWithOfflineFallback(syntheticRecipe.id)).rejects.toThrow('This recipe was not found.');
});

it('keeps a deleted recipe out of stale offline snapshots and later refreshes', async () => {
  await publishOfflineCookbook({ records: [syntheticRecipe], categories: syntheticSearchResult.categories, tags: syntheticSearchResult.tags, categoryIdentities: syntheticSearchResult.categoryIdentities });
  await suppressDeletedOfflineRecipe(syntheticRecipe.id);
  expect((await readOfflineCookbook())?.records).toEqual([]);

  jest.mocked(searchRecipes).mockResolvedValueOnce({ ...syntheticSearchResult, items: [syntheticRecipe], total: 1, allTotal: 1 });
  const refreshed = await refreshOfflineCookbook();
  expect(refreshed.records).toEqual([]);
  expect((await readOfflineCookbook())?.records).toEqual([]);
});

it('caches supported HTTPS photos and reuses media for unchanged recipe revisions', async () => {
  const withPhoto = { ...syntheticRecipe, payload: { ...syntheticRecipe.payload, recipe: { ...syntheticRecipe.payload.recipe, photos: [{ kind: 'external_url' as const, reference: 'https://images.example.test/skillet.jpg' }] } } };
  const fetchMock = jest.fn(async () => ({ ok: true, headers: new Headers({ 'content-type': 'image/jpeg', 'content-length': '3' }), arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }));
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const input = { records: [withPhoto], categories: syntheticSearchResult.categories, tags: syntheticSearchResult.tags, categoryIdentities: syntheticSearchResult.categoryIdentities };

  const first = await publishOfflineCookbook(input);
  expect(offlinePhotoUri(first, 'https://images.example.test/skillet.jpg')).toContain('/photo-0.jpg');
  const second = await publishOfflineCookbook(input);

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(second.mediaBytes).toBe(3);
});

it('publishes refreshed recipe data when an optional photo cannot be downloaded', async () => {
  await publishOfflineCookbook({ records: [syntheticRecipe], categories: syntheticSearchResult.categories, tags: syntheticSearchResult.tags, categoryIdentities: syntheticSearchResult.categoryIdentities });
  globalThis.fetch = jest.fn(async () => { throw new Error('network unavailable'); }) as unknown as typeof fetch;
  const updatedWithPhoto = {
    ...syntheticRecipe,
    revision: syntheticRecipe.revision + 1,
    payload: { ...syntheticRecipe.payload, recipe: { ...syntheticRecipe.payload.recipe, title: 'Updated skillet recipe', photos: [{ kind: 'external_url' as const, reference: 'https://images.example.test/skillet.jpg' }] } },
  };
  jest.mocked(searchRecipes).mockResolvedValueOnce({ ...syntheticSearchResult, items: [updatedWithPhoto], total: 1, allTotal: 1 });

  const refreshed = await refreshOfflineCookbook();

  expect(refreshed.records).toEqual([updatedWithPhoto]);
  expect(refreshed.mediaBytes).toBe(0);
  expect(refreshed.photoFiles).toEqual({});
  expect(offlinePhotoUri(refreshed, 'https://images.example.test/skillet.jpg')).toBeNull();
  expect(await readOfflineCookbook()).toMatchObject({ records: [updatedWithPhoto], generation: refreshed.generation });

  const invalidRecipe = { ...updatedWithPhoto, payload: { ...updatedWithPhoto.payload, recipe: { ...updatedWithPhoto.payload.recipe, instructionGroups: [{ name: 'Invalid', steps: 'not-an-array' }] } } };
  await expect(publishOfflineCookbook({ records: [invalidRecipe as unknown as typeof updatedWithPhoto], categories: syntheticSearchResult.categories, tags: syntheticSearchResult.tags, categoryIdentities: syntheticSearchResult.categoryIdentities })).rejects.toThrow('incomplete');
  expect((await readOfflineCookbook())?.generation).toBe(refreshed.generation);
});

it('clears only the offline cookbook copy and leaves favorites, sessions, and timers untouched', async () => {
  await AsyncStorage.setItem('mise.favoriteIds', JSON.stringify([syntheticRecipe.id]));
  await AsyncStorage.setItem('mise.cookSession.v1.example', '{"progress":1}');
  await AsyncStorage.setItem('mise.kitchenTimers.v2', '{"timers":[]}');
  await publishOfflineCookbook({ records: [syntheticRecipe], categories: syntheticSearchResult.categories, tags: syntheticSearchResult.tags, categoryIdentities: syntheticSearchResult.categoryIdentities });

  await clearOfflineCookbook();

  expect(await readOfflineCookbook()).toBeNull();
  expect(await AsyncStorage.getItem('mise.favoriteIds')).toBe(JSON.stringify([syntheticRecipe.id]));
  expect(await AsyncStorage.getItem('mise.cookSession.v1.example')).toBe('{"progress":1}');
  expect(await AsyncStorage.getItem('mise.kitchenTimers.v2')).toBe('{"timers":[]}');
});
