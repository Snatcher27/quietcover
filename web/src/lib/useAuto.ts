import { useEffect, useRef, useState } from 'react';

/** In milliseconds: the wait before each try. After the last one it stops, until someone asks for more. */
const WAITS = [0, 2_000, 5_000, 10_000];

/** In milliseconds: more than the limits of all calls of a step together. */
const FAR_TOO_LONG = 180_000;

/** Whether one try at `what` has been under way, without a break, for so long that it will hardly end. */
export function useTooLong(what: string, isUnderWay: boolean) {
  const [over, setOver] = useState<string | null>(null);
  useEffect(() => {
    if (!isUnderWay) return;
    const timer = setTimeout(() => {
      setOver(what);
    }, FAR_TOO_LONG);
    return () => {
      clearTimeout(timer);
      setOver(null);
    };
  }, [what, isUnderWay]);
  return isUnderWay && over === what;
}

/**
 * Runs `run` by itself once it `isDue`, and again, a few times and ever later, if it still is when that has ended. `what`
 * names the thing to do: for a new one, the count starts afresh. `run` must not throw.
 */
export function useAuto(what: string, isDue: boolean, run: () => Promise<unknown>) {
  const [tried, setTried] = useState({ what, count: 0 });
  const [isRunning, setRunning] = useState(false);
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  const count = tried.what === what ? tried.count : 0;
  const wait = isDue && !isRunning ? WAITS[count] : undefined;
  useEffect(() => {
    if (wait === undefined) return;
    const timer = setTimeout(() => {
      setTried({ what, count: count + 1 });
      setRunning(true);
      void latest.current().finally(() => {
        setRunning(false);
      });
    }, wait);
    return () => {
      clearTimeout(timer);
    };
  }, [what, count, wait]);
  return {
    isRunning,
    /** It has failed at least once. */
    isRetry: count > 1 || (count === 1 && isDue && !isRunning),
    isStuck: isDue && !isRunning && count >= WAITS.length,
    again: () => {
      setTried({ what, count: 0 });
    },
  };
}
