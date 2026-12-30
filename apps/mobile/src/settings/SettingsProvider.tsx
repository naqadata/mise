import AsyncStorage from '@react-native-async-storage/async-storage';
import type { DisplayMode, UnitPreferences } from '@mise/core/quantity';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { useColorScheme } from 'react-native';
import { palettes, type ThemeMode, type ThemeTokens } from '../theme/tokens';
import { defaultUnitPreferences, parseDisplayMode, parseThemeMode, parseUnitPreferences, settingsKeys } from './settingsModel';
import { createSettingsWriteQueue, type SettingKey } from './settingsPersistence';

type SettingsContextValue = {
  ready: boolean;
  themeMode: ThemeMode;
  effectiveTheme: 'light' | 'dark';
  colors: ThemeTokens;
  displayMode: DisplayMode;
  unitPreferences: UnitPreferences;
  loadError: boolean;
  saveError: boolean;
  retryLoad: () => void;
  retrySave: () => void;
  setThemeMode: (value: ThemeMode) => void;
  setDisplayMode: (value: DisplayMode) => void;
  setUnitPreference: (dimension: keyof UnitPreferences, value: UnitPreferences[keyof UnitPreferences]) => void;
};

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: PropsWithChildren) {
  const storage = AsyncStorage;
  const systemScheme = useColorScheme();
  const [themeMode, setThemeModeValue] = useState<ThemeMode>('system');
  const [displayMode, setDisplayModeValue] = useState<DisplayMode>('preferred');
  const [unitPreferences, setUnitPreferences] = useState<UnitPreferences>(defaultUnitPreferences);
  const unitPreferencesRef = useRef(defaultUnitPreferences);
  const [ready, setReady] = useState(false);
  const initialRestoreComplete = useRef(false);
  const [loadGeneration, setLoadGeneration] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [failedKeys, setFailedKeys] = useState<Set<SettingKey>>(() => new Set());
  const dirtyKeys = useRef(new Set<SettingKey>());
  const writeQueue = useRef<ReturnType<typeof createSettingsWriteQueue> | null>(null);
  if (writeQueue.current === null) {
    writeQueue.current = createSettingsWriteQueue(storage, (key, failed) => {
      setFailedKeys((current) => {
        if (current.has(key) === failed) return current;
        const next = new Set(current);
        if (failed) next.add(key);
        else next.delete(key);
        return next;
      });
    });
  }

  useEffect(() => {
    let active = true;
    if (!initialRestoreComplete.current) setReady(false);
    Promise.all([
      storage.getItem(settingsKeys.theme),
      storage.getItem(settingsKeys.measurementDisplay),
      storage.getItem(settingsKeys.preferredUnits),
    ]).then(([theme, display, units]) => {
      if (!active) return;
      if (!dirtyKeys.current.has(settingsKeys.theme)) setThemeModeValue(parseThemeMode(theme));
      if (!dirtyKeys.current.has(settingsKeys.measurementDisplay)) setDisplayModeValue(parseDisplayMode(display));
      if (!dirtyKeys.current.has(settingsKeys.preferredUnits)) {
        const parsedUnits = parseUnitPreferences(units);
        unitPreferencesRef.current = parsedUnits;
        setUnitPreferences(parsedUnits);
      }
      setLoadError(false);
    }).catch(() => {
      if (active) setLoadError(true);
    }).finally(() => {
      if (active) {
        initialRestoreComplete.current = true;
        setReady(true);
      }
    });
    return () => { active = false; };
  }, [loadGeneration, storage]);

  const effectiveTheme = themeMode === 'system' ? systemScheme ?? 'light' : themeMode;
  const colors = palettes[effectiveTheme];
  const value = useMemo<SettingsContextValue>(() => ({
    ready,
    themeMode,
    effectiveTheme,
    colors,
    displayMode,
    unitPreferences,
    loadError,
    saveError: failedKeys.size > 0,
    retryLoad: () => setLoadGeneration((generation) => generation + 1),
    retrySave: () => writeQueue.current?.retry(),
    setThemeMode: (next) => {
      dirtyKeys.current.add(settingsKeys.theme);
      setThemeModeValue(next);
      writeQueue.current?.save(settingsKeys.theme, next === 'system' ? null : next);
    },
    setDisplayMode: (next) => {
      dirtyKeys.current.add(settingsKeys.measurementDisplay);
      setDisplayModeValue(next);
      writeQueue.current?.save(settingsKeys.measurementDisplay, next);
    },
    setUnitPreference: (dimension, next) => {
      const updated = { ...unitPreferencesRef.current, [dimension]: next } as UnitPreferences;
      dirtyKeys.current.add(settingsKeys.preferredUnits);
      unitPreferencesRef.current = updated;
      setUnitPreferences(updated);
      writeQueue.current?.save(settingsKeys.preferredUnits, JSON.stringify(updated));
    },
  }), [ready, themeMode, effectiveTheme, colors, displayMode, unitPreferences, loadError, failedKeys]);

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings() {
  const value = useContext(SettingsContext);
  if (!value) throw new Error('useSettings must be used inside SettingsProvider.');
  return value;
}
