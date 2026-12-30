import { lazy, Suspense, useRef } from 'react';
import { HashRouter, Link, NavLink, Route, Routes, useLocation } from 'react-router';

import { ErrorBoundary } from './components/ErrorBoundary';
import { NetworkNotice } from './components/NetworkNotice';
import { Loading } from './components/ui';
import { WalletButton } from './components/WalletButton';
import { ADDRESSES, DEMO_HELPER, explorerUrl, sourceUrl, PUBLIC_DEMO_FEED } from './lib/config';
import { canCloseEarly } from './lib/roundStatus';
import { usePageChange } from './lib/usePageChange';
import { useUnfinishedDemo } from './lib/useUnfinishedDemo';
import { Rounds } from './pages/Rounds';
import Tour from './pages/Tour';

/** Add a page here and to the routes below. */
const NAV = [
  { to: '/', label: 'Rounds' },
  { to: '/positions', label: 'Your positions' },
  { to: '/public', label: 'Public view' },
];

const CONTRACTS = [
  { name: 'QuietCover', address: ADDRESSES.quietCover },
  { name: 'Chainlink price source', address: ADDRESSES.chainlinkSource },
  { name: 'Demo price', address: ADDRESSES.demoFeed },
  ...(PUBLIC_DEMO_FEED ? [{ name: 'Demo price anyone can lower', address: PUBLIC_DEMO_FEED }] : []),
  ...(DEMO_HELPER ? [{ name: 'Demo helper', address: DEMO_HELPER }] : []),
];

// Downloads of their own, as they bring Zama's SDK.
const Join = lazy(() => import('./pages/Join').catch(() => ({ default: NotLoaded })));
const Positions = lazy(() => import('./pages/Positions').catch(() => ({ default: NotLoaded })));
const Try = lazy(() => import('./pages/Try').catch(() => ({ default: NotLoaded })));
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
      <p>
        <Link to="/">See the rounds</Link>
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
      <Link className="button" to={`/try/${String(round.id)}`}>
        Continue the demo
      </Link>
    </div>
  );
}

function Site() {
  const main = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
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
            QuietCover
          </Link>
          <nav aria-label="Main">
            <ul className="nav">
              {NAV.map(({ to, label }) => (
                <li key={to}>
                  <NavLink to={to} end={to === '/'}>
                    {label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
          <WalletButton />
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
              <Route path="/" element={<Rounds />} />
              <Route path="/try/:id?" element={<Try />} />
              <Route path="/tour/:screen?" element={<Tour />} />
              <Route path="/join/:id" element={<Join />} />
              <Route path="/positions" element={<Positions />} />
              <Route path="/public/:id?" element={<PublicView />} />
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
          <ul className="contracts" aria-label="Contracts">
            {CONTRACTS.map(({ name, address }) => (
              <li key={address}>
                <span>{name}</span>
                <a href={sourceUrl(address)} aria-label={`Verified source of ${name}`}>
                  Verified source
                </a>
                <a href={explorerUrl(address)} aria-label={`${name} on BscScan`}>
                  BscScan
                </a>
              </li>
            ))}
          </ul>
        </div>
      </footer>
    </>
  );
}
