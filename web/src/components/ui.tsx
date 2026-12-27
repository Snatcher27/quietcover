// The visual system. A window (white) holds what anyone can read. The printed lining of a security
// envelope (the tint) stands wherever something is sealed, and is never used as mere decoration on
// something that can be read.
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

/** An envelope, lined with one of three tints. Put `Window`s and `Sealed` values in it. */
export function Envelope({
  tint = 0,
  className = '',
  children,
  ...props
}: {
  tint?: number;
  className?: string;
  children: ReactNode;
  role?: string;
  'aria-labelledby'?: string;
}) {
  return (
    <div className={`envelope tint tint--${String(tint % 3)} ${className}`} {...props}>
      {children}
    </div>
  );
}

export function Window({ className = '', children }: { className?: string; children: ReactNode }) {
  return <div className={`window ${className}`}>{children}</div>;
}

/** Stands in for a value that is encrypted. Always says so in words. */
export function Sealed({ children = 'Sealed' }: { children?: ReactNode }) {
  return (
    <span className="sealed tint tint--0">
      <span className="sealed__label">{children}</span>
    </span>
  );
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
    <div className="envelope envelope--loading tint tint--0">
      <Window>
        <p role="status">
          Reading {what} from BNB testnet.
          {slow && ' This is taking longer than usual. The network may be busy.'}
        </p>
      </Window>
    </div>
  );
}

/** What only the visitor sees, beside what everyone else does. */
export interface Compared {
  label: string;
  you: ReactNode;
  everyone: ReactNode;
}

export function Compare({ caption, rows }: { caption: string; rows: readonly Compared[] }) {
  return (
    <table className="compare">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <td />
          <th scope="col">You</th>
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
