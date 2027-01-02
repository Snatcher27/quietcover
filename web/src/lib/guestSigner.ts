// The key of the guest wallet, and the only things it signs. It signs without asking, so whatever the demo does not
// need is refused here, whoever asks. The key never leaves this file, except for this browser's own storage.
import { createClient, hexToBigInt, http, isHex, keccak256, type Address, type Hex, type RpcRequestError } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { ADDRESSES, CHAIN, DEMO_PAIRS, GAS, GAS_PRICE, MOST_GAS_PRICE, RPC_URLS } from './config';
import { elsewhere, GUEST_KEY, tellAccounts } from './guest';

/** For browsers that refuse to store anything. Then the wallet lives until the page closes. */
let memory: Hex | null = null;

const isKey = (text: string | null): text is Hex => text !== null && /^0x[0-9a-f]{64}$/.test(text);

function kept(): Hex | null {
  try {
    const text = localStorage.getItem(GUEST_KEY);
    return isKey(text) ? text : null;
  } catch {
    return null;
  }
}

/** Whether the guest wallet is still there after a reload. */
export const isKept = () => kept() !== null;

function make() {
  memory = generatePrivateKey();
  try {
    localStorage.setItem(GUEST_KEY, memory);
  } catch {
    // The memory above serves until the page closes.
  }
  return memory;
}

const account = () => {
  const key = kept() ?? memory;
  return key && privateKeyToAccount(key);
};

/** Takes a new guest wallet in place of the old one, whose key is forgotten. */
export function renewGuest() {
  tellAccounts([privateKeyToAccount(make()).address]);
}

// Another tab may have taken a new one.
globalThis.addEventListener('storage', ({ key, newValue }: StorageEvent) => {
  if (key !== GUEST_KEY || !isKey(newValue)) return;
  // First, so that the page never sees the new one with what was pressed for the old one.
  elsewhere.count++;
  tellAccounts([privateKeyToAccount(newValue).address]);
});

/** Nothing was signed, or every node refused it: see `isSurelyUnsent`. */
const notSent = (why: string) => Object.assign(new Error(why), { name: 'NotSent', code: 4100 });

const isSame = (a: unknown, b: string | undefined) => typeof a === 'string' && a.toLowerCase() === b?.toLowerCase();
const isOneOf = (address: unknown, all: readonly (string | undefined)[]) => all.some((one) => isSame(address, one));

/** Where the demo's transactions go, and those of the other pages. */
const CONTRACTS = [
  ADDRESSES.quietCover,
  ADDRESSES.token,
  ADDRESSES.underlying,
  ...DEMO_PAIRS.flatMap(({ feed, helper }) => [feed, helper]),
];
const MOST_GAS = Object.values<bigint>(GAS).reduce((most, one) => (one > most ? one : most));
/** What a plain call is made of. Anything more could do more. */
const FIELDS = ['from', 'to', 'data', 'gas', 'gasPrice', 'value', 'chainId', 'type', 'nonce'];

interface Asked {
  from?: Address;
  to?: Address;
  data?: Hex;
  gas?: Hex;
  gasPrice?: Hex;
  value?: Hex;
  chainId?: Hex;
}

function whyNot(asked: Asked, own: Address): string | null {
  const { from, to, gas, gasPrice, value, chainId } = asked;
  if (!isSame(from, own)) return 'another wallet';
  if (!isOneOf(to, CONTRACTS)) return 'another address';
  if (value !== undefined && hexToBigInt(value) !== 0n) return 'tBNB';
  if (chainId !== undefined && Number(chainId) !== CHAIN.id) return 'another network';
  if (gas === undefined || hexToBigInt(gas) > MOST_GAS) return 'too much gas';
  if (gasPrice !== undefined && hexToBigInt(gasPrice) > MOST_GAS_PRICE) return 'too high a gas price';
  const more = Object.entries(asked).find(([name, set]) => set !== undefined && !FIELDS.includes(name));
  return more ? more[0] : null;
}

const nodes = () =>
  RPC_URLS.map((url) => createClient({ chain: CHAIN, transport: http(url, { timeout: 4_000, retryCount: 0 }) }));

/** The number of the next transaction: what the node that knows the most has in its blocks. */
async function nextNumber(address: Address): Promise<number> {
  const counts = await Promise.allSettled(
    nodes().map((node) => node.request({ method: 'eth_getTransactionCount', params: [address, 'latest'] })),
  );
  const known = counts.flatMap((count) => (count.status === 'fulfilled' ? [Number(count.value)] : []));
  if (known.length === 0) throw notSent('BNB testnet did not answer');
  return Math.max(...known);
}

/** Offers a signed transaction to one node after the other, until one takes it. */
async function offer(raw: Hex): Promise<{ how: 'taken' | 'unclear' } | { how: 'refused'; why: string }> {
  const refusals: string[] = [];
  for (const node of nodes()) {
    try {
      await node.request({ method: 'eth_sendRawTransaction', params: [raw] });
      return { how: 'taken' };
    } catch (error) {
      const { name, details } = error as RpcRequestError;
      const said = (error as { cause?: Error }).cause;
      const isAnswer = name === 'RpcRequestError' || said?.name === 'RpcRequestError';
      if (isAnswer && /already known|known transaction|already imported/i.test(details)) return { how: 'taken' };
      // A node that answers with an error has not passed it on. One that does not answer may have.
      if (isAnswer) refusals.push(details);
    }
  }
  return refusals.length === RPC_URLS.length ? { how: 'refused', why: refusals.join('. ') } : { how: 'unclear' };
}

const AGAIN_AFTER = 4_000;
/** In all, a little less than the time after which the page stops waiting for a transaction that no node knows. */
const TIMES = 12;

/** While it is unclear, the same signed transaction is offered again. It has one number, so it counts once at most. */
function keepOffering(raw: Hex, left = TIMES) {
  if (left === 0) return;
  setTimeout(() => {
    void offer(raw).then(({ how }) => {
      if (how === 'unclear') keepOffering(raw, left - 1);
    });
  }, AGAIN_AFTER);
}

async function send(asked: Asked): Promise<Hex> {
  const own = account();
  if (!own) throw notSent('There is no guest wallet');
  const reason = whyNot(asked, own.address);
  if (reason) throw notSent(`The guest wallet does not sign this: ${reason}`);
  const raw = await own.signTransaction({
    type: 'legacy',
    chainId: CHAIN.id,
    // Two transactions with one number can never both count. So whatever became of an earlier one that did not get
    // into a block, this one takes its place.
    nonce: await nextNumber(own.address),
    to: asked.to,
    data: asked.data,
    gas: hexToBigInt(asked.gas ?? '0x0'),
    gasPrice: asked.gasPrice === undefined ? GAS_PRICE : hexToBigInt(asked.gasPrice),
    value: 0n,
  });
  const result = await offer(raw);
  if (result.how === 'refused') throw notSent(result.why);
  if (result.how === 'unclear') keepOffering(raw);
  return keccak256(raw);
}

interface TypedData {
  domain: { name?: string; version?: string; chainId?: number | string; verifyingContract?: Address };
  types: Record<string, { name: string; type: string }[]>;
  primaryType: string;
  message: { contractAddresses?: unknown };
}
const TO_OPEN = 'UserDecryptRequestVerification';

/** Zama's request to open one's own numbers in our contracts. */
async function signToOpen(from: unknown, text: unknown): Promise<Hex> {
  const own = account();
  const data = (typeof text === 'string' ? JSON.parse(text) : text) as TypedData;
  const { domain, types, primaryType, message } = data;
  const { FHE_CHAIN } = await import('./zamaNetwork');
  const contracts = message.contractAddresses;
  const isMeant =
    own &&
    isSame(from, own.address) &&
    domain.name === 'Decryption' &&
    Number(domain.chainId) === FHE_CHAIN.id &&
    isSame(domain.verifyingContract, FHE_CHAIN.verifyingContractAddressDecryption) &&
    primaryType === TO_OPEN &&
    Object.keys(types).every((name) => name === TO_OPEN || name === 'EIP712Domain') &&
    Array.isArray(contracts) &&
    contracts.length > 0 &&
    contracts.every((one) => isOneOf(one, [ADDRESSES.token, ADDRESSES.quietCover]));
  if (!isMeant) throw notSent('The guest wallet does not sign this');
  return own.signTypedData(data as Parameters<typeof own.signTypedData>[0]);
}

/** Answers as a wallet does (EIP-1193). */
export async function answer(method: string, params: readonly unknown[]): Promise<unknown> {
  switch (method) {
    case 'eth_requestAccounts':
      return [(account() ?? privateKeyToAccount(make())).address];
    case 'eth_accounts':
      return [account()?.address].filter((one) => one !== undefined);
    case 'eth_chainId':
      return `0x${CHAIN.id.toString(16)}`;
    case 'wallet_switchEthereumChain': {
      const { chainId } = params[0] as { chainId?: unknown };
      if (isHex(chainId) && Number(chainId) === CHAIN.id) return null;
      break;
    }
    case 'eth_sendTransaction':
      return send(params[0] as Asked);
    case 'eth_signTypedData_v4':
      return signToOpen(params[0], params[1]);
  }
  throw notSent(`The guest wallet does not do this: ${method}`);
}
