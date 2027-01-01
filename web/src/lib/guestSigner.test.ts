import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { keccak256, parseTransaction, recoverTransactionAddress, verifyTypedData, type Hex } from 'viem';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';

import { AMOUNT } from '../../worker/rules';
import { DEMO_COSTS } from './demo';
import { feesFor } from './walletState';

const kept = new Map<string, string>();
let isShut = false;
const access = <T>(act: () => T) => {
  if (isShut) throw new DOMException('The operation is insecure.', 'SecurityError');
  return act();
};
vi.stubGlobal('localStorage', {
  getItem: (key: string) => access(() => kept.get(key) ?? null),
  setItem: (key: string, value: string) => access(() => kept.set(key, value)),
  removeItem: (key: string) => access(() => kept.delete(key)),
});

vi.stubGlobal('addEventListener', () => undefined);

/** What each of two nodes says to a transaction: takes it, answers with this error, or takes it and then hangs up. */
type Say = 'ok' | 'hang up' | (string & {});
const nodes: { count: number | 'down'; say: Say; got: Hex[] }[] = [
  { count: 0, say: 'ok', got: [] },
  { count: 0, say: 'ok', got: [] },
];
const { urls } = vi.hoisted(() => ({ urls: [] as string[] }));
/** Two more demo prices with a helper each, as `demo-pairs` in scripts/deploy.ts records them. */
const PAIRS = vi.hoisted(() => ['11', '33'].map((a) => ({ feed: `0x${a.repeat(20)}`, helper: `0x${a.repeat(19)}22` })));
vi.mock('./network', async (original) => {
  const real = await original<typeof import('./network')>();
  return { ...real, RPC_URLS: urls, DEPLOYMENT: { ...real.DEPLOYMENT, demoPairs: PAIRS } };
});

let servers: Server[];
beforeAll(async () => {
  servers = nodes.map((node) =>
    createServer((request, response) => {
      let text = '';
      request.on('data', (part: Buffer) => (text += part.toString()));
      request.on('end', () => {
        const { id, method, params } = JSON.parse(text) as { id: number; method: string; params: [Hex, string?] };
        const answer = (part: object) => response.end(JSON.stringify({ jsonrpc: '2.0', id, ...part }));
        if (method === 'eth_getTransactionCount') {
          if (node.count === 'down') response.destroy();
          // One that only waits for a block may be lost, and then the next one must be able to take its number.
          else answer({ result: `0x${(node.count + (params[1] === 'latest' ? 0 : 1)).toString(16)}` });
          return;
        }
        node.got.push(params[0]);
        if (node.say === 'hang up') response.destroy();
        else if (node.say === 'ok') answer({ result: keccak256(params[0]) });
        else answer({ error: { code: -32000, message: node.say } });
      });
    }),
  );
  for (const server of servers) {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    urls.push(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}`);
  }
});
afterAll(() => {
  servers.forEach((server) => server.close());
});

async function open() {
  vi.resetModules();
  const { guestProvider, GUEST_KEY, hasGuest } = await import('./guest');
  const { ADDRESSES, CHAIN, DEMO_HELPER, GAS, GAS_PRICE } = await import('./config');
  const signer = await import('./guestSigner');
  const { isSurelyUnsent } = await import('./wallet');
  const { FHE_CHAIN } = await import('./zamaNetwork');
  const ask = (method: string, ...params: unknown[]) => guestProvider.request({ method, params });
  return {
    ...{
      ask,
      signer,
      guestProvider,
      GUEST_KEY,
      hasGuest,
      ADDRESSES,
      CHAIN,
      DEMO_HELPER,
      GAS,
      GAS_PRICE,
      isSurelyUnsent,
      FHE_CHAIN,
    },
    connect: async () => ((await ask('eth_requestAccounts')) as [Hex])[0],
  };
}
beforeEach(() => {
  kept.clear();
  isShut = false;
  for (const node of nodes) Object.assign(node, { count: 0, say: 'ok', got: [] });
});

const gas = '0x7a120';
const OTHER = '0x000000000000000000000000000000000000dEaD';

test('there is no wallet until someone asks for one, and then it is the same after a reload', async () => {
  const first = await open();
  expect(first.hasGuest()).toBe(false);
  expect(await first.ask('eth_accounts')).toEqual([]);
  const address = await first.connect();
  expect(await first.ask('eth_accounts')).toEqual([address]);
  expect(first.hasGuest()).toBe(true);
  const second = await open();
  expect(await second.ask('eth_accounts')).toEqual([address]);
  expect(await second.connect()).toBe(address);
});

test('without storage, the wallet lives until the page closes, and this can be told', async () => {
  isShut = true;
  const first = await open();
  const address = await first.connect();
  expect(await first.ask('eth_accounts')).toEqual([address]);
  expect(first.signer.isKept()).toBe(false);
  expect(await (await open()).ask('eth_accounts')).toEqual([]);
  isShut = false;
  const { connect, signer } = await open();
  await connect();
  expect(signer.isKept()).toBe(true);
});

test('a new guest wallet takes the place of the old one, and whoever listens hears of it', async () => {
  const { connect, signer, guestProvider, ask } = await open();
  const old = await connect();
  const heard = vi.fn();
  guestProvider.on('accountsChanged', heard);
  signer.renewGuest();
  const [now] = (await ask('eth_accounts')) as [Hex];
  expect(now).not.toBe(old);
  expect(heard).toHaveBeenCalledExactlyOnceWith([now]);
});

test('it signs a call of one of our contracts, and says nothing of its key to a node', async () => {
  const { connect, ask, ADDRESSES, CHAIN, GUEST_KEY } = await open();
  const from = await connect();
  nodes[1]!.count = 4;
  const hash = await ask('eth_sendTransaction', {
    from,
    to: ADDRESSES.token,
    data: '0x1234',
    gas,
    gasPrice: '0x5f5e100',
  });
  const [raw] = nodes[0]!.got as [`0x${string}`];
  expect(hash).toBe(keccak256(raw));
  const signed = parseTransaction(raw);
  // The number is that of the node that knows the most.
  expect(signed).toMatchObject({
    chainId: CHAIN.id,
    nonce: 4,
    gas: 500_000n,
    gasPrice: 100_000_000n,
    data: '0x1234',
  });
  expect(signed.to?.toLowerCase()).toBe(ADDRESSES.token.toLowerCase());
  expect(signed.value ?? 0n).toBe(0n);
  expect(await recoverTransactionAddress({ serializedTransaction: raw as never })).toBe(from);
  expect(kept.get(GUEST_KEY)).toMatch(/^0x[0-9a-f]{64}$/);
  expect(raw).not.toContain(kept.get(GUEST_KEY)!.slice(2));
});

test('it signs for every demo price and helper of the deployment', async () => {
  const { connect, ask } = await open();
  const from = await connect();
  for (const to of PAIRS.flatMap(({ feed, helper }) => [feed, helper])) {
    await ask('eth_sendTransaction', { from, to, data: '0x1234', gas });
    expect(parseTransaction(nodes[0]!.got.at(-1)!).to?.toLowerCase()).toBe(to);
  }
});

test('it refuses everything else, and nothing of it reaches a node', async () => {
  const { connect, ask, ADDRESSES, DEMO_HELPER, CHAIN, GAS, GAS_PRICE, isSurelyUnsent } = await open();
  const from = await connect();
  const good = { from, to: DEMO_HELPER, data: '0x1234', gas };
  const most = Object.values(GAS).reduce((a, b) => (a > b ? a : b));
  const refused: Record<string, object> = {
    'another address': { ...good, to: OTHER },
    'the price source, which the demo never calls': { ...good, to: ADDRESSES.chainlinkSource },
    'no address': { from, data: '0x1234', gas },
    'some value': { ...good, value: '0x1' },
    'another chain': { ...good, chainId: '0x38' },
    'another wallet': { ...good, from: OTHER },
    'no gas limit': { ...good, gas: undefined },
    'too high a gas limit': { ...good, gas: `0x${(most + 1n).toString(16)}` },
    'too high a gas price': { ...good, gasPrice: `0x${(GAS_PRICE * 50n).toString(16)}` },
    'an authorization': { ...good, authorizationList: [{}] },
  };
  for (const [what, transaction] of Object.entries(refused)) {
    const error: unknown = await ask('eth_sendTransaction', transaction).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error, what).toBeInstanceOf(Error);
    expect(isSurelyUnsent(error), what).toBe(true);
  }
  for (const method of ['eth_sign', 'personal_sign', 'eth_signTransaction', 'eth_signTypedData', 'wallet_sendCalls']) {
    await expect(ask(method, from, '0x1234'), method).rejects.toThrow();
  }
  await expect(ask('wallet_switchEthereumChain', { chainId: '0x1' })).rejects.toThrow();
  expect(await ask('wallet_switchEthereumChain', { chainId: `0x${CHAIN.id.toString(16)}` })).toBeNull();
  expect(nodes.flatMap(({ got }) => got)).toEqual([]);
  // The limits leave room for what is meant.
  await ask('eth_sendTransaction', { ...good, value: '0x0', chainId: `0x${CHAIN.id.toString(16)}` });
  expect(nodes[0]!.got).toHaveLength(1);
});

test('the highest gas price leaves room above today’s, and the whole demo at it fits what a guest gets', async () => {
  const { GAS_PRICE, MOST_GAS_PRICE } = await import('./network');
  expect(MOST_GAS_PRICE).toBeGreaterThan(GAS_PRICE);
  expect(feesFor(DEMO_COSTS, MOST_GAS_PRICE)).toBeLessThanOrEqual(AMOUNT);
  const { connect, ask, DEMO_HELPER } = await open();
  const good = { from: await connect(), to: DEMO_HELPER, data: '0x1234', gas };
  await ask('eth_sendTransaction', { ...good, gasPrice: `0x${MOST_GAS_PRICE.toString(16)}` });
  expect(nodes[0]!.got).toHaveLength(1);
  const more = ask('eth_sendTransaction', { ...good, gasPrice: `0x${(MOST_GAS_PRICE + 1n).toString(16)}` });
  await expect(more).rejects.toThrow();
  expect(nodes[0]!.got).toHaveLength(1);
});

test('it signs Zama’s request to open one’s own numbers, and no other typed data', async () => {
  const { connect, ask, ADDRESSES, FHE_CHAIN } = await open();
  const from = await connect();
  const data = {
    domain: {
      name: 'Decryption',
      version: '1',
      chainId: FHE_CHAIN.id,
      verifyingContract: FHE_CHAIN.verifyingContractAddressDecryption,
    },
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
      UserDecryptRequestVerification: [
        { name: 'publicKey', type: 'bytes' },
        { name: 'contractAddresses', type: 'address[]' },
        { name: 'startTimestamp', type: 'uint256' },
        { name: 'durationDays', type: 'uint256' },
        { name: 'extraData', type: 'bytes' },
      ],
    },
    primaryType: 'UserDecryptRequestVerification',
    message: {
      publicKey: '0x1234',
      contractAddresses: [ADDRESSES.token, ADDRESSES.quietCover],
      startTimestamp: '1',
      durationDays: '1',
      extraData: '0x00',
    },
  };
  const sign = (part: object, who: string = from) =>
    ask('eth_signTypedData_v4', who, JSON.stringify({ ...data, ...part })) as Promise<Hex>;
  const signature = await sign({});
  const signed = JSON.parse(JSON.stringify({ ...data, address: from, signature })) as never;
  expect(await verifyTypedData(signed)).toBe(true);
  await expect(sign({}, OTHER)).rejects.toThrow();
  const { domain, message, types } = data;
  for (const other of [
    { domain: { ...domain, name: 'Permit' } },
    { domain: { ...domain, chainId: 56 } },
    { domain: { ...domain, verifyingContract: OTHER } },
    { message: { ...message, contractAddresses: [ADDRESSES.token, OTHER] } },
    { message: { ...message, contractAddresses: [] } },
    { primaryType: 'EIP712Domain' },
    { primaryType: 'Permit', types: { ...types, Permit: types.UserDecryptRequestVerification } },
  ]) {
    await expect(sign(other), JSON.stringify(other)).rejects.toThrow();
  }
});

test('a transaction that a node may have taken is never an error: its hash comes back, to be looked for', async () => {
  const { connect, ask, DEMO_HELPER } = await open();
  const from = await connect();
  const send = () => ask('eth_sendTransaction', { from, to: DEMO_HELPER, data: '0x1234', gas });
  for (const [first, second] of [
    ['hang up', 'hang up'],
    ['hang up', 'nonce too low'],
    ['already known', 'hang up'],
    ['something is wrong', 'ok'],
  ]) {
    Object.assign(nodes[0]!, { say: first, got: [] });
    Object.assign(nodes[1]!, { say: second, got: [] });
    expect(await send(), `${String(first)}, ${String(second)}`).toBe(keccak256(nodes[0]!.got[0]!));
  }
});

test('what no node took is offered again as it is, so that it can count only once', async () => {
  const { connect, ask, DEMO_HELPER } = await open();
  const from = await connect();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true, advanceTimeDelta: 50 });
  try {
    for (const node of nodes) node.say = 'hang up';
    await ask('eth_sendTransaction', { from, to: DEMO_HELPER, data: '0x1234', gas });
    nodes[1]!.say = 'ok';
    await vi.advanceTimersByTimeAsync(4_100);
    await vi.waitFor(() => {
      expect(nodes[1]!.got).toHaveLength(2);
    });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(nodes[1]!.got).toHaveLength(2);
    expect(new Set(nodes.flatMap(({ got }) => got)).size).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

test('what every node refused is surely not sent, and neither is anything while no node answers', async () => {
  const { connect, ask, DEMO_HELPER, isSurelyUnsent } = await open();
  const from = await connect();
  const fail = () =>
    ask('eth_sendTransaction', { from, to: DEMO_HELPER, data: '0x1234', gas }).then(
      () => null,
      (reason: unknown) => reason,
    );
  for (const node of nodes) node.say = 'nonce too low';
  expect(isSurelyUnsent(await fail())).toBe(true);
  for (const node of nodes) Object.assign(node, { count: 'down', got: [] });
  expect(isSurelyUnsent(await fail())).toBe(true);
  expect(nodes.flatMap(({ got }) => got)).toEqual([]);
});
