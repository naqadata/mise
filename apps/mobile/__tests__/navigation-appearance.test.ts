import { androidNavigationBarStyle } from '../src/theme/navigationAppearance';
import { palettes } from '../src/theme/tokens';

function channel(value: number) {
  const normalized = value / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

function luminance(color: string) {
  const [red, green, blue] = color.slice(1).match(/.{2}/g)!.map((part) => channel(parseInt(part, 16)));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(first: string, second: string) {
  const values = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

describe('Android navigation appearance', () => {
  it.each([
    ['light', 'dark'],
    ['dark', 'light'],
  ] as const)('maps the %s effective theme to the matching system button style', (theme, style) => {
    expect(androidNavigationBarStyle(theme)).toBe(style);
  });

  it.each(['light', 'dark'] as const)('keeps the selected tab indicator and icon distinguishable in %s mode', (theme) => {
    const colors = palettes[theme];
    expect(contrast(colors.action, colors.onAction)).toBeGreaterThanOrEqual(3);
    expect(contrast(colors.action, colors.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colors.muted, colors.surface)).toBeGreaterThanOrEqual(4.5);
  });
});
