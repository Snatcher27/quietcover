import { useEffect, useRef } from 'react';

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
