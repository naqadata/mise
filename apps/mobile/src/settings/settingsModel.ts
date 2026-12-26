import type { DisplayMode, UnitPreferences } from '@mise/core/quantity';
import type { ThemeMode } from '../theme/tokens';

export const settingsKeys = {
  theme: 'mise.theme',
  measurementDisplay: 'mise.measurementDisplay',
  preferredUnits: 'mise.preferredUnits',
} as const;

export const defaultUnitPreferences: UnitPreferences = { mass: 'metric', volume: 'us' };

export function parseThemeMode(value: string | null): ThemeMode {
  return value === 'light' || value === 'dark' ? value : 'system';
}

export function parseDisplayMode(value: string | null): DisplayMode {
  return value === 'original' || value === 'metric' || value === 'us' || value === 'preferred'
    ? value
    : 'preferred';
}

export function parseUnitPreferences(value: string | null): UnitPreferences {
  if (!value) return defaultUnitPreferences;
  try {
    const parsed = JSON.parse(value) as Partial<UnitPreferences>;
    return {
      mass: parsed.mass === 'us' ? 'us' : 'metric',
      volume: parsed.volume === 'metric' ? 'metric' : 'us',
    };
  } catch {
    return defaultUnitPreferences;
  }
}
