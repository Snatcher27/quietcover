import { expect, test } from 'vitest';

import { GAS_PRICE } from '../src/lib/network';
import {
  AMOUNT,
  DAY,
  GAS,
  isRefusal,
  limitReached,
  nextLook,
  priceAgain,
  priceFor,
  usableSeed,
  visitorOf,
} from './rules';

test('a seed needs 40 characters, not counting spaces around it', () => {
  expect(usableSeed(undefined)).toBeUndefined();
  expect(usableSeed(` ${'x'.repeat(39)}\n`)).toBeUndefined();
  expect(usableSeed(` ${'x'.repeat(40)}\n`)).toBe('x'.repeat(40));
});

test('a visitor is an IPv4 address or the network half of an IPv6 address', () => {
  expect(visitorOf('203.0.113.7')).toBe('203.0.113.7');
  const home = visitorOf('2001:db8:1:2:aaaa:bbbb:cccc:dddd');
  expect(visitorOf('2001:0DB8:0001:0002::9')).toBe(home);
  expect(visitorOf('2001:db8:1:3::9')).not.toBe(home);
  expect(visitorOf('2001:db8::1')).toBe(visitorOf('2001:db8:0:0:5::'));
  expect(visitorOf('::1')).toBe('0:0:0:0');
});

test('3 payments a day for one visitor, 40 in all', () => {
  expect(limitReached(2, 39)).toBeUndefined();
  expect(limitReached(3, 39)).toBe('limit-visitor');
  expect(limitReached(0, 40)).toBe('limit-today');
});

test('the price follows the network, but never above 50 times the usual one', () => {
  expect(priceFor(1n)).toBe(GAS_PRICE);
  expect(priceFor(3n * GAS_PRICE)).toBe(3n * GAS_PRICE);
  expect(priceFor(1_000n * GAS_PRICE)).toBe(50n * GAS_PRICE);
  expect(AMOUNT + GAS * priceFor(GAS_PRICE)).toBe(1_502_100_000_000_000n);
});

test('a stuck payment is offered at a quarter more, or at the price of the network', () => {
  expect(priceAgain(100n, 500n, 59_999)).toBe(100n);
  expect(priceAgain(100n, 50n, 60_000)).toBe(125n);
  expect(priceAgain(100n, 500n, 60_000)).toBe(500n);
  expect(priceAgain(50n * GAS_PRICE, GAS_PRICE, DAY)).toBe(50n * GAS_PRICE);
});

test('only a clear refusal counts as surely not sent', () => {
  expect(isRefusal(new Error('transaction underpriced'))).toBe(true);
  expect(isRefusal(new Error('insufficient funds for gas * price + value'))).toBe(true);
  expect(isRefusal(new Error('The request took too long to respond.'))).toBe(false);
  expect(isRefusal(new Error('Internal error'))).toBe(false);
});

test('records are looked at soon while a payment is on its way, and otherwise when one is a day old', () => {
  expect(nextLook(1_000, true, 5)).toBe(16_000);
  expect(nextLook(1_000, false, 5)).toBe(DAY + 5);
  expect(nextLook(1_000, false, null)).toBeUndefined();
});
