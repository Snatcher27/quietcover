import { useEffect, useRef } from 'react';

/** `here.current` is false once the component is gone: its page was left, or another account took over. */
export function useHere() {
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return here;
}
