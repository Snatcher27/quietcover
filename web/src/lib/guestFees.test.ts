import { afterEach, expect, test, vi } from 'vitest';

import { askForFees, askStatus, isPassing } from './guestFees';

const ADDRESS = '0x000000000000000000000000000000000000dEaD';
const answers = (body: string, status = 200) => {
  const ask = vi.fn(() => Promise.resolve(new Response(body, { status })));
  vi.stubGlobal('fetch', ask);
  return ask;
};
afterEach(() => {
  vi.unstubAllGlobals();
});

test('it sends the address and nothing else, and returns the code', async () => {
  const ask = answers('{"code":"sent","hash":"0x1"}');
  expect(await askForFees(ADDRESS)).toBe('sent');
  const [url, { method, body }] = ask.mock.calls[0] as unknown as [string, RequestInit];
  expect([url, method, body]).toEqual(['/api/guest', 'POST', `{"address":"${ADDRESS}"}`]);
  for (const code of ['limit-visitor', 'limit-today', 'no-money', 'not-ready', 'chain-silent', 'used']) {
    answers(JSON.stringify({ code }), 503);
    expect(await askForFees(ADDRESS)).toBe(code);
  }
  answers('{"address":null,"ready":false,"code":"no-money"}');
  expect(await askStatus()).toBe('no-money');
});

test('a host without the endpoint is one without guest mode, and no answer is its own case', async () => {
  for (const [body, status] of [
    ['<!doctype html>', 200],
    ['', 404],
    ['{}', 200],
    ['{"code":"something new"}', 200],
  ] as const) {
    answers(body, status);
    expect(await askStatus(), `${String(status)} ${body}`).toBe('not-ready');
  }
  answers('<html>error 1101</html>', 500);
  expect(await askForFees(ADDRESS)).toBe('silent');
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
  expect(await askForFees(ADDRESS)).toBe('silent');
  expect(await askStatus()).toBe('silent');
});

test('only what may pass soon is asked again by itself', () => {
  expect(isPassing('silent') && isPassing('chain-silent')).toBe(true);
  for (const code of ['limit-visitor', 'limit-today', 'not-ready', 'used', 'no-money'] as const)
    expect(isPassing(code)).toBe(false);
});
