import { useSyncExternalStore } from 'react';

const narrow = matchMedia('(max-width: 820px)');
const follow = (tell: () => void) => {
  narrow.addEventListener('change', tell);
  return () => {
    narrow.removeEventListener('change', tell);
  };
};

/** Whether the page is laid out for a phone. The same width as in styles.css. */
export const useIsNarrow = () => useSyncExternalStore(follow, () => narrow.matches);
