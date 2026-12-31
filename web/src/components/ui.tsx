// The parts that every page is made of. Amber stands for the payout line, low prices, payouts and what is sealed, and
// for nothing else that can be read.
import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';

import { formatPrice } from '../lib/format';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  quiet?: boolean;
  /** Waiting for something it started. It does nothing, but keeps the keyboard focus. */
  busy?: boolean;
}

export function Button({ quiet, busy, onClick, ...props }: ButtonProps) {
  return (
    <button
      type="button"
      {...props}
      aria-disabled={busy}
      onClick={busy ? undefined : onClick}
      className={`button${quiet ? ' button--quiet' : ''}`}
    />
  );
}

/** For those who want to know more. */
export function Fold({ title = 'What happens here?', children }: { title?: string; children: ReactNode }) {
  return (
    <details className="fold">
      <summary>{title}</summary>
      <div className="panel">{children}</div>
    </details>
  );
}

/** Stands in for a value that is encrypted. Always says so in words. */
export function Sealed({ children = 'Sealed' }: { children?: ReactNode }) {
  return <span className="sealed">{children}</span>;
}

export const DemoBadge = () => <span className="demo">Demo price</span>;

/** The only way to show a price, so that a demo price always carries its label. */
export function Price({ price8, demo }: { price8: bigint; demo: boolean | null }) {
  return (
    <span className="price">
      {formatPrice(price8)}
      {demo && <DemoBadge />}
    </span>
  );
}

/** A message that needs attention: what happened, and what to do about it. */
export function Notice({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="notice" role="alert">
      <div>
        <p className="notice__title">{title}</p>
        <p>{children}</p>
      </div>
      {action}
    </div>
  );
}

export function Loading({ what }: { what: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSlow(true);
    }, 8000);
    return () => {
      clearTimeout(timer);
    };
  }, []);
  return (
    <div className="loading">
      <p role="status">
        Reading {what} from BNB testnet.
        {slow && ' This is taking longer than usual. The network may be busy.'}
      </p>
    </div>
  );
}

/** What only the visitor sees, beside what everyone else does. */
export interface Compared {
  label: string;
  you: ReactNode;
  everyone: ReactNode;
}

export function Compare({
  caption,
  you = 'You',
  rows,
}: {
  caption: string;
  /** Who sees the first of the two columns. */
  you?: string;
  rows: readonly Compared[];
}) {
  return (
    <table className="compare">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <td />
          <th scope="col">{you}</th>
          <th scope="col">Everyone else</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ label, you, everyone }) => (
          <tr key={label}>
            <th scope="row">{label}</th>
            <td>{you}</td>
            <td>{everyone}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
