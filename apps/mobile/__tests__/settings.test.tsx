import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SettingsProvider } from '../src/settings/SettingsProvider';
import { CookbookCacheProvider } from '../src/cookbook/CookbookCacheProvider';
import { parseDisplayMode, parseThemeMode, parseUnitPreferences, settingsKeys } from '../src/settings/settingsModel';
import { createSettingsWriteQueue, type SettingKey } from '../src/settings/settingsPersistence';
import SettingsScreen from '../src/app/(tabs)/settings';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

describe('native settings', () => {
  afterEach(async () => {
    await cleanup();
    jest.restoreAllMocks();
  });

  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('uses the shared web defaults and handles invalid stored values', () => {
    expect(parseThemeMode(null)).toBe('system');
    expect(parseThemeMode('sepia')).toBe('system');
    expect(parseDisplayMode(null)).toBe('preferred');
    expect(parseDisplayMode('unknown')).toBe('preferred');
    expect(parseUnitPreferences(null)).toEqual({ mass: 'metric', volume: 'us' });
    expect(parseUnitPreferences('{bad json')).toEqual({ mass: 'metric', volume: 'us' });
    expect(parseUnitPreferences('{"mass":"us","volume":"metric"}')).toEqual({ mass: 'us', volume: 'metric' });
  });

  it('applies and persists theme and measurement choices', async () => {
    const view = await render(<SettingsProvider><CookbookCacheProvider autoRefresh={false}><SettingsScreen /></CookbookCacheProvider></SettingsProvider>);
    fireEvent.press(await view.findByRole('radio', { name: 'Dark' }));
    fireEvent.press(view.getByRole('radio', { name: 'Metric' }));
    await waitFor(async () => {
      expect(await AsyncStorage.getItem(settingsKeys.theme)).toBe('dark');
      expect(await AsyncStorage.getItem(settingsKeys.measurementDisplay)).toBe('metric');
    });
    expect(view.getByRole('radio', { name: 'Dark' }).props.accessibilityState.checked).toBe(true);
    expect(view.getByRole('radio', { name: 'Metric' }).props.accessibilityState.checked).toBe(true);
    expect(view.queryByRole('radiogroup', { name: 'Preferred mass units' })).toBeNull();
  });

  it('keeps a failed preference outstanding after another succeeds and retries its latest value', async () => {
    const values = new Map<string, string>();
    const errors = new Set<SettingKey>();
    let failNextThemeWrite = true;
    const storage = {
      setItem: async (key: string, value: string) => {
        if (key === settingsKeys.theme && failNextThemeWrite) {
          failNextThemeWrite = false;
          throw new Error('storage unavailable');
        }
        values.set(key, value);
      },
      removeItem: async (key: string) => { values.delete(key); },
    };
    const queue = createSettingsWriteQueue(storage, (key, failed) => {
      if (failed) errors.add(key);
      else errors.delete(key);
    });

    queue.save(settingsKeys.theme, 'dark');
    queue.save(settingsKeys.measurementDisplay, 'metric');
    await waitFor(() => expect(values.get(settingsKeys.measurementDisplay)).toBe('metric'));
    await waitFor(() => expect(errors.has(settingsKeys.theme)).toBe(true));
    expect(values.has(settingsKeys.theme)).toBe(false);

    queue.save(settingsKeys.measurementDisplay, 'us');
    await waitFor(() => expect(values.get(settingsKeys.measurementDisplay)).toBe('us'));
    expect(errors.has(settingsKeys.theme)).toBe(true);

    queue.retry();
    await waitFor(() => expect(values.get(settingsKeys.theme)).toBe('dark'));
    expect(errors.has(settingsKeys.theme)).toBe(false);
  });
});
