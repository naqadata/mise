import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { createFavoritesWriteQueue, removeDeletedFavorites } from './favoritesPersistence';
import { readDeletedOfflineRecipeIds } from './offlineCookbook';

const STORAGE_KEY = 'mise.favoriteIds';
type FavoritesValue = {
  ready: boolean;
  canWrite: boolean;
  favoriteIds: string[];
  loadError: boolean;
  saveError: boolean;
  isFavorite: (id: string) => boolean;
  toggleFavorite: (id: string) => void;
  retryLoad: () => void;
  retrySave: () => void;
};
const FavoritesContext = createContext<FavoritesValue | null>(null);

function parseFavoriteIds(raw: string | null): string[] {
  try {
    const value: unknown = JSON.parse(raw || '[]');
    return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string'))] : [];
  } catch {
    return [];
  }
}

export function FavoritesProvider({ children }: PropsWithChildren) {
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const favoriteIdsRef = useRef(favoriteIds);
  const [ready, setReady] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [loadGeneration, setLoadGeneration] = useState(0);
  const writeQueue = useRef<ReturnType<typeof createFavoritesWriteQueue> | null>(null);
  if (writeQueue.current === null) {
    writeQueue.current = createFavoritesWriteQueue(AsyncStorage, setSaveError);
  }

  useEffect(() => {
    let active = true;
    Promise.all([AsyncStorage.getItem(STORAGE_KEY), readDeletedOfflineRecipeIds()]).then(([raw, deletedIds]) => {
      if (!active) return;
      const storedIds = parseFavoriteIds(raw);
      const ids = removeDeletedFavorites(storedIds, deletedIds);
      favoriteIdsRef.current = ids;
      setFavoriteIds(ids);
      setHydrated(true);
      setLoadError(false);
      if (ids.length !== storedIds.length) writeQueue.current?.save(ids);
    }).catch(() => {
      if (active) setLoadError(true);
    }).finally(() => {
      if (active) setReady(true);
    });
    return () => { active = false; };
  }, [loadGeneration]);

  const value = useMemo<FavoritesValue>(() => ({
    ready,
    canWrite: hydrated && !loadError,
    favoriteIds,
    loadError,
    saveError,
    isFavorite: (id) => favoriteIds.includes(id),
    toggleFavorite: (id) => {
      if (!hydrated || loadError) return;
      const next = new Set(favoriteIdsRef.current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      const ids = [...next];
      favoriteIdsRef.current = ids;
      setFavoriteIds(ids);
      writeQueue.current?.save(ids);
    },
    retryLoad: () => setLoadGeneration((generation) => generation + 1),
    retrySave: () => writeQueue.current?.retry(),
  }), [favoriteIds, hydrated, loadError, ready, saveError]);

  return <FavoritesContext.Provider value={value}>{children}</FavoritesContext.Provider>;
}

export function useFavorites() {
  const value = useContext(FavoritesContext);
  if (!value) throw new Error('useFavorites must be used inside FavoritesProvider.');
  return value;
}
