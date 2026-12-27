import { Stack } from 'expo-router';
import { NavigationBar } from 'expo-navigation-bar';
import { StatusBar } from 'expo-status-bar';
import { Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppState } from '../components/AppState';
import { CookbookCacheProvider } from '../cookbook/CookbookCacheProvider';
import { FavoritesProvider } from '../cookbook/FavoritesProvider';
import { SettingsProvider, useSettings } from '../settings/SettingsProvider';
import { androidNavigationBarStyle } from '../theme/navigationAppearance';
import { KitchenTimersProvider } from '../timers/KitchenTimersProvider';

function ApplicationNavigation() {
  const { ready, effectiveTheme, colors } = useSettings();
  const navigationBarStyle = androidNavigationBarStyle(effectiveTheme);
  if (!ready) {
    return (
      <>
        <StatusBar style={effectiveTheme === 'dark' ? 'light' : 'dark'} />
        {Platform.OS === 'android' && <NavigationBar style={navigationBarStyle} />}
        <AppState kind="loading" title="Loading Mise" description="Restoring your device settings." />
      </>
    );
  }
  return (
    <>
      <StatusBar style={effectiveTheme === 'dark' ? 'light' : 'dark'} />
      {Platform.OS === 'android' && <NavigationBar style={navigationBarStyle} />}
      <Stack screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.page },
        animation: 'fade_from_bottom',
      }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="recipe/[id]" />
        <Stack.Screen name="session/[id]" />
      </Stack>
    </>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <SettingsProvider>
        <FavoritesProvider>
          <CookbookCacheProvider>
            <KitchenTimersProvider>
              <ApplicationNavigation />
            </KitchenTimersProvider>
          </CookbookCacheProvider>
        </FavoritesProvider>
      </SettingsProvider>
    </SafeAreaProvider>
  );
}
