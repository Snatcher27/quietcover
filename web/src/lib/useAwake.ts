import { useEffect } from 'react';

/** Keeps a phone's screen on while `isNeeded`: one that goes dark also stops the page. Not every browser can. */
export function useAwake(isNeeded: boolean) {
  useEffect(() => {
    if (!isNeeded || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | undefined;
    let isOver = false;
    const ask = () => {
      if (document.visibilityState !== 'visible') return;
      navigator.wakeLock.request('screen').then(
        (one) => {
          if (isOver) void one.release();
          else lock = one;
        },
        () => undefined,
      );
    };
    ask();
    // The browser lets go of it whenever the page is hidden.
    document.addEventListener('visibilitychange', ask);
    return () => {
      isOver = true;
      document.removeEventListener('visibilitychange', ask);
      void lock?.release();
    };
  }, [isNeeded]);
}
