import { Stack } from 'expo-router';
import { FavoritesProvider } from '../src/cookbook/FavoritesProvider';
import { SettingsProvider } from '../src/settings/SettingsProvider';
import LibraryScreen from '../src/app/(tabs)/index';
import SessionsScreen from '../src/app/(tabs)/sessions';
import RecipeDestination from '../src/app/recipe/[id]';
import SessionDestination from '../src/app/session/[id]';

export function TestLayout() {
  return <SettingsProvider><FavoritesProvider><Stack screenOptions={{ headerShown: false }} /></FavoritesProvider></SettingsProvider>;
}

export const miseRoutes = {
  _layout: TestLayout,
  '(tabs)/index': LibraryScreen,
  '(tabs)/sessions': SessionsScreen,
  'recipe/[id]': RecipeDestination,
  'session/[id]': SessionDestination,
};
