export type EffectiveTheme = 'light' | 'dark';

export function androidNavigationBarStyle(theme: EffectiveTheme): 'light' | 'dark' {
  // expo-navigation-bar names the button color: dark buttons are needed over a light bar.
  return theme === 'dark' ? 'light' : 'dark';
}
