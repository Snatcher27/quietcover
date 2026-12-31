// What the picture shows at each point of a round. It says only what is really so: the coin is in the net while the
// price is low, or once the payout has opened.
import { priceAt } from '../lib/feed';
import { Phase, type Round } from '../lib/roundStatus';

/** `up`: nothing has happened. `line`: about to fall. `net`: caught. `back`: up again, with the money collected. */
export type Place = 'up' | 'line' | 'net' | 'back';

export interface Story {
  place: Place;
  /** The same as a number: 0 is up, the coin crosses the line at about 1, and lies in the net from 1.4 on. */
  at: number;
}

export const UP: Story = { place: 'up', at: 0 };
export const LINE: Story = { place: 'line', at: 0.4 };
export const NET: Story = { place: 'net', at: 1.45 };
export const BACK: Story = { place: 'back', at: 0 };

/** Whether any price of the round is at or below its line right now. */
export const isLow = ({ sources, triggerPrice8 }: Round, now: number) =>
  sources.some((source) => (priceAt(source, now) ?? triggerPrice8 + 1n) <= triggerPrice8);

/** For someone at `step` of the guided demo, before collecting. */
export function storyOf(round: Round, step: number, now: number): Story {
  if (round.triggered || round.phase === Phase.Triggered) return NET;
  const isOver = round.phase === Phase.Cancelled || round.phase === Phase.Settled;
  if (!isOver && isLow(round, now)) return NET;
  return step <= 3 ? UP : LINE;
}
