import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { HashRouter, Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router';

import { Contracts } from './components/Contracts';
import { ErrorBoundary } from './components/ErrorBoundary';
import { NetworkNotice } from './components/NetworkNotice';
import { Opening } from './components/Opening';
import { Loading } from './components/ui';
import { WalletButton } from './components/WalletButton';
import { ADDRESSES, DEMO_HELPER, MORE_PAIRS, PUBLIC_DEMO_FEED } from './lib/config';
import { canCloseEarly } from './lib/roundStatus';
import { useIsNarrow } from './lib/useIsNarrow';
import { ROUNDS, usePageChange } from './lib/usePageChange';
import { useUnfinishedDemo } from './lib/useUnfinishedDemo';
import Tour from './pages/Tour';

/** Add a page here and to the routes below. */
const NAV = [
  { to: '/try', label: 'Try it' },
  { to: '/tour', label: 'How it works' },
];
const MORE = [
  { to: ROUNDS, label: 'Rounds' },
  { to: '/positions', label: 'Your positions' },
  { to: '/public', label: 'Public view' },
  { to: '/privacy', label: 'What is private' },
];

const REPOSITORY = 'https://github.com/Snatcher27/quietcover';

const CONTRACTS = [
  { name: 'QuietCover', address: ADDRESSES.quietCover },
  { name: 'Chainlink price source', address: ADDRESSES.chainlinkSource },
  { name: 'Demo price', address: ADDRESSES.demoFeed },
  ...(PUBLIC_DEMO_FEED ? [{ name: 'Demo price anyone can lower', address: PUBLIC_DEMO_FEED }] : []),
  ...(DEMO_HELPER ? [{ name: 'Demo helper', address: DEMO_HELPER }] : []),
];

// Downloads of their own. Most of them bring Zama's SDK.
const Rounds = lazy(() => import('./pages/Rounds').catch(() => ({ default: NotLoaded })));
const Privacy = lazy(() => import('./pages/Privacy').catch(() => ({ default: NotLoaded })));
const Join = lazy(() => import('./pages/Join').catch(() => ({ default: NotLoaded })));
const Positions = lazy(() => import('./pages/Positions').catch(() => ({ default: NotLoaded })));
const Try = lazy(() => import('./pages/Try').catch(() => ({ default: NotLoaded })));
const DemoContracts = lazy(() => import('./pages/DemoContracts').catch(() => ({ default: NotLoaded })));
const PublicView = lazy(() => import('./pages/PublicView').catch(() => ({ default: NotLoaded })));

function NotLoaded() {
  return (
    <div className="page section">
      <h1>This page did not load</h1>
      <p>Check your internet connection, then reload the page.</p>
    </div>
  );
}

function NotFound() {
  return (
    <div className="page section">
      <h1>This page does not exist</h1>
      <p className="section__next">
        <Link to={ROUNDS}>See the rounds</Link>
      </p>
    </div>
  );
}

// Routes live after the `#`, so that reloading any of them works on every static host.
export function App() {
  return (
    <HashRouter>
      <Site />
    </HashRouter>
  );
}

/** The pages that lead through something and ask for one thing at a time. */
const GUIDES = ['try', 'tour'];

/** The way back, for someone who left the demo half way. */
function ContinueDemo() {
  const round = useUnfinishedDemo();
  const { pathname } = useLocation();
  // Right after joining, the page of the round itself says the same.
  if (!round || (canCloseEarly(round) && pathname === `/join/${String(round.id)}`)) return null;
  return (
    <div className="page continue">
      <p>You are in the middle of the demo.</p>
      <Link className="button button--quiet" to={`/try/${String(round.id)}`}>
        Continue the demo
      </Link>
    </div>
  );
}

/** A coin over a net. */
const Logo = () => (
  <svg className="wordmark__logo" viewBox="0 0 26 24" fill="none" strokeWidth="2.4" aria-hidden="true">
    <circle cx="13" cy="8" r="6.4" stroke="var(--amber)" />
    <path d="M1 12c4 0 5 9.5 12 9.5S21 12 25 12" stroke="currentColor" />
  </svg>
);

function Menu() {
  // Only on a phone does the menu itself have to be opened. "More" is a part of it.
  const [open, setOpen] = useState<'menu' | 'more' | null>(null);
  const isOpen = open !== null;
  const close = () => {
    setOpen(null);
  };
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!isOpen) return;
    const closeOutside = ({ target }: PointerEvent) => {
      if (!nav.current?.contains(target as Node)) setOpen(null);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
    };
  }, [isOpen]);
  return (
    <nav
      ref={nav}
      aria-label="Main"
      onBlur={({ currentTarget, relatedTarget }) => {
        // Null when the window itself loses the focus, or a tap lands on nothing.
        if (relatedTarget && !currentTarget.contains(relatedTarget)) close();
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !isOpen) return;
        close();
        // What had the focus in the list is gone. On a phone this is "Menu", else "More".
        [...(nav.current?.querySelectorAll('button') ?? [])].find((one) => one.checkVisibility())?.focus();
      }}
    >
      <button
        type="button"
        className="menu"
        aria-expanded={isOpen}
        aria-controls="menu"
        onClick={() => {
          setOpen(isOpen ? null : 'menu');
        }}
      >
        Menu
      </button>
      <ul id="menu" className={`nav${isOpen ? ' is-open' : ''}`}>
        <NavLinks links={NAV} close={close} />
        <li>
          <button
            type="button"
            className="nav__more"
            aria-expanded={open === 'more'}
            aria-controls="more"
            onClick={() => {
              setOpen(open === 'more' ? 'menu' : 'more');
            }}
          >
            More
          </button>
          <ul id="more" className={`nav__list${open === 'more' ? ' is-open' : ''}`}>
            <NavLinks links={MORE} close={close} />
          </ul>
        </li>
      </ul>
    </nav>
  );
}

const NavLinks = ({ links, close }: { links: typeof NAV; close: () => void }) =>
  links.map(({ to, label }) => (
    <li key={to}>
      <NavLink to={to} onClick={close}>
        {label}
      </NavLink>
    </li>
  ));

/** The first page. The rounds were a part of it before, and old links still name that part. */
const Home = () => (useLocation().hash === '#rounds' ? <Navigate to={ROUNDS} replace /> : <Opening />);

function Site() {
  const main = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const isNarrow = useIsNarrow();
  usePageChange(main);
  return (
    <>
      {/* A button, as a link to an id would change the route. */}
      <button className="skip" onClick={() => main.current?.focus()}>
        Skip to content
      </button>
      <header className="masthead">
        <div className="page masthead__row">
          <Link to="/" className="wordmark">
            <Logo />
            <span>QuietCover</span>
          </Link>
          {/* In the order in which they stand on the screen, for the keyboard. */}
          {isNarrow ? (
            <>
              <WalletButton key="wallet" quiet />
              <Menu key="menu" />
            </>
          ) : (
            <>
              <Menu key="menu" />
              <WalletButton key="wallet" quiet />
            </>
          )}
        </div>
      </header>
      <main ref={main} tabIndex={-1}>
        {/* Another page may work where this one failed. */}
        <ErrorBoundary key={pathname.split('/')[1]}>
          {/* The demo asks for the network itself, as its next step. */}
          {!GUIDES.includes(pathname.split('/')[1] ?? '') && <NetworkNotice />}
          {!['', ...GUIDES].includes(pathname.split('/')[1] ?? '') && <ContinueDemo />}
          <Suspense
            fallback={
              <div className="page">
                <Loading what="the round" />
              </div>
            }
          >
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path={ROUNDS} element={<Rounds />} />
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/try/:id?" element={<Try />} />
              <Route path="/tour/:screen?" element={<Tour />} />
              <Route path="/join/:id" element={<Join />} />
              <Route path="/positions" element={<Positions />} />
              <Route path="/public/:id?" element={<PublicView />} />
              {MORE_PAIRS.length > 0 && <Route path="/contracts" element={<DemoContracts />} />}
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
        </ErrorBoundary>
      </main>
      <footer className="footer">
        <div className="page footer__row">
          <p>
            QuietCover is a test version on BNB testnet. Its tokens are free and worth nothing. Do not treat it as real
            insurance.
          </p>
          <div>
            <Contracts label="Contracts" list={CONTRACTS} />
            <p>
              <a className="contracts__more" href={REPOSITORY}>
                Source code and design
              </a>
            </p>
            {MORE_PAIRS.length > 0 && (
              <p>
                <Link className="contracts__more" to="/contracts">
                  The other demo prices and helpers
                </Link>
              </p>
            )}
          </div>
        </div>
      </footer>
    </>
  );
}
