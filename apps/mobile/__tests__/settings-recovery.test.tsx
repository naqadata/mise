import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, renderRouter } from 'expo-router/testing-library';
import { Stack } from 'expo-router';
import SettingsScreen from '../src/app/(tabs)/settings';
import { SettingsProvider } from '../src/settings/SettingsProvider';
import { CookbookCacheProvider } from '../src/cookbook/CookbookCacheProvider';
import { settingsKeys } from '../src/settings/settingsModel';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

afterEach(async () => {
  await cleanup();
  jest.restoreAllMocks();
});

function SettingsTestLayout() {
  return <SettingsProvider><CookbookCacheProvider autoRefresh={false}><Stack screenOptions={{ headerShown: false }} /></CookbookCacheProvider></SettingsProvider>;
}

it('preserves a failed local choice and stays on Settings while load recovery runs', async () => {
  await AsyncStorage.setItem(settingsKeys.theme, 'light');
  const storageMock = AsyncStorage as typeof AsyncStorage & { __INTERNAL_MOCK_STORAGE__: Record<string, string> };
  let failThemeRead = true;
  jest.spyOn(AsyncStorage, 'getItem').mockImplementation(async (key) => {
    if (key === settingsKeys.theme && failThemeRead) {
      failThemeRead = false;
      throw new Error('storage unavailable');
    }
    return storageMock.__INTERNAL_MOCK_STORAGE__[key] ?? null;
  });
  jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('storage unavailable'));

  const view = await renderRouter({ _layout: SettingsTestLayout, settings: SettingsScreen }, { initialUrl: '/settings' });
  await view.findByRole('button', { name: 'Retry loading' });
  fireEvent.press(view.getByRole('radio', { name: 'Dark' }));
  await view.findByRole('button', { name: 'Retry saving' });

  fireEvent.press(view.getByRole('button', { name: 'Retry loading' }));
  await view.findByRole('button', { name: 'Retry saving' });
  expect(view.getPathname()).toBe('/settings');
  expect(view.getByRole('radio', { name: 'Dark' }).props.accessibilityState.checked).toBe(true);
  expect(view.queryByText('Loading Mise')).toBeNull();

  fireEvent.press(view.getByRole('button', { name: 'Retry saving' }));
  await view.findByRole('radio', { name: 'Dark', checked: true });
  expect(await AsyncStorage.getItem(settingsKeys.theme)).toBe('dark');
  expect(view.getPathname()).toBe('/settings');
});
