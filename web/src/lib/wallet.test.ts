import { HttpRequestError, UserRejectedRequestError } from 'viem';
import { expect, test } from 'vitest';

import { isRefusal, isSurelyUnsent, walletProblem } from './wallet';

test('walletProblem names the cause in plain words', () => {
  expect(walletProblem(new UserRejectedRequestError(new Error('x')))).toBe('You declined the request in your wallet.');
  expect(walletProblem({ code: 4001 })).toBe('You declined the request in your wallet.');
  expect(walletProblem(new Error('wrapped', { cause: { code: -32002 } }))).toBe(
    'Your wallet already has a request waiting. Open it to answer.',
  );
  expect(walletProblem(new Error('0xdeadbeef internal'))).toBe('Your wallet reported an error.');
  expect(walletProblem(new Error('x', { cause: new Error('insufficient funds for gas * price + value') }))).toBe(
    'This wallet does not have enough tBNB for the network fee.',
  );
  expect(walletProblem(new HttpRequestError({ url: 'https://node.example' }))).toBe('BNB testnet did not answer.');
  expect(
    walletProblem(new Error('x', { cause: new Error('The guest wallet does not sign this: too high a gas price') })),
  ).toBe('The network’s fees are higher than a guest wallet pays. Wait until they are lower.');
});

test('a refusal is told apart from an error', () => {
  expect(isRefusal(new Error('x', { cause: new UserRejectedRequestError(new Error('y')) }))).toBe(true);
  expect(isRefusal(new Error('MetaMask Tx Signature: User denied transaction signature.'))).toBe(true);
  expect(isRefusal(new Error('x', { cause: { code: -32002 } }))).toBe(false);
});

test('only errors that come before sending count as surely not sent', () => {
  expect(isSurelyUnsent({ code: 4001 })).toBe(true);
  expect(isSurelyUnsent(new Error('x', { cause: { code: -32002 } }))).toBe(true);
  expect(isSurelyUnsent(new Error('x', { cause: new Error('insufficient funds for gas') }))).toBe(true);
  expect(isSurelyUnsent({ code: -32603, message: 'Internal error' })).toBe(false);
  expect(isSurelyUnsent(new HttpRequestError({ url: 'https://node.example' }))).toBe(false);
});
