import type { ComponentRef } from 'react';
import type { View } from 'react-native';

export function measureAnchor(node: ComponentRef<typeof View> | null, callback: (x: number, y: number, width: number, height: number) => void) {
  node?.measureInWindow(callback);
}
