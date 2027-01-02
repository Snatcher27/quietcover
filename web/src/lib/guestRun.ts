// What a guest has pressed. The three presses cover the eight steps of the demo, and which step is due is still said by
// demo.ts alone. A press is kept for an hour, so that the work goes on after a reload.
import { useCallback, useState } from 'react';

import { elsewhere } from './guest';

export const PARTS = 3;
export type Part = 1 | 2 | 3;
export const partOf = (number: number): Part => (number <= 4 ? 1 : number <= 7 ? 2 : 3);

/** How much protection a guest buys who changes nothing. */
export const USUAL = '1000';

export interface Press {
  part: Part;
  /** By this device's clock, in milliseconds. */
  at: number;
  round: number;
  /** What the guest buys. Only whether it is the usual amount is kept, so after a reload it may be unknown: `null`. */
  amount: string | null;
}

/** Whether the demo goes on by itself with step `number` of `round`, or waits for a press. */
export function goesOn(press: Press | null, number: number, round: number): boolean {
  // There is nothing left to decide, and the timer does not wait.
  if (number === 4 || number === 6 || number === 7) return true;
  if (press?.part !== partOf(number)) return false;
  return press.part === 1 ? press.amount !== null : press.round === round;
}

const KEY = 'quietcover:guest:press';
const LASTS = 3_600_000;

export const toStored = ({ amount, ...rest }: Press) => JSON.stringify({ ...rest, isUsual: amount === USUAL });

export function parsePress(text: string | null, now: number): Press | null {
  try {
    const { part, at, round, isUsual } = JSON.parse(text ?? 'null') as Partial<Press> & { isUsual?: boolean };
    if (part !== 1 && part !== 2 && part !== 3) return null;
    if (typeof at !== 'number' || typeof round !== 'number' || now - at > LASTS) return null;
    return { part, at, round, amount: isUsual ? USUAL : null };
  } catch {
    return null;
  }
}

/** Without storage, the guest wallet is gone after a reload as well, so there is nothing to go on with. */
function stored<T>(access: () => T): T | null {
  try {
    return access();
  } catch {
    return null;
  }
}

/** A press counts for the guest wallet that was there, or that it made, and not for one that another tab has taken since. */
export function usePress() {
  const [last, set] = useState(() => ({
    press: parsePress(
      stored(() => localStorage.getItem(KEY)),
      Date.now(),
    ),
    when: elsewhere.count,
  }));
  const press = last.when === elsewhere.count ? last.press : null;
  const [isFresh, setFresh] = useState(false);
  const setPress = useCallback((next: Press | null) => {
    set({ press: next, when: elsewhere.count });
    setFresh(true);
    stored(() => {
      if (next) localStorage.setItem(KEY, toStored(next));
      else localStorage.removeItem(KEY);
    });
  }, []);
  return { press, setPress, isFresh };
}
