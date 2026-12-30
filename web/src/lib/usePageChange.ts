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

/** Starts each page that a link leads to at its top, with the focus on it, and names it in the browser's tab. */
export function usePageChange(main: RefObject<HTMLElement | null>) {
  const { pathname } = useLocation();
  const how = useNavigationType();
  const before = useRef(pathname);
  useEffect(() => {
    document.title = TITLES[pathname.split('/')[1] ?? ''] ?? `Page not found - ${NAME}`;
    if (before.current === pathname) return;
    before.current = pathname;
    // Going back keeps the place, as the browser does. A replaced address is a choice made within the page.
    if (how !== NavigationType.Push) return;
    window.scrollTo(0, 0);
    main.current?.focus({ preventScroll: true });
  }, [pathname, how, main]);
}
