import { UserRejectedRequestError } from 'viem';
import { expect, test } from 'vitest';

import { walletProblem } from './wallet';

test('walletProblem names the cause in plain words', () => {
  expect(walletProblem(new UserRejectedRequestError(new Error('x')))).toBe('You declined the request in your wallet.');
  expect(walletProblem({ code: 4001 })).toBe('You declined the request in your wallet.');
  expect(walletProblem(new Error('wrapped', { cause: { code: -32002 } }))).toBe(
    'Your wallet already has a request waiting. Open it to answer.',
  );
  expect(walletProblem(new Error('0xdeadbeef internal'))).toBe('Your wallet could not do that.');
});
