import { expect, test } from 'vitest';

import { DROP_SECONDS } from '../lib/feed';
import { Phase, type Round } from '../lib/roundStatus';
import { frameOf } from './frame';
import { storyOf } from './story';

const T = 100_000;
/** A demo round whose price is low until `droppedUntil`. */
const round = (part: Partial<Round> = {}, droppedUntil = 0) =>
  ({
    triggerPrice8: 97_000_000n,
    phase: Phase.Active,
    triggered: false,
    sources: [{ demo: true, price8: 100_000_000n, droppedUntil }],
    ...part,
  }) as Round;
const at = (one: Round, step: number) => storyOf(one, step, T).place;

test('the coin falls only when the price is really low, whatever the step', () => {
  for (const step of [1, 2, 3]) expect(at(round(), step)).toBe('up');
  for (const step of [4, 5, 6, 7]) expect(at(round(), step)).toBe('line');
  for (const step of [3, 5, 6, 7]) expect(at(round({}, T + DROP_SECONDS), step)).toBe('net');
  expect(at(round({}, T), 6)).toBe('line');
});

test('it stays in the net after a payout, and not in a round that ended without one', () => {
  expect(at(round({ triggered: true, phase: Phase.Triggered }), 8)).toBe('net');
  expect(at(round({ triggered: true, phase: Phase.Settled }), 8)).toBe('net');
  expect(at(round({ phase: Phase.Settled }, T + 10), 8)).toBe('line');
  expect(at(round({ phase: Phase.Cancelled }, T + 10), 4)).toBe('line');
});

test('a price that is not known is not low', () => {
  const sources = [{ demo: false, price8: null }] as unknown as Round['sources'];
  expect(at(round({ sources }), 5)).toBe('line');
});

test('on a phone the coin stays inside the free part, from its highest place to the net', () => {
  for (const [width, height, room] of [
    [390, 844, { top: 380, bottom: 844 }],
    [320, 700, { top: 200, bottom: 420 }],
  ] as const) {
    const { unit, middle } = frameOf(width, height, room);
    // The top of the coin while it is up, and its bottom in the net.
    expect(middle + (0.75 - 1.25) * unit).toBeGreaterThanOrEqual(room.top - 1);
    expect(middle + (2.95 + 1.25) * unit).toBeLessThanOrEqual(room.bottom + 1);
  }
});
