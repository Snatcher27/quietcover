// Who joined which round up to a certain block, copied from the contract's public log by scripts/joins.ts. It spares
// the page a search through weeks of blocks. What the contract stores for each wallet is read live all the same.
import { ADDRESSES } from './config';
import type { Join } from './findJoins';
import record from './recordedJoins.json';

const { quietCover, upTo, rounds } = record as {
  quietCover: string;
  upTo: number;
  rounds: Partial<Record<string, readonly Join[]>>;
};
const isCurrent = quietCover === ADDRESSES.quietCover;

/** The first block that may hold joins that are not recorded. */
export const NOT_RECORDED_FROM = isCurrent ? upTo + 1 : 0;

/** May be fewer than have joined by now. */
export const recordedJoins = (id: number): readonly Join[] => (isCurrent ? (rounds[String(id)] ?? []) : []);
