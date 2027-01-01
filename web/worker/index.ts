// The Worker behind the site: `/api/guest`, which pays a guest wallet's network fees. The files of the site are served
// without it. Cloudflare's settings are in ../wrangler.jsonc.
import { isAddress } from 'viem';

import type { Env } from './payer';
import type { Code, Why } from './rules';

export { GuestPayer } from './payer';

const MAX_BODY = 1_000;

const STATUS: Record<Code, number> = {
  ready: 200,
  sent: 200,
  funded: 200,
  used: 409,
  'limit-visitor': 429,
  'limit-today': 429,
  'no-money': 503,
  'not-ready': 503,
  'chain-silent': 503,
  'bad-request': 400,
};

/** public/_headers does not apply to what the Worker answers itself. */
const answer = (body: { code: Code; why?: Why }, status = STATUS[body.code], headers = {}) =>
  Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers },
  });
const refuse = (status: number, headers = {}) => answer({ code: 'bad-request' }, status, headers);

/** The body as text, or nothing if it is too long. It is not read further than that. */
async function shortBody(request: Request): Promise<string | undefined> {
  const reader = request.body?.getReader() as ReadableStreamDefaultReader<Uint8Array> | undefined;
  if (!reader) return '';
  const decoder = new TextDecoder();
  let text = '';
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    length += value.byteLength;
    if (length > MAX_BODY) {
      await reader.cancel();
      return undefined;
    }
    text += decoder.decode(value, { stream: true });
  }
}

function addressIn(text: string): `0x${string}` | undefined {
  try {
    const { address } = JSON.parse(text) as { address?: unknown };
    return typeof address === 'string' && isAddress(address) ? address : undefined;
  } catch {
    return undefined;
  }
}

async function guest(request: Request, env: Env): Promise<Response> {
  const { method, headers } = request;
  if (method !== 'GET' && method !== 'POST') return refuse(405, { Allow: 'GET, POST' });
  // A browser names the page's origin in every POST, and in a GET from another site.
  const origin = headers.get('Origin');
  if (origin === null ? method === 'POST' : origin !== new URL(request.url).origin) return refuse(403);

  const payer = env.GUEST_PAYER.getByName('payer');
  const ip = headers.get('CF-Connecting-IP') ?? '';
  if (method === 'GET') return answer(await payer.status(ip));

  const body = await shortBody(request);
  if (body === undefined) return refuse(413);
  const address = addressIn(body);
  return address === undefined ? refuse(400) : answer(await payer.pay(address, ip));
}

export default {
  async fetch(request, env) {
    // Any other path that is no file is answered as it would be without this Worker.
    if (new URL(request.url).pathname !== '/api/guest') return env.ASSETS.fetch(request);
    try {
      return await guest(request, env);
    } catch (error) {
      // The name only: a message may quote what was sent.
      console.error('guest:', error instanceof Error ? error.name : 'unknown error');
      return answer({ code: 'not-ready', why: 'failed' });
    }
  },
} satisfies ExportedHandler<Env>;
