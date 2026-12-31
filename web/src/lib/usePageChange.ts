import { useEffect, useRef, type RefObject } from 'react';
import { NavigationType, useLocation, useNavigationType } from 'react-router';

const NAME = 'QuietCover';
const HOME = document.title;
const TITLES: Record<string, string> = {
  '': HOME,
  try: `Try the demo - ${NAME}`,
  tour: `How it works - ${NAME}`,
  join: `Join a round - ${NAME}`,
  positions: `Your positions - ${NAME}`,
  public: `What the world sees - ${NAME}`,
};

/** The open rounds on the first page. The part after the second `#` is the id of what to show. */
export const ROUNDS = '/#rounds';

/**
 * Starts each page that a link leads to at its top, or at the part of it that the link names, with the focus on it, and
 * names the page in the browser's tab.
 */
export function usePageChange(main: RefObject<HTMLElement | null>) {
  const { pathname, hash, key } = useLocation();
  const how = useNavigationType();
  const before = useRef<{ pathname: string; key: string } | null>(null);
  useEffect(() => {
    document.title = TITLES[pathname.split('/')[1] ?? ''] ?? `Page not found - ${NAME}`;
    const last = before.current;
    if (last?.key === key) return;
    before.current = { pathname, key };
    const part = hash ? document.getElementById(hash.slice(1)) : null;
    if (last === null) {
      // An address opened from outside. The browser itself finds the place again after a reload.
      const [entry] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
      if (entry?.type === 'navigate') part?.scrollIntoView();
      return;
    }
    // Going back keeps the place, as the browser does. A replaced address is a choice made within the page, unless it
    // is the same one: then its link was pressed again.
    if (how === NavigationType.Pop || (how === NavigationType.Replace && last.pathname !== pathname)) return;
    if (part) {
      part.scrollIntoView();
      part.focus({ preventScroll: true });
    } else {
      window.scrollTo(0, 0);
      main.current?.focus({ preventScroll: true });
    }
  }, [pathname, hash, key, how, main]);
}
