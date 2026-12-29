export type FavoriteStorage = { setItem: (key: string, value: string) => Promise<unknown> };
const FAVORITES_KEY = 'mise.favoriteIds';

export function removeDeletedFavorites(ids: string[], deletedIds: ReadonlySet<string>): string[] {
  return ids.filter((id) => !deletedIds.has(id));
}

export function createFavoritesWriteQueue(
  storage: FavoriteStorage,
  onFailureChange: (failed: boolean) => void,
) {
  let desired: string[] = [];
  let version = 0;
  let inFlight = false;
  let failed = false;
  let retryRequested = false;

  function setFailed(value: boolean) {
    if (failed === value) return;
    failed = value;
    onFailureChange(value);
  }

  function flush() {
    if (inFlight) return;
    inFlight = true;
    void (async () => {
      try {
        while (true) {
          const currentVersion = version;
          try {
            await storage.setItem(FAVORITES_KEY, JSON.stringify(desired));
          } catch {
            if (version === currentVersion) {
              setFailed(true);
              return;
            }
            continue;
          }
          if (version === currentVersion) {
            setFailed(false);
            return;
          }
        }
      } finally {
        inFlight = false;
        if (retryRequested) {
          retryRequested = false;
          flush();
        }
      }
    })();
  }

  return {
    save(ids: string[]) {
      desired = ids;
      version += 1;
      flush();
    },
    retry() {
      if (!failed) return;
      if (inFlight) retryRequested = true;
      else flush();
    },
  };
}
