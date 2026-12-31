// A card that turns from what the owner of a record sees to what everyone else sees.
import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';

import type { OwnExample } from '../lib/example';
import { formatAmount } from '../lib/format';
import { Button } from './ui';

const SIGNS = '0123456789abcdef';
const scrambled = (text: string, share: number) =>
  Array.from(text, (sign, i) => (i < share * text.length ? sign : SIGNS[Math.floor(Math.random() * 16)])).join('');

/** Turns into another text through signs that mean nothing. `late`: in milliseconds. */
function Scramble({ text, late }: { text: string; late: number }) {
  const place = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = place.current;
    if (!element) return;
    if (element.textContent === '' || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      element.textContent = text;
      return;
    }
    const start = performance.now() + late;
    let next = 0;
    const tick = () => {
      const share = Math.max(0, performance.now() - start) / 620;
      element.textContent = scrambled(text, share);
      if (share < 1) next = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      cancelAnimationFrame(next);
    };
  }, [text, late]);
  return (
    <>
      <span ref={place} aria-hidden="true" />
      <span className="hidden">{text}</span>
    </>
  );
}

/** Leans the card towards the pointer. */
function lean({ currentTarget: card, clientX, clientY }: PointerEvent<HTMLElement>) {
  const { left, top, width, height } = card.getBoundingClientRect();
  card.style.setProperty('--lean-x', `${String(((clientY - top) / height - 0.5) * -14)}deg`);
  card.style.setProperty('--lean-y', `${String(((clientX - left) / width - 0.5) * 18)}deg`);
}
function straighten({ currentTarget: card }: PointerEvent<HTMLElement>) {
  card.style.removeProperty('--lean-x');
  card.style.removeProperty('--lean-y');
}

export function SealedCard({ example: { cover, paid, received, sealed } }: { example: OwnExample }) {
  const [isSealed, setSealed] = useState(false);
  const start = (reference: string) => `${reference.slice(0, 10)}…`;
  const rows = [
    { label: 'Side', open: 'Buying cover', closed: 'Sealed' },
    { label: 'Cover', open: formatAmount(cover), closed: start(sealed.cover) },
    { label: 'Paid', open: formatAmount(paid), closed: start(sealed.paid) },
    { label: 'Received', open: formatAmount(received), closed: start(sealed.payout) },
  ];
  return (
    <div className="card" onPointerMove={lean} onPointerLeave={straighten}>
      <div className={`card__deck${isSealed ? ' is-sealed' : ''}`}>
        <i className="card__sheet" />
        <i className="card__sheet" />
        <div className="card__face">
          <p className="card__who" aria-live="polite">
            {isSealed ? 'Everyone else sees this' : 'Its owner sees this'}
          </p>
          <dl>
            {rows.map(({ label, open, closed }, i) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  <Scramble text={isSealed ? closed : open} late={i * 90} />
                </dd>
              </div>
            ))}
          </dl>
          <Button
            quiet
            onClick={() => {
              setSealed(!isSealed);
            }}
          >
            {isSealed ? 'See what its owner sees' : 'See what everyone else sees'}
          </Button>
        </div>
      </div>
    </div>
  );
}
