// How much the picture does on a device that cannot keep up.

/** 0 all of it, 1 fewer cords, 2 also fewer frames, 3 no motion of its own. */
export type Thrift = 0 | 1 | 2 | 3;

/**
 * In milliseconds: slower than this from one frame to the next is too slow. A phone that saves its battery shows 30
 * frames a second, however fast it is, so those 33 ms are not a sign of a slow one.
 */
const TOO_SLOW = 42;
/** At 2, when frames are left out on purpose. */
const TOO_SLOW_STILL = 80;

const FRAMES = 30;
/** The first few also prepare the drawing. */
const WARM_UP = 6;

/** What to do after the frames timed so far. `null`: more of them are needed. */
export function nextThrift(timed: readonly number[], thrift: Thrift): Thrift | null {
  if (timed.length < FRAMES) return null;
  const counted = timed.slice(WARM_UP);
  const mean = counted.reduce((sum, one) => sum + one, 0) / counted.length;
  if (thrift === 3 || mean <= (thrift === 2 ? TOO_SLOW_STILL : TOO_SLOW)) return thrift;
  return (thrift + 1) as Thrift;
}
