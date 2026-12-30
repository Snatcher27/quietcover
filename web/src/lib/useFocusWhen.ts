import { useEffect, useRef, type RefObject } from 'react';

/** Takes over the focus when `done` turns true, if the button that had it is gone by then. */
export function useFocusWhen<T extends HTMLElement>(done: boolean) {
  const target = useRef<T>(null);
  const before = useRef(done);
  useEffect(() => {
    if (done && !before.current && document.activeElement === document.body) target.current?.focus();
    before.current = done;
  }, [done]);
  return target;
}

/**
 * Takes over the focus after something this person did, once `ready` and if the button that had it is gone. `act` is
 * what stands for it: a new one for each time. What others do never moves the focus, or the page with it.
 */
export function useFocusAfter<T extends HTMLElement>(act: object | null, ready: boolean) {
  const target = useRef<T>(null);
  const seen = useRef(act);
  useEffect(() => {
    if (!act || act === seen.current) return;
    if (ready) {
      seen.current = act;
      if (document.activeElement === document.body) target.current?.focus();
      return;
    }
    // The page shows what came of it at once, or not at all.
    const timer = setTimeout(() => {
      seen.current = act;
    }, 1_000);
    return () => {
      clearTimeout(timer);
    };
  }, [act, ready]);
  return target;
}

/** Moves the focus to the heading when the button that had it is gone, so that it is not lost. */
export function useFocusKeeper(heading: RefObject<HTMLElement | null>, step: string) {
  const before = useRef(step);
  useEffect(() => {
    if (before.current !== step && document.activeElement === document.body) heading.current?.focus();
    before.current = step;
  }, [heading, step]);
}
