import type { settingsKeys } from './settingsModel';

export type SettingsStorage = {
  setItem: (key: string, value: string) => Promise<unknown>;
  removeItem: (key: string) => Promise<unknown>;
};
export type SettingKey = typeof settingsKeys[keyof typeof settingsKeys];

export function createSettingsWriteQueue(
  storage: SettingsStorage,
  onFailureChange: (key: SettingKey, failed: boolean) => void,
) {
  const pending = new Map<SettingKey, { version: number; value: string | null }>();
  const versions = new Map<SettingKey, number>();
  const inFlight = new Set<SettingKey>();
  const failed = new Set<SettingKey>();

  function setFailed(key: SettingKey, isFailed: boolean) {
    if (failed.has(key) === isFailed) return;
    if (isFailed) failed.add(key);
    else failed.delete(key);
    onFailureChange(key, isFailed);
  }

  function flush(key: SettingKey): void {
    if (inFlight.has(key)) return;
    inFlight.add(key);
    void (async () => {
      let failedCurrentWrite = false;
      try {
        while (true) {
          const current = pending.get(key);
          if (!current) return;
          try {
            if (current.value === null) await storage.removeItem(key);
            else await storage.setItem(key, current.value);
          } catch {
            if (pending.get(key)?.version === current.version) {
              setFailed(key, true);
              failedCurrentWrite = true;
              return;
            }
            continue;
          }
          if (pending.get(key)?.version === current.version) {
            pending.delete(key);
            setFailed(key, false);
          }
        }
      } finally {
        inFlight.delete(key);
        if (pending.has(key) && !failedCurrentWrite) flush(key);
      }
    })();
  }

  return {
    save(key: SettingKey, value: string | null) {
      const version = (versions.get(key) ?? 0) + 1;
      versions.set(key, version);
      pending.set(key, { version, value });
      flush(key);
    },
    retry() {
      failed.forEach(flush);
    },
  };
}
