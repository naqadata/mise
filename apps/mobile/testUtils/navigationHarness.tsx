import { Stack } from 'expo-router';
import { CookbookCacheProvider } from '../src/cookbook/CookbookCacheProvider';
import { FavoritesProvider } from '../src/cookbook/FavoritesProvider';
import { SettingsProvider } from '../src/settings/SettingsProvider';
import { KitchenTimersProvider } from '../src/timers/KitchenTimersProvider';
import LibraryScreen from '../src/app/(tabs)/index';
import SessionsScreen from '../src/app/(tabs)/sessions';
import RecipeDestination from '../src/app/recipe/[id]';
import SessionDestination from '../src/app/session/[id]';
import TimersScreen from '../src/app/(tabs)/timers';

export function TestLayout() {
  return <SettingsProvider><FavoritesProvider><CookbookCacheProvider autoRefresh={false}><KitchenTimersProvider><Stack screenOptions={{ headerShown: false }} /></KitchenTimersProvider></CookbookCacheProvider></FavoritesProvider></SettingsProvider>;
}

function OnlineTestLayout() {
  return <SettingsProvider><FavoritesProvider><CookbookCacheProvider><KitchenTimersProvider><Stack screenOptions={{ headerShown: false }} /></KitchenTimersProvider></CookbookCacheProvider></FavoritesProvider></SettingsProvider>;
}

export const miseRoutes = {
  _layout: TestLayout,
  '(tabs)/index': LibraryScreen,
  '(tabs)/sessions': SessionsScreen,
  '(tabs)/timers': TimersScreen,
  'recipe/[id]': RecipeDestination,
  'session/[id]': SessionDestination,
};

export const onlineMiseRoutes = { ...miseRoutes, _layout: OnlineTestLayout };
