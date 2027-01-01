// The whole endpoint, in Cloudflare's own runtime on this computer, with a Hardhat node that says it is chain 97.
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createTestClient, http, parseEther, publicActions, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createTestHarness, experimental_readRawConfig, type TestHarness } from 'wrangler';

import type { Answer, Status } from './rules';

const web = fileURLToPath(new URL('..', import.meta.url));
const SEED = 'only for the tests, and long enough for a seed';
const AMOUNT = parseEther('0.0015');
const IP = '203.0.113.7';

/** What each of the two nodes does with transactions. Both pass everything else on to the same chain. */
type Sending = 'works' | 'loses the answer' | 'is down' | 'refuses';
let sending: [Sending, Sending] = ['works', 'works'];
/** What every question is answered with, if anything. */
let nodeDown = false;
let chainId: Hex | undefined;
const asked: string[] = [];

let hardhat: ChildProcess;
let node: Server;
let site: TestHarness;
let chain: ReturnType<typeof connect>;
let port: number;

const connect = (url: string) =>
  createTestClient({ mode: 'hardhat', transport: http(url, { retryCount: 0 }) }).extend(publicActions);

/** Starts a Hardhat node and returns its address. */
const startChain = () =>
  new Promise<string>((resolve, reject) => {
    const cli = 'node_modules/hardhat/dist/src/cli.js';
    const args = [cli, 'node', '--network', 'hardhatMainnet', '--chain-id', '97', '--hostname', '127.0.0.1'];
    hardhat = spawn(process.execPath, [...args, '--port', '8547'], { cwd: `${web}/..`, stdio: 'pipe' });
    let output = '';
    const listen = (chunk: Buffer) => {
      output += String(chunk);
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(output)?.[0];
      if (url) resolve(url);
    };
    hardhat.stdout?.on('data', listen);
    hardhat.stderr?.on('data', listen);
    hardhat.on('exit', () => {
      reject(new Error(output));
    });
  });

/** Two nodes in front of the chain, at /0 and /1, that can be made to fail. */
const startNode = (upstream: string) =>
  new Promise<void>((resolve) => {
    node = createServer((request, response) => {
      const answer = async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        const body = Buffer.concat(chunks).toString();
        const { method, id } = JSON.parse(body) as { method: string; id: number };
        asked.push(method);
        const does = method === 'eth_sendRawTransaction' ? sending[request.url === '/0' ? 0 : 1] : 'works';
        if (nodeDown || does === 'is down') return response.writeHead(502).end();
        if (does === 'refuses') {
          const error = { code: -32000, message: 'transaction underpriced: needed 1, permitted 0' };
          return response.end(JSON.stringify({ jsonrpc: '2.0', id, error }));
        }
        if (method === 'eth_chainId' && chainId) {
          return response.end(JSON.stringify({ jsonrpc: '2.0', id, result: chainId }));
        }
        const headers = { 'Content-Type': 'application/json' };
        const reply = await fetch(upstream, { method: 'POST', headers, body });
        if (does === 'loses the answer') return response.writeHead(502).end();
        return response.writeHead(200, headers).end(await reply.text());
      };
      void answer();
    });
    node.listen(0, '127.0.0.1', () => {
      port = (node.address() as AddressInfo).port;
      resolve();
    });
  });

const options = (seed?: string) => {
  const { rawConfig } = experimental_readRawConfig({ config: `${web}/wrangler.jsonc` });
  return {
    root: web,
    workers: [
      {
        config: {
          ...rawConfig,
          // A folder that is there without a build, with the site's own _headers.
          assets: { ...rawConfig.assets, directory: 'public' },
          vars: {
            RPC_URLS: [0, 1].map((n) => `http://127.0.0.1:${String(port)}/${String(n)}`).join(),
            ...(seed === undefined ? {} : { GUEST_SEED: seed }),
          },
        },
      },
    ],
  };
};

const ask = (init: RequestInit & { ip?: string } = {}) => {
  const { ip = IP, headers, ...rest } = init;
  return fetch(new URL('/api/guest', origin), {
    ...rest,
    headers: { 'CF-Connecting-IP': ip, ...(headers as Record<string, string>) },
  });
};
let origin: string;
const post = (body: string, { ip, from = origin }: { ip?: string; from?: string } = {}) =>
  ask({ method: 'POST', body, ip, headers: { Origin: from } });
const pay = async (address: Address, ip?: string) =>
  (await (await post(JSON.stringify({ address }), { ip })).json()) as Answer;
const status = async (ip?: string) => (await (await ask({ ip })).json()) as Status;

const newAddress = () => privateKeyToAddress(generatePrivateKey());
/** Another visitor each time. */
let visitors = 0;
const newIp = () => `198.51.100.${String(++visitors)}`;

const object = { name: 'payer' };
const sql = async (query: string) => {
  const storage = await site.getWorker().getDurableObjectStorage('GuestPayer', object);
  return storage.exec(query);
};
const restart = () => site.getWorker().evictDurableObject('GuestPayer', object);

const until = async (isTrue: () => Promise<boolean>) => {
  while (!(await isTrue())) await new Promise((resolve) => setTimeout(resolve, 200));
};

beforeAll(async () => {
  const url = await startChain();
  chain = connect(url);
  await startNode(url);
  site = createTestHarness(options(SEED));
  origin = (await site.listen()).url.origin;
}, 120_000);

afterAll(async () => {
  hardhat.kill();
  node.close();
  await site.close();
});

let payer: Address;
beforeEach(async () => {
  sending = ['works', 'works'];
  nodeDown = false;
  chainId = undefined;
  await chain.setAutomine(true);
  await chain.mine({ blocks: 1 });
  await sql('DELETE FROM counts');
  payer = (await status()).address as Address;
  await chain.setBalance({ address: payer, value: parseEther('1') });
  await restart();
  asked.length = 0;
});

test('pays a new address once, and says so without secrets', async () => {
  expect(await status()).toEqual({ address: payer, ready: true, code: 'ready' });
  const address = newAddress();
  const { code, hash } = await pay(address);
  expect(code).toBe('sent');
  const transaction = await chain.getTransaction({ hash: hash as Hex });
  expect(transaction).toMatchObject({ from: payer.toLowerCase(), to: address.toLowerCase(), value: AMOUNT });
  expect(await chain.getBalance({ address })).toBe(AMOUNT);
  expect(await pay(address)).toEqual({ code: 'funded' });
  expect(await sql('SELECT count(*) AS n FROM counts')).toEqual([{ n: 1 }]);
});

test('the key comes from the seed by a fixed rule', () => {
  // Another address here means that the money of the wallet in use would be out of reach.
  expect(payer).toBe('0xEBe6A7F295D3525D36Fc919dc266ba399fBA345E');
});

test('two at once get one payment each, with numbers in order', async () => {
  const [first, second] = [newAddress(), newAddress()];
  const before = await chain.getTransactionCount({ address: payer });
  const answers = await Promise.all([pay(first), pay(second), pay(first)]);
  expect(answers.map(({ code }) => code)).toEqual(['sent', 'sent', 'sent']);
  expect(answers[2]).toEqual(answers[0]);
  expect(await chain.getTransactionCount({ address: payer })).toBe(before + 2);
  expect(await chain.getBalance({ address: first })).toBe(AMOUNT);
  expect(await chain.getBalance({ address: second })).toBe(AMOUNT);
});

test('a payment that is not in a block yet does not hold up the next, and one that is stuck is sent for more', async () => {
  await chain.setAutomine(false);
  const [first, second] = [newAddress(), newAddress()];
  const { hash } = await pay(first);
  expect((await pay(second, newIp())).code).toBe('sent');
  const [waiting] = await sql(`SELECT price, nonce FROM payments WHERE address = '${first.toLowerCase()}'`);

  await sql(`UPDATE payments SET at = at - 61000 WHERE address = '${first.toLowerCase()}'`);
  const again = await pay(first);
  expect(again.code).toBe('sent');
  expect(again.hash).not.toBe(hash);
  const replaced = await chain.getTransaction({ hash: again.hash as Hex });
  expect(replaced.nonce).toBe(waiting!.nonce);
  expect(Number(replaced.gasPrice)).toBeGreaterThan(Number(waiting!.price) * 1.24);

  await chain.mine({ blocks: 1 });
  expect(await chain.getBalance({ address: first })).toBe(AMOUNT);
  expect(await chain.getBalance({ address: second })).toBe(AMOUNT);
});

test('a node that fails after sending leads to no second payment', async () => {
  sending = ['loses the answer', 'is down'];
  const address = newAddress();
  const before = await chain.getTransactionCount({ address: payer });
  expect(await pay(address)).toEqual({ code: 'chain-silent' });
  sending = ['works', 'works'];
  await restart();
  expect(await pay(address)).toEqual({ code: 'funded' });
  expect((await pay(newAddress())).code).toBe('sent');
  expect(await chain.getTransactionCount({ address: payer })).toBe(before + 2);
  // The unclear one counts, as it may have been sent.
  expect(await sql('SELECT count(*) AS n FROM counts')).toEqual([{ n: 2 }]);
});

test('a payment that reached no node is sent later by itself, and records go after a day', async () => {
  sending = ['is down', 'is down'];
  const address = newAddress();
  expect(await pay(address)).toEqual({ code: 'chain-silent' });
  // Nothing new while that is open.
  expect(await pay(newAddress(), newIp())).toEqual({ code: 'chain-silent' });
  await sql('UPDATE counts SET at = at - 86400001');
  sending = ['works', 'works'];
  await until(async () => (await chain.getBalance({ address })) === AMOUNT);
  await until(async () => (await sql('SELECT * FROM counts')).length === 0);
}, 40_000);

test('the second node is asked when the first loses its answer, and only one payment is made', async () => {
  sending = ['loses the answer', 'works'];
  const address = newAddress();
  expect((await pay(address)).code).toBe('sent');
  expect(await chain.getBalance({ address })).toBe(AMOUNT);
});

test('only a payment that every node refuses is not counted', async () => {
  sending = ['refuses', 'refuses'];
  expect(await pay(newAddress())).toEqual({ code: 'chain-silent' });
  expect(await sql('SELECT count(*) AS n FROM counts')).toEqual([{ n: 0 }]);
  expect(await sql('SELECT * FROM payments WHERE mined = 0')).toEqual([]);

  sending = ['is down', 'refuses'];
  const address = newAddress();
  expect(await pay(address)).toEqual({ code: 'chain-silent' });
  expect(await sql('SELECT count(*) AS n FROM counts')).toEqual([{ n: 1 }]);
  sending = ['works', 'works'];
  expect((await pay(address)).code).toBe('sent');
  expect(await sql('SELECT count(*) AS n FROM counts')).toEqual([{ n: 1 }]);
});

test('3 a day for one visitor, in which one IPv6 network is one visitor', async () => {
  for (const end of ['1', '2', '3']) expect((await pay(newAddress(), `2001:db8:0:1::${end}`)).code).toBe('sent');
  expect(await pay(newAddress(), '2001:db8:0:1:ffff::4')).toEqual({ code: 'limit-visitor' });
  expect(await status('2001:db8:0:1::5')).toEqual({ address: payer, ready: false, code: 'limit-visitor' });
  expect((await pay(newAddress(), '2001:db8:0:2::1')).code).toBe('sent');
  await sql('UPDATE counts SET at = at - 86400001');
  expect((await pay(newAddress(), '2001:db8:0:1::4')).code).toBe('sent');
});

test('4 at once from one visitor are 3 payments', async () => {
  const codes = (await Promise.all([1, 2, 3, 4].map(() => pay(newAddress())))).map(({ code }) => code);
  expect(codes.sort()).toEqual(['limit-visitor', 'sent', 'sent', 'sent']);
});

test('40 a day in all', async () => {
  await sql(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 39)
    INSERT INTO counts (visitor, at) SELECT 'v' || i, ${String(Date.now())} FROM n`);
  expect((await pay(newAddress(), newIp())).code).toBe('sent');
  expect(await pay(newAddress(), newIp())).toEqual({ code: 'limit-today' });
});

test('an address that was used and is empty gets nothing', async () => {
  const address = newAddress();
  await chain.setNonce({ address, nonce: 1 });
  expect(await pay(address)).toEqual({ code: 'used' });
});

test('with too little money nothing is sent or counted', async () => {
  await chain.setBalance({ address: payer, value: AMOUNT });
  expect(await pay(newAddress())).toEqual({ code: 'no-money' });
  expect(await status()).toEqual({ address: payer, ready: false, code: 'no-money' });
  expect(await sql('SELECT count(*) AS n FROM counts')).toEqual([{ n: 0 }]);
});

test('a silent node, or one on another chain, is not sent to', async () => {
  nodeDown = true;
  expect(await pay(newAddress())).toEqual({ code: 'chain-silent' });
  expect((await status()).code).toBe('chain-silent');
  nodeDown = false;
  chainId = '0x38';
  expect(await pay(newAddress())).toEqual({ code: 'chain-silent' });
  expect(asked).not.toContain('eth_sendRawTransaction');
  chainId = undefined;
  asked.length = 0;
  expect((await pay(newAddress())).code).toBe('sent');
  expect(asked).toContain('eth_chainId');
  // Once for each start of the object.
  asked.length = 0;
  await pay(newAddress());
  expect(asked).not.toContain('eth_chainId');
  await restart();
  await pay(newAddress());
  expect(asked).toContain('eth_chainId');
});

test('refuses other origins, methods, long bodies and bad addresses', async () => {
  const good = JSON.stringify({ address: newAddress() });
  const refused: [Promise<Response>, number][] = [
    [post(good, { from: 'https://example.com' }), 403],
    [ask({ method: 'POST', body: good }), 403],
    [ask({ headers: { Origin: 'https://example.com' } }), 403],
    [ask({ method: 'PUT', body: good, headers: { Origin: origin } }), 405],
    [post(good + ' '.repeat(1_000)), 413],
    [post(''), 400],
    [post('null'), 400],
    [post('{"address":7}'), 400],
    [post('{"address":"0x123"}'), 400],
    // One capital is wrong, as after a slip in copying.
    [post('{"address":"0xFB03292237679725d96029EF48e5067d33c0a586"}'), 400],
  ];
  for (const [response, code] of refused) {
    expect((await response).status).toBe(code);
    expect(await (await response).json()).toEqual({ code: 'bad-request' });
  }
  expect(asked).not.toContain('eth_sendRawTransaction');
});

test('the files of the site keep their headers, and unknown paths stay unknown', async () => {
  const file = await fetch(new URL('/icon.svg', origin));
  expect(file.status).toBe(200);
  expect(file.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
  expect(file.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
  for (const path of ['/nothing', '/api/other']) expect((await fetch(new URL(path, origin))).status).toBe(404);
});

test('no log and no record holds the seed or an IP address', async () => {
  await pay(newAddress());
  nodeDown = true;
  await pay(newAddress());
  const logged = JSON.stringify([
    site.getLogs(),
    await sql('SELECT * FROM counts'),
    await sql('SELECT * FROM payments'),
  ]);
  for (const secret of [SEED, IP]) expect(logged).not.toContain(secret);
});

test('without a seed, or with a short one, it is not ready', async () => {
  for (const seed of [undefined, 'x'.repeat(39)]) {
    await site.update(options(seed));
    origin = (await site.listen()).url.origin;
    expect(await status()).toEqual({ address: null, ready: false, code: 'not-ready' });
    expect(await pay(newAddress())).toEqual({ code: 'not-ready' });
  }
});
