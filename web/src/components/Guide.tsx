// The frame of the guided demo and of the tour: one idea or one step at a time, with one thing to press, and the
// picture that goes with it.
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';

import type { Room } from '../scene/frame';
import type { Story } from '../scene/story';
import { Scene } from './Scene';

interface WhereProps {
  /** Where this is, in words, and as a share of a bar: so many parts `of` all. */
  label: string;
  done: number;
  of: number;
  /** The price that the round goes by. */
  price?: ReactNode;
}

export const Where = ({ label, done, of, price }: WhereProps) => (
  <div className="guide__at">
    <p>{label}</p>
    {price && <div className="guide__price">{price}</div>}
    {/* The words above say the same. */}
    <div className="guide__bar" aria-hidden="true">
      <span style={{ transform: `scaleX(${String(done / of)})` }} />
    </div>
  </div>
);

interface GuideProps extends WhereProps {
  title: ReactNode;
  heading?: RefObject<HTMLHeadingElement | null>;
  story: Story;
  /** Holds the picture still, for when the browser has something else to do. */
  paused?: boolean;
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
/** What stays free between the coin at its lowest and the text below it. */
const CLEAR = 14;
const room = (host: HTMLElement): Room => ({ top: ABOVE, bottom: host.clientHeight - BELOW - CLEAR });

/** The least that shows the coin above the net, in pixels. */
const LEAST = 132;
/** How far the bar at the bottom fades out above itself. */
const FADE = 18;

/** The top of the first line that is only partly above `edge`, or in the fade that ends at `bar`. */
function cutLine(parts: readonly (Element | null)[], edge: number, bar: number): number | undefined {
  for (const part of parts) {
    if (!part) continue;
    const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.parentElement?.checkVisibility()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const { top, bottom, width } of range.getClientRects()) {
        // What only a screen reader gets is 1 px wide.
        if (width > 1 && top + scrollY < bar && bottom + scrollY > edge) return top + scrollY;
      }
    }
  }
  return undefined;
}

/**
 * On a phone, the first screen shows only whole things: the picture leaves when there is no room for the coin above its
 * net, and the bar at the bottom begins between two lines.
 */
function useWholeThings() {
  const guide = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = guide.current;
    if (!element) return;
    const parts = ['text', 'more', 'dock'].map((name) => element.querySelector<HTMLElement>(`.guide__${name}`));
    const [text = null, more = null, dock = null] = parts;
    const fit = () => {
      const { display, minHeight, paddingTop } = getComputedStyle(element);
      // Side by side: everything has its place.
      if (display !== 'flex') {
        delete element.dataset.bare;
        element.style.removeProperty('--cover');
        element.style.removeProperty('--fade');
        return;
      }
      const taken = parts.reduce((sum, part) => sum + (part?.offsetHeight ?? 0), parseFloat(paddingTop));
      element.toggleAttribute('data-bare', parseFloat(minHeight) - taken < LEAST);
      // Where the bar begins while the page is at its top. Above it, what is behind it fades out.
      const bar = innerHeight - (dock?.offsetHeight ?? 0);
      const line =
        dock && getComputedStyle(dock).position === 'sticky' ? cutLine([text, more], bar - FADE, bar) : undefined;
      // With room for the frame of what is in the line, and next to no fade over the line before it.
      element.style.setProperty('--cover', line === undefined ? '0px' : `${String(Math.ceil(bar - line) + 2)}px`);
      element.style.setProperty('--fade', `${String(line === undefined ? FADE : 4)}px`);
    };
    fit();
    const sizes = new ResizeObserver(fit);
    for (const part of parts) if (part) sizes.observe(part);
    addEventListener('resize', fit);
    document.fonts.addEventListener('loadingdone', fit);
    return () => {
      sizes.disconnect();
      removeEventListener('resize', fit);
      document.fonts.removeEventListener('loadingdone', fit);
    };
  });
  return guide;
}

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
  const guide = useWholeThings();
  return (
    <div ref={guide} className="guide">
      <div className="guide__scene">
        <Scene {...story} room={room} paused={paused} />
      </div>
      <div className="guide__text">
        <Where {...{ label, done, of, price }} />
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
