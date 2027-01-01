// The rules of the endpoint that pays a guest wallet's network fees: who is paid, how much and how often.
import { parseEther } from 'viem';

import { GAS_PRICE } from '../src/lib/network';

/** What a guest wallet gets. The whole demo costs it at most 0.00134 tBNB. */
export const AMOUNT = parseEther('0.0015');
/** The gas of a payment to a wallet. */
export const GAS = 21_000n;

export const DAY = 24 * 60 * 60 * 1_000;
const PER_VISITOR = 3;
const PER_DAY = 40;

/** A payment that no block has taken after this long is sent again at a higher price. In ms, as all times here. */
const STUCK = 60_000;
/** How soon a payment on its way is looked at again. */
const LOOK_AGAIN = 15_000;
/** The most a unit of gas may cost us, whatever a node says: 50 times today's price. */
const HIGHEST_PRICE = 50n * GAS_PRICE;

/** The site goes by these, so they must not change. */
export type Code =
  /** Paid now or a moment ago. The money is there as soon as a block takes the transaction. */
  | 'sent'
  /** The address has money already. */
  | 'funded'
  /** The address has sent transactions and has nothing left. It gets no second payment. */
  | 'used'
  | 'limit-visitor'
  | 'limit-today'
  /** Our own wallet is empty. */
  | 'no-money'
  /** There is no usable GUEST_SEED, or the endpoint itself failed. */
  | 'not-ready'
  | 'bad-request'
  /** A payment may still be on its way: asking again for the same address never pays twice. */
  | 'chain-silent'
  /** Only from GET: a guest would be paid. */
  | 'ready';

export type Answer = { code: Code; hash?: string };
export type Status = { address: string | null; ready: boolean; code: Code };

const MIN_SEED = 40;
/** The seed without the spaces a phone may add, or nothing if it is too short. */
export function usableSeed(seed: string | undefined): string | undefined {
  const trimmed = seed?.trim() ?? '';
  return trimmed.length < MIN_SEED ? undefined : trimmed;
}

/** One visitor: an IPv4 address, or the first half of an IPv6 address, as one connection has all of the other half. */
export function visitorOf(ip: string): string {
  if (!ip.includes(':')) return ip;
  const [head = '', tail] = ip.split('::');
  const groups = head === '' ? [] : head.split(':');
  if (tail !== undefined) groups.push('0', '0', '0', '0');
  return groups
    .slice(0, 4)
    .map((group) => parseInt(group, 16).toString(16))
    .join(':');
}

/** The limit that stands in the way, given the payments of the last day. */
export function limitReached(ofVisitor: number, inAll: number): Code | undefined {
  if (ofVisitor >= PER_VISITOR) return 'limit-visitor';
  return inAll >= PER_DAY ? 'limit-today' : undefined;
}

const capped = (price: bigint) => (price > HIGHEST_PRICE ? HIGHEST_PRICE : price);

export const priceFor = (network: bigint) => capped(network > GAS_PRICE ? network : GAS_PRICE);

/** The price to send a payment again at: higher if it is stuck, as a node takes a second one only for a tenth more. */
export function priceAgain(price: bigint, network: bigint, age: number): bigint {
  if (age < STUCK) return price;
  const more = (price * 5n) / 4n;
  return capped(network > more ? network : more);
}

/** A node's refusal, which means that it has not passed the payment on. Any other error leaves that open. */
export const isRefusal = (error: unknown) =>
  /underpriced|insufficient funds|enough funds|gas price too low|less than block|nonce too (low|high)/i.test(
    String(error),
  );
export const lacksMoney = (error: unknown) => /insufficient funds|enough funds/i.test(String(error));
/** The node has this payment already, or a block has taken one with its number. */
export const isKnown = (error: unknown) => /already known|known transaction|already imported/i.test(String(error));
export const isPast = (error: unknown) => /nonce too low/i.test(String(error));

/** When to look at the records again: soon while a payment is on its way, else when the oldest record is a day old. */
export function nextLook(now: number, onTheWay: boolean, oldest: number | null): number | undefined {
  if (onTheWay) return now + LOOK_AGAIN;
  return oldest === null ? undefined : oldest + DAY;
}
