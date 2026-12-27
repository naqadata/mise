import { AppState } from 'react-native';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { checkCookbookHealth } from './cookbookApi';
import { clearOfflineCookbook, offlinePhotoUri, readOfflineCookbook, type OfflineCookbookSnapshot } from './offlineCookbook';
import { refreshOfflineCookbook } from './offlineCookbookRepository';

type Snapshot = OfflineCookbookSnapshot & { generation: string };
type CookbookCacheContextValue = {
  snapshot: Snapshot | null;
  loaded: boolean;
  refreshing: boolean;
  cacheError: string;
  refreshError: string;
  connection: 'checking' | 'online' | 'offline';
  refresh: () => Promise<boolean>;
  clear: () => Promise<boolean>;
  photoUri: (reference: string) => string | null;
};

const CookbookCacheContext = createContext<CookbookCacheContextValue | null>(null);

export function CookbookCacheProvider({ children, autoRefresh = true }: PropsWithChildren & { autoRefresh?: boolean }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [cacheError, setCacheError] = useState('');
  const [refreshError, setRefreshError] = useState('');
  const [connection, setConnection] = useState<'checking' | 'online' | 'offline'>('checking');
  const refreshInFlight = useRef<Promise<boolean> | null>(null);

  useEffect(() => {
    let active = true;
    void readOfflineCookbook().then((stored) => {
      if (active) setSnapshot(stored);
    }).catch((error: unknown) => {
      if (active) setCacheError(error instanceof Error ? error.message : 'The offline cookbook could not be read.');
    }).finally(() => {
      if (active) setLoaded(true);
    });
    return () => { active = false; };
  }, []);

  const refresh = useCallback(() => {
    if (refreshInFlight.current) return refreshInFlight.current;
    setRefreshing(true);
    setConnection('checking');
    setRefreshError('');
    let healthPassed = false;
    const operation = checkCookbookHealth().then(() => {
      healthPassed = true;
      setConnection('online');
      return refreshOfflineCookbook();
    }).then((fresh) => {
      setSnapshot(fresh);
      setCacheError('');
      return true;
    }).catch((error: unknown) => {
      setConnection(healthPassed ? 'online' : 'offline');
      setRefreshError(error instanceof Error ? error.message : 'The cookbook could not be refreshed. The previous offline cache was kept.');
      return false;
    }).finally(() => {
      refreshInFlight.current = null;
      setRefreshing(false);
    });
    refreshInFlight.current = operation;
    return operation;
  }, []);

  useEffect(() => {
    if (!loaded || !autoRefresh) return;
    void refresh();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => subscription.remove();
  }, [autoRefresh, loaded, refresh]);

  const clear = useCallback(async () => {
    try {
      await clearOfflineCookbook();
      setSnapshot(null);
      setCacheError('');
      setRefreshError('');
      return true;
    } catch {
      setCacheError('The offline cookbook could not be cleared. Try again.');
      return false;
    }
  }, []);

  const value = useMemo<CookbookCacheContextValue>(() => ({
    snapshot,
    loaded,
    refreshing,
    cacheError,
    refreshError,
    connection,
    refresh,
    clear,
    photoUri: (reference) => offlinePhotoUri(snapshot, reference),
  }), [snapshot, loaded, refreshing, cacheError, refreshError, connection, refresh, clear]);
  return <CookbookCacheContext.Provider value={value}>{children}</CookbookCacheContext.Provider>;
}

export function useCookbookCache() {
  const value = useContext(CookbookCacheContext);
  if (!value) throw new Error('useCookbookCache must be used inside CookbookCacheProvider.');
  return value;
}
