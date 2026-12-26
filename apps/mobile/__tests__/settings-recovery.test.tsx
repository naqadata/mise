import AsyncStorage from '@react-native-async-storage/async-storage';
import { cleanup, fireEvent, renderRouter } from 'expo-router/testing-library';
import { Stack } from 'expo-router';
import SettingsScreen from '../src/app/(tabs)/settings';
import { SettingsProvider } from '../src/settings/SettingsProvider';
import { settingsKeys } from '../src/settings/settingsModel';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

afterEach(async () => {
  await cleanup();
  jest.restoreAllMocks();
});

function SettingsTestLayout() {
  return <SettingsProvider><Stack screenOptions={{ headerShown: false }} /></SettingsProvider>;
}

it('preserves a failed local choice and stays on Settings while load recovery runs', async () => {
  await AsyncStorage.setItem(settingsKeys.theme, 'light');
  jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('storage unavailable'));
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
