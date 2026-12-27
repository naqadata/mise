import { activateKeepAwakeAsync, deactivateKeepAwake, isAvailableAsync } from 'expo-keep-awake';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

const COOK_MODE_WAKE_TAG = 'mise-cook-mode';

export function useCookKeepAwake(enabled: boolean) {
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(false);
  const [error, setError] = useState('');

  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => setFocused(false);
  }, []));

  useEffect(() => {
    let current = true;
    let activated = false;
    const sync = async (appState: string | null | undefined) => {
      if (!enabled || !focused || appState !== 'active') {
        if (activated) {
          await deactivateKeepAwake(COOK_MODE_WAKE_TAG);
          activated = false;
        }
        if (current) setActive(false);
        return;
      }
      if (activated) {
        if (current) setActive(true);
        return;
      }
      try {
        if (!(await isAvailableAsync())) throw new Error('Screen wake control is unavailable on this device.');
        await activateKeepAwakeAsync(COOK_MODE_WAKE_TAG);
        if (!current || AppState.currentState !== 'active') {
          await deactivateKeepAwake(COOK_MODE_WAKE_TAG);
          return;
        }
        activated = true;
        if (current) { setActive(true); setError(''); }
      } catch (reason) {
        activated = false;
        if (current) { setActive(false); setError(reason instanceof Error ? reason.message : 'Screen wake control could not be enabled.'); }
      }
    };
    void sync(AppState.currentState);
    const listener = AppState.addEventListener('change', state => { void sync(state); });
    return () => {
      current = false;
      listener.remove();
      if (activated) void deactivateKeepAwake(COOK_MODE_WAKE_TAG);
    };
  }, [enabled, focused]);

  return { active, error };
}
