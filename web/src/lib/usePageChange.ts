import { useEffect, useRef, type RefObject } from 'react';
import { NavigationType, useLocation, useNavigationType } from 'react-router';

const NAME = 'QuietCover';
const HOME = document.title;
const TITLES: Record<string, string> = {
  '': HOME,
  try: `Try the demo - ${NAME}`,
  tour: `How it works - ${NAME}`,
  rounds: `Rounds - ${NAME}`,
  privacy: `What is public, and what is sealed - ${NAME}`,
  join: `Join a round - ${NAME}`,
  positions: `Your positions - ${NAME}`,
  contracts: `The other demo prices and helpers - ${NAME}`,
  public: `What the world sees - ${NAME}`,
};

/** The page with the list of rounds. */
export const ROUNDS = '/rounds';

/**
 * Starts each page that a link leads to at its top, with the focus on it, and names the page in the browser's tab.
 */
export function usePageChange(main: RefObject<HTMLElement | null>) {
  const { pathname, key } = useLocation();
  const how = useNavigationType();
  const before = useRef<{ pathname: string; key: string } | null>(null);
  useEffect(() => {
    document.title = TITLES[pathname.split('/')[1] ?? ''] ?? `Page not found - ${NAME}`;
    const last = before.current;
    if (last?.key === key) return;
    before.current = { pathname, key };
    // An address opened from outside, or loaded again: its place is the browser's.
    if (last === null) return;
    // Going back keeps the place, as the browser does. A replaced address is a choice made within the page, unless it
    // is the same one: then its link was pressed again.
    if (how === NavigationType.Pop || (how === NavigationType.Replace && last.pathname !== pathname)) return;
    window.scrollTo(0, 0);
    main.current?.focus({ preventScroll: true });
  }, [pathname, key, how, main]);
}
