import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { nextAction, PHASE, type RoundState, type SourcePrice } from '../scripts/keeper.ts';

const CUTOFF = 1_000;
const EXPIRY = 5_000;
const TRIGGER = 97_000_000n;
const HIGH = 100_000_000n;
const LOW = 90_000_000n;

const round = (phase: number, change: Partial<RoundState> = {}): RoundState => ({
  phase,
  cutoff: CUTOFF,
  expiry: EXPIRY,
  lowFor: 600,
  maxGap: 300,
  triggerPrice8: TRIGGER,
  participants: 6,
  maxParticipants: 7,
  closeWhenFull: false,
  lowSince: 0,
  lastReading: 0,
  ...change,
});

/** One source whose price was published at `updatedAt` and may be 100 seconds old. */
const price = (price8: bigint, updatedAt: number): SourcePrice[] => [{ price8, updatedAt, maxAge: 100 }];

void describe('nextAction', () => {
  const times = [1, CUTOFF - 1, CUTOFF, EXPIRY - 1, EXPIRY, EXPIRY + 30 * 24 * 3600];

  /** What each phase calls for at each of `times`, with a fresh high price and no reading yet. */
  const table: [keyof typeof PHASE, (string | null)[]][] = [
    ['joining', [null, null, 'close', 'close', 'close', 'close']],
    ['closing', ['finish', 'finish', 'finish', 'finish', 'finish', 'finish']],
    ['active', ['observe', 'observe', 'observe', 'observe', 'settle', 'settle']],
    ['triggered', ['settle', 'settle', 'settle', 'settle', 'settle', 'settle']],
    ['cancelled', [null, null, null, null, null, null]],
    ['settled', [null, null, null, null, null, null]],
  ];
  for (const [name, expected] of table) {
    void it(`follows cutoff and expiry in a ${name} round`, () => {
      assert.deepEqual(
        times.map((now) => nextAction(round(PHASE[name]), now, price(HIGH, now))),
        expected,
      );
    });
  }

  const now = 2_000;
  const active = (change: Partial<RoundState>) => round(PHASE.active, change);

  void it('closes a full round at once, but only if its terms say so', () => {
    const joining = (change: Partial<RoundState>) =>
      nextAction(round(PHASE.joining, change), CUTOFF - 1, price(HIGH, CUTOFF - 1));
    assert.equal(joining({ closeWhenFull: true, participants: 7 }), 'close');
    assert.equal(joining({ closeWhenFull: true, participants: 6 }), null);
    assert.equal(joining({ closeWhenFull: false, participants: 7 }), null);
  });

  void it('can leave out the readings the contract does not need', () => {
    const frugal = (change: Partial<RoundState>, price8: bigint) =>
      nextAction(active(change), now, price(price8, now), { idleReadings: false });
    // A high price and no timer running: nothing a reading would change.
    assert.equal(frugal({}, HIGH), null);
    assert.equal(frugal({ lastReading: now - 4_000 }, HIGH), null);
    // Low, or a timer to clear, is read as usual.
    assert.equal(frugal({}, LOW), 'observe');
    assert.equal(frugal({ lastReading: now - 1, lowSince: now - 100 }, HIGH), 'observe');
    assert.equal(frugal({ lastReading: now - 150, lowSince: now - 300 }, LOW), 'observe');
  });

  void it('reads again once half the allowed gap has passed', () => {
    const state = active({ lastReading: now - 149 });
    assert.equal(nextAction(state, now, price(HIGH, now)), null);
    assert.equal(nextAction(state, now + 1, price(HIGH, now)), 'observe');
  });

  void it('reads at once when the price turns low, to start the timer', () => {
    assert.equal(nextAction(active({ lastReading: now - 1 }), now, price(TRIGGER, now)), 'observe');
  });

  void it('reads at once when the price recovers, to clear the timer', () => {
    const state = active({ lastReading: now - 1, lowSince: now - 100 });
    assert.equal(nextAction(state, now, price(TRIGGER + 1n, now)), 'observe');
  });

  void it('reads as soon as the price has been low for the required time', () => {
    const state = active({ lastReading: now - 10, lowSince: now - 599 });
    assert.equal(nextAction(state, now, price(LOW, now)), null);
    assert.equal(nextAction(state, now + 1, price(LOW, now)), 'observe');
  });

  void it('counts a price as low only if every source is', () => {
    const state = active({ lastReading: now - 1 });
    assert.equal(nextAction(state, now, [...price(LOW, now), ...price(HIGH, now)]), null);
    assert.equal(nextAction(state, now, [...price(LOW, now), ...price(LOW, now)]), 'observe');
  });

  void it('does not read a price the contract would refuse', () => {
    const refused = [[], price(0n, now), price(HIGH, 0), price(HIGH, now - 101), price(HIGH, now + 61)];
    for (const sources of refused) assert.equal(nextAction(active({}), now, sources), null);
    for (const at of [now - 100, now + 60]) assert.equal(nextAction(active({}), now, price(HIGH, at)), 'observe');
    assert.equal(nextAction(active({}), EXPIRY, []), 'settle');
  });
});
