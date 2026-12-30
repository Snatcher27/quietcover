// The frame of the guided demo and of the tour: one idea or one step at a time, with one thing to press.
import type { ReactNode, RefObject } from 'react';

import { Envelope, Window } from './ui';

interface GuideProps {
  /** Where this is, in words, and as a share of a bar with `of` parts. */
  label: string;
  at: number;
  of: number;
  title: ReactNode;
  heading?: RefObject<HTMLHeadingElement | null>;
  children: ReactNode;
}

export function Guide({ label, at, of, title, heading, children }: GuideProps) {
  return (
    <div className="page guide">
      <Envelope className="envelope--single">
        <Window className="guide__window">
          <div className="guide__at">
            <p>{label}</p>
            {/* The words above say the same. */}
            <div className="guide__bar" aria-hidden="true">
              {Array.from({ length: of }, (_, i) => (
                <span key={i} className={i < at - 1 ? 'is-done' : i === at - 1 ? 'is-now' : undefined} />
              ))}
            </div>
          </div>
          <h1 ref={heading} tabIndex={-1}>
            {title}
          </h1>
          {children}
        </Window>
      </Envelope>
    </div>
  );
}
