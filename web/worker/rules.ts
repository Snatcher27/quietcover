// The rules of the endpoint that pays a guest wallet's network fees: who is paid, how much and how often.
import { BaseError, parseEther, RpcRequestError } from 'viem';

import { GAS_PRICE } from '../src/lib/network';

/** What a guest wallet gets. The whole demo costs it at most 0.00134 tBNB. */
export const AMOUNT = parseEther('0.0015');
/** The gas of a payment to a wallet. */
export const GAS = 21_000n;

export const DAY = 24 * 60 * 60 * 1_000;
const PER_VISITOR = 5;
const PER_DAY = 40;
/** For so long a GET is answered from what the nodes said last. */
export const STATE_LASTS = 10_000;
/** So often in a minute one visitor's POSTs may lead to questions to the nodes. The site asks again every 5 seconds at
 * the most, and only while it waits. */
export const MINUTE = 60_000;
export const PER_MINUTE = 10;

/** A payment that no block has taken after this long is sent again at a higher price. In ms, as all times here. */
export const STUCK = 60_000;
/** A payment this old that every node refuses is given up, so that the next ones can go out. */
export const GIVE_UP = 3 * STUCK;
/** With so many payments on their way, the chain stands still, and nothing new is sent. It also bounds what one request
 * asks the nodes: Cloudflare's free plan allows it 50 questions. */
export const MOST_ON_THE_WAY = 5;
/** How many guests may wait in line. */
export const LONGEST_LINE = 10;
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
  /** The address gets no second payment: it has sent transactions and is empty, or its payment failed and was replaced.
   * A new wallet may be paid. */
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
/** Why it is not ready, for the owner. It says nothing about a seed but that it is missing or too short. */
export type Why = 'no-seed' | 'short-seed' | 'failed';
export type Status = { address: string | null; ready: boolean; code: Code; why?: Why };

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

/** A price that replaces an earlier one: a node takes a second transaction with the same number for a tenth more. */
export function priceAbove(price: bigint, network: bigint): bigint {
  const more = (price * 5n) / 4n;
  return capped(network) > more ? capped(network) : more;
}

/** The price to send a payment again at: higher if it is stuck, up to the cap, and never lower. */
export function priceAgain(price: bigint, network: bigint, age: number): bigint {
  const more = age < STUCK ? price : capped(priceAbove(price, network));
  return more > price ? more : price;
}

/** BSC's own software takes no transaction to these: core/types/blacklist.go in github.com/bnb-chain/bsc. */
const REFUSED_BY_BSC = [
  '0x489a8756c18c0b8b24ec2a2b9ff3d4d447f79bec',
  '0xfd6042df3d74ce9959922fec559d7995f3933c55',
  '0xdb789eb5bdb4e559bed199b8b82ded94e1d056c9',
];
export const cannotBePaid = (address: string) => REFUSED_BY_BSC.includes(address.toLowerCase());

/** A node's refusal, which means that it has not passed the payment on. Any other error leaves that open. */
export const isRefusal = (error: unknown) =>
  /underpriced|insufficient funds|enough funds|gas price too low|less than block|nonce too (low|high)|black list/i.test(
    String(error),
  );
/** Whether the node itself answered with an error, whatever it says: not silence, a failing server or a limit on requests. */
export function isAnswer(error: unknown): boolean {
  const found = error instanceof BaseError ? error.walk((cause) => cause instanceof RpcRequestError) : null;
  if (!(found instanceof RpcRequestError)) return false;
  return found.code !== -32005 && (found.status === undefined || found.status < 300);
}
export const lacksMoney = (error: unknown) => /insufficient funds|enough funds/i.test(String(error));
/** The node has this payment already, or a block has taken one with its number. */
export const isKnown = (error: unknown) => /already known|known transaction|already imported/i.test(String(error));
export const isPast = (error: unknown) => /nonce too low/i.test(String(error));

/** When to look at the records again: soon while a payment is on its way, else when the oldest record is a day old. */
export function nextLook(now: number, onTheWay: boolean, oldest: number | null): number | undefined {
  if (onTheWay) return now + LOOK_AGAIN;
  return oldest === null ? undefined : oldest + DAY;
}
