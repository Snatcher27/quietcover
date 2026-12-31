// The top of the first page: three short texts, one after the other, over a picture that stays in place and follows the
// scrolling. The texts are ordinary parts of the page, so that links, a search and a screen reader find them.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Link } from 'react-router';

import { OWN_EXAMPLE } from '../lib/config';
import { NORMAL_PRICE } from '../lib/feed';
import { formatAmount, formatDuration, formatPrice } from '../lib/format';
import { useUnfinishedDemo } from '../lib/useUnfinishedDemo';
import type { Room } from '../scene/frame';
import type { Place } from '../scene/story';
import { Scene } from './Scene';
import { DemoBadge } from './ui';

const clamp = (x: number) => Math.min(1, Math.max(0, x));

/** How many of the texts have been passed: 1.5 is half way from the second to the third. */
function passed(stage: HTMLElement): number {
  const texts = [...stage.querySelectorAll<HTMLElement>('.opening__text')];
  const y = -stage.getBoundingClientRect().top;
  const at = Math.max(
    0,
    texts.findLastIndex(({ offsetTop }) => offsetTop <= y),
  );
  const [text, next] = [texts[at], texts[at + 1]];
  if (!text) return 0;
  const height = next ? next.offsetTop - text.offsetTop : innerHeight;
  return Math.max(0, at + (y - text.offsetTop) / height);
}

/** On a phone, the coin has what the longest text leaves free. */
function room(host: HTMLElement): Room {
  const texts = [...(host.closest('.opening')?.querySelectorAll<HTMLElement>('.opening__text > div') ?? [])];
  const longest = Math.max(0, ...texts.map(({ offsetHeight }) => offsetHeight));
  return { top: 96 + longest, bottom: host.clientHeight - 70 };
}

/** Lets the two numbers follow the scrolling: the price as it falls, and the money as it arrives. */
function useNumbers(
  stage: RefObject<HTMLElement | null>,
  price: RefObject<HTMLElement | null>,
  money: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    if (!OWN_EXAMPLE || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const { dropped8, paid, received } = OWN_EXAMPLE;
    let next = 0;
    const show = () => {
      next = 0;
      if (!stage.current || !price.current || !money.current) return;
      const at = passed(stage.current);
      const cent = 1_000_000n;
      const fallen = BigInt(Math.round(Number(NORMAL_PRICE - dropped8) * clamp((at - 0.55) / 0.6) ** 2));
      const now8 = ((NORMAL_PRICE - fallen + cent / 2n) / cent) * cent;
      price.current.textContent = formatPrice(now8);
      price.current.classList.toggle('is-low', now8 <= 97n * cent);
      const arrived = Number(received - paid) * (1 - (1 - clamp((at - 1.5) / 0.45)) ** 3);
      money.current.textContent = formatAmount(((paid + BigInt(Math.round(arrived))) / cent) * cent);
    };
    const follow = () => {
      next ||= requestAnimationFrame(show);
    };
    follow();
    addEventListener('scroll', follow, { passive: true });
    return () => {
      cancelAnimationFrame(next);
      removeEventListener('scroll', follow);
    };
  }, [stage, price, money]);
}

export function Opening() {
  const unfinished = useUnfinishedDemo();
  const stage = useRef<HTMLDivElement>(null);
  const price = useRef<HTMLSpanElement>(null);
  const money = useRef<HTMLSpanElement>(null);
  const [place, setPlace] = useState<Place>('up');
  useNumbers(stage, price, money);
  const at = useCallback(() => (stage.current ? passed(stage.current) : 0), []);
  // The still picture and the tests know only these three.
  useEffect(() => {
    const follow = () => {
      const now = at();
      setPlace(now < 0.3 ? 'up' : now < 1 ? 'line' : 'net');
    };
    follow();
    addEventListener('scroll', follow, { passive: true });
    return () => {
      removeEventListener('scroll', follow);
    };
  }, [at]);

  return (
    <div ref={stage} className="opening">
      <div className="opening__picture">
        <Scene place={place} at={at} room={room} />
      </div>
      <div>
        <div className="opening__text hero">
          <div>
            <h1>Your dollar slips. You don’t.</h1>
            <p>
              Private cover for the day a stablecoin loses its dollar. A test version on BNB testnet, with free test
              money.
            </p>
            <div className="opening__acts">
              {unfinished === undefined ? (
                <Link className="button" to="/try">
                  Try it
                </Link>
              ) : (
                <Link className="button" to={`/try/${String(unfinished.id)}`}>
                  Continue the demo
                </Link>
              )}
              <Link className="button button--quiet" to="/tour">
                See how it works
              </Link>
            </div>
          </div>
        </div>
        {OWN_EXAMPLE && (
          <>
            <div className="opening__text">
              <div>
                <p className="opening__number">
                  {/* A screen reader gets the number at which it ends, not each one on the way. */}
                  <span ref={price} className="is-low" aria-hidden="true">
                    {formatPrice(OWN_EXAMPLE.dropped8)}
                  </span>
                  <span className="hidden">{formatPrice(OWN_EXAMPLE.dropped8)}</span>
                  <DemoBadge />
                </p>
                <h2>At $0.97 or below, your cover starts to count</h2>
                <p>
                  Anyone can check the price on the chain. If it stays low long enough, the round pays out. In our round{' '}
                  {OWN_EXAMPLE.round}, that was {formatDuration(OWN_EXAMPLE.lowFor)}, and the demo price fell to{' '}
                  {formatPrice(OWN_EXAMPLE.dropped8)}.
                </p>
              </div>
            </div>
            <div className="opening__text">
              <div>
                <p className="opening__number is-paid">
                  <span ref={money} aria-hidden="true">
                    {formatAmount(OWN_EXAMPLE.received)}
                  </span>
                  <span className="hidden">{formatAmount(OWN_EXAMPLE.received)}</span>
                </p>
                <h2>
                  We paid {formatAmount(OWN_EXAMPLE.paid)}. We received {formatAmount(OWN_EXAMPLE.received)}.
                </h2>
                <p>
                  Investors put up the money before cover starts, so the cover you get is backed when the price falls.
                  This was our own wallet in round {OWN_EXAMPLE.round}, with test money.
                </p>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
