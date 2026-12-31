// The frame of the guided demo and of the tour: one idea or one step at a time, with one thing to press, and the
// picture that goes with it.
import type { ReactNode, RefObject } from 'react';

import type { Room } from '../scene/frame';
import type { Story } from '../scene/story';
import { Scene } from './Scene';

interface GuideProps {
  /** Where this is, in words, and as a share of a bar: so many parts `of` all. */
  label: string;
  done: number;
  of: number;
  title: ReactNode;
  heading?: RefObject<HTMLHeadingElement | null>;
  story: Story;
  /** Holds the picture still, for when the browser has something else to do. */
  paused?: boolean;
  /** The price that the round goes by. */
  price?: ReactNode;
  /** What to know before pressing. */
  children: ReactNode;
  /** The one thing to press, or what takes its place. On a phone it stays at the bottom, in reach of the thumb. */
  act?: ReactNode;
  /** How it is going. */
  status?: ReactNode;
  /** For those who want to know more. */
  more?: ReactNode;
}

/** How far the picture reaches beyond its place on a phone, above and below. As in styles.css. */
const ABOVE = 40;
const BELOW = 220;
const room = (host: HTMLElement): Room => ({ top: ABOVE, bottom: host.clientHeight - BELOW });

export function Guide({
  label,
  done,
  of,
  title,
  heading,
  story,
  paused,
  price,
  children,
  act,
  status,
  more,
}: GuideProps) {
  return (
    <div className="guide">
      <div className="guide__scene">
        <Scene {...story} room={room} paused={paused} />
      </div>
      <div className="guide__text">
        <div className="guide__at">
          <p>{label}</p>
          {price && <div className="guide__price">{price}</div>}
          {/* The words above say the same. */}
          <div className="guide__bar" aria-hidden="true">
            <span style={{ transform: `scaleX(${String(done / of)})` }} />
          </div>
        </div>
        <h1 ref={heading} tabIndex={-1}>
          {title}
        </h1>
        {children}
      </div>
      {(act ?? status) && (
        <div className="guide__dock">
          {act}
          {status && <div className="guide__status">{status}</div>}
        </div>
      )}
      {more && <div className="guide__more">{more}</div>}
    </div>
  );
}
