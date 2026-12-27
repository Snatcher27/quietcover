import { HttpRequestError, UserRejectedRequestError } from 'viem';
import { expect, test } from 'vitest';

import { isRefusal, walletProblem } from './wallet';

test('walletProblem names the cause in plain words', () => {
  expect(walletProblem(new UserRejectedRequestError(new Error('x')))).toBe('You declined the request in your wallet.');
  expect(walletProblem({ code: 4001 })).toBe('You declined the request in your wallet.');
  expect(walletProblem(new Error('wrapped', { cause: { code: -32002 } }))).toBe(
    'Your wallet already has a request waiting. Open it to answer.',
  );
  expect(walletProblem(new Error('0xdeadbeef internal'))).toBe('Your wallet could not do that.');
  expect(walletProblem(new Error('x', { cause: new Error('insufficient funds for gas * price + value') }))).toBe(
    'This wallet does not have enough tBNB for the network fee.',
  );
  expect(walletProblem(new HttpRequestError({ url: 'https://node.example' }))).toBe('BNB testnet did not answer.');
});

test('a refusal is told apart from an error', () => {
  expect(isRefusal(new Error('x', { cause: new UserRejectedRequestError(new Error('y')) }))).toBe(true);
  expect(isRefusal(new Error('MetaMask Tx Signature: User denied transaction signature.'))).toBe(true);
  expect(isRefusal(new Error('x', { cause: { code: -32002 } }))).toBe(false);
});
