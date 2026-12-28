// The demo price that anyone can lower for a short time. It follows its own clock, so between two reads its price
// is known.
import type { PriceSource } from './roundStatus';

/** Constants of contracts/prices/PublicDemoFeed.sol. */
export const DROP_SECONDS = 600;
export const REST_SECONDS = 120;
export const DROPPED_PRICE = 90_000_000n;
export const NORMAL_PRICE = 100_000_000n;

export const priceAt = ({ price8, droppedUntil }: PriceSource, time: number): bigint | null =>
  droppedUntil === undefined ? price8 : time < droppedUntil ? DROPPED_PRICE : NORMAL_PRICE;
