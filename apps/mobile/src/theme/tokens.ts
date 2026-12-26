export type ThemeMode = 'system' | 'light' | 'dark';
export type ThemeTokens = {
  page: string;
  surface: string;
  sage: string;
  ink: string;
  muted: string;
  action: string;
  onAction: string;
  accentText: string;
  divider: string;
  error: string;
  onError: string;
};

export const palettes: Record<'light' | 'dark', ThemeTokens> = {
  light: {
    page: '#f7f5ef',
    surface: '#fffdf9',
    sage: '#647b60',
    ink: '#29332c',
    muted: '#62685e',
    action: '#50674c',
    onAction: '#fffdf9',
    accentText: '#924d34',
    divider: '#d5d5cd',
    error: '#8c352b',
    onError: '#fffdf9',
  },
  dark: {
    page: '#181d19',
    surface: '#242b25',
    sage: '#a3b89b',
    ink: '#edece4',
    muted: '#b1b8b0',
    action: '#a3b89b',
    onAction: '#181d19',
    accentText: '#e0a286',
    divider: '#485149',
    error: '#f4a79e',
    onError: '#2c1715',
  },
};
