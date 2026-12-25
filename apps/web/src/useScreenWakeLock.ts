import { useEffect, useState } from 'react';

export function useScreenWakeLock() {
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState('Screen wake is off.');

  useEffect(() => {
    if (!enabled) {
      setStatus('Screen wake is off.');
      return;
    }

    let active = true;
    let acquiring = false;
    let reacquireAfterPending = false;
    let sentinel: WakeLockSentinel | null = null;

    async function acquire() {
      if (!active || acquiring || sentinel || document.visibilityState !== 'visible') return;
      if (!('wakeLock' in navigator) || !navigator.wakeLock) {
        setStatus('Screen wake lock is not available in this browser. The screen may sleep normally.');
        return;
      }

      acquiring = true;
      try {
        const next = await navigator.wakeLock.request('screen');
        if (!active || document.visibilityState !== 'visible') {
          await next.release();
          return;
        }
        sentinel = next;
        setStatus('Screen wake is active while this tab stays visible.');
        next.addEventListener('release', () => {
          if (sentinel !== next) return;
          sentinel = null;
          if (active && document.visibilityState === 'visible') {
            setStatus('Screen wake was interrupted. Trying to restore it.');
            void acquire();
          }
        }, { once: true });
      } catch {
        setStatus('Screen wake could not be enabled. The screen may sleep normally.');
      } finally {
        acquiring = false;
        if (reacquireAfterPending && active && document.visibilityState === 'visible' && !sentinel) {
          reacquireAfterPending = false;
          void acquire();
        }
      }
    }

    function onVisibilityChange() {
      if (document.visibilityState === 'visible') {
        if (acquiring) reacquireAfterPending = true;
        else void acquire();
        return;
      }
      const current = sentinel;
      sentinel = null;
      if (current) void current.release();
      setStatus('Screen wake is paused while this tab is hidden.');
    }

    document.addEventListener('visibilitychange', onVisibilityChange);
    if (document.visibilityState === 'visible') void acquire();
    else setStatus('Screen wake will start when this tab is visible.');

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      const current = sentinel;
      sentinel = null;
      if (current) void current.release();
    };
  }, [enabled]);

  return { enabled, status, toggle: () => setEnabled(value => !value) };
}
