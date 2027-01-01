// The local chain behind the join and positions tests, from the side of the test: contracts, rounds, time, money.
import { readFileSync } from 'node:fs';
import { MemoryStorage, ZamaSDK } from '@zama-fhe/sdk';
import { createConfig } from '@zama-fhe/sdk/viem';
import {
  createTestClient,
  createWalletClient,
  encodeFunctionData,
  http,
  parseAbi,
  publicActions,
  walletActions,
  type Abi,
  type Address,
  type Hex,
} from 'viem';

import { publicDemoFeedAbi, quietCoverAbi } from '../../src/lib/abi.ts';
import { tokenAbi } from '../../src/lib/tokenAbi.ts';
import { CHAIN, DEPLOYER, DEPLOYMENT, RPC_URLS } from './network.ts';
import { FHE_CHAIN, relayer } from './zamaNetwork.ts';

export const chain = createTestClient({ chain: CHAIN, mode: 'hardhat', transport: http(RPC_URLS[0]) })
  .extend(publicActions)
  .extend(walletActions);

const UNIT = 1_000_000n;
const mined = async (hash: Hex) => {
  const receipt = await chain.waitForTransactionReceipt({ hash, pollingInterval: 50 });
  if (receipt.status !== 'success') throw new Error(`Transaction ${hash} failed`);
  return receipt;
};

/** Deploys everything, at the addresses the site is built with. Playwright runs this once at the start. */
export default async function setUp() {
  const deploy = async (path: string, name: string, args: unknown[], expected: string) => {
    const file = new URL(`../../../artifacts/contracts/${path}.sol/${name}.json`, import.meta.url);
    const { abi, bytecode } = JSON.parse(readFileSync(file, 'utf8')) as { abi: Abi; bytecode: Hex };
    const { contractAddress } = await mined(await chain.deployContract({ abi, bytecode, args, account: DEPLOYER }));
    if (contractAddress?.toLowerCase() !== expected.toLowerCase()) throw new Error(`${name} is not where it should be`);
  };
  const { underlying, token, quietCover, demoFeed, publicDemoFeed, demoHelper, demoPairs } = DEPLOYMENT;
  await deploy('test/TestWrapper', 'TestUnderlying', [], underlying);
  await deploy('test/TestWrapper', 'TestWrapper', [underlying], token);
  await deploy('QuietCover', 'QuietCover', [token], quietCover);
  await deploy('prices/DemoPriceFeed', 'DemoPriceFeed', ['Demo USDT/USD'], demoFeed);
  for (const { feed, helper } of [{ feed: publicDemoFeed, helper: demoHelper }, ...demoPairs]) {
    await deploy('prices/PublicDemoFeed', 'PublicDemoFeed', [], feed);
    await deploy('DemoHelper', 'DemoHelper', [quietCover, feed, token], helper);
  }

  // viem has the code of this contract, but does not export it.
  const viem = new URL('../../node_modules/viem/_esm/constants/contracts.js', import.meta.url);
  const { multicall3Bytecode } = (await import(viem.href)) as { multicall3Bytecode: Hex };
  const { contractAddress } = await mined(await chain.sendTransaction({ data: multicall3Bytecode, account: DEPLOYER }));
  const bytecode = await chain.getCode({ address: contractAddress! });
  await chain.setCode({ address: CHAIN.contracts.multicall3.address, bytecode: bytecode! });
}

const quietCover = { address: DEPLOYMENT.quietCover, abi: quietCoverAbi } as const;
const HOUR = 3_600;
const DAY = 24 * HOUR;

/** A round for a lone visitor, as scripts/visitor.ts opens them: on the demo price that anyone can lower, with
 * seven places and joining open for days. */
export const openVisitorRound = (terms = {}) =>
  openRound(7, {
    closeWhenFull: true,
    cutoffIn: 5 * DAY,
    expiryIn: 6 * DAY,
    lowFor: 120,
    maxGap: 100,
    sources: [DEPLOYMENT.publicDemoFeed],
    maxAges: [86_400],
    ...terms,
  });

/** Opens a round like the live demo round, and returns its id. It takes joins for two hours. */
export async function openRound(
  maxParticipants = 6,
  {
    cutoffIn = 2 * HOUR,
    expiryIn = 4 * HOUR,
    ...others
  }: { cutoffIn?: number; expiryIn?: number } & Record<string, unknown> = {},
): Promise<number> {
  const now = Number((await chain.getBlock()).timestamp);
  const id = await chain.readContract({ ...quietCover, functionName: 'roundCount' });
  // Nobody can join on a price that is low, out of date or was never set.
  await setPrice(100_000_000n);
  const terms = {
    coin: 'USDT',
    triggerPrice8: 97_000_000n,
    joinPrice8: 99_000_000n,
    rateBps: 200,
    minAmount: UNIT,
    maxAmount: 10_000n * UNIT,
    maxParticipants,
    cutoff: now + cutoffIn,
    expiry: now + expiryIn,
    lowFor: 600,
    maxGap: 300,
    closeWhenFull: false,
    sources: [DEPLOYMENT.demoFeed],
    maxAges: [DAY],
    ...others,
  };
  await mined(
    await chain.writeContract({ ...quietCover, functionName: 'createRound', args: [terms], account: DEPLOYER }),
  );
  return Number(id);
}

/** How long the round still takes joins, in seconds. */
export async function timeLeft(id: number) {
  const [{ cutoff }] = await chain.readContract({ ...quietCover, functionName: 'getRound', args: [BigInt(id)] });
  return cutoff - Number((await chain.getBlock()).timestamp);
}

export const passTime = async (seconds: number) => {
  await chain.increaseTime({ seconds });
  await chain.mine({ blocks: 1 });
};

/** Gives a wallet private money and, unless told not to, permission for QuietCover to collect. */
export async function prepare(account: Address, amount: bigint, permit = true) {
  const { token, underlying } = DEPLOYMENT;
  type Args = Parameters<typeof encodeFunctionData<typeof tokenAbi, 'mint' | 'approve' | 'wrap' | 'setOperator'>>[0];
  const send = async (to: Address, call: Omit<Args, 'abi'>) =>
    mined(await chain.sendTransaction({ to, data: encodeFunctionData({ abi: tokenAbi, ...call }), account }));
  await send(underlying, { functionName: 'mint', args: [account, amount * UNIT] });
  await send(underlying, { functionName: 'approve', args: [token, amount * UNIT] });
  await send(token, { functionName: 'wrap', args: [account, amount * UNIT] });
  if (permit) await send(token, { functionName: 'setOperator', args: [DEPLOYMENT.quietCover, 2 ** 40] });
}

/** One of the node's accounts that has done nothing yet. */
export async function newAccount(): Promise<Address> {
  for (const address of await chain.getAddresses()) {
    if (address === DEPLOYER || (await chain.getTransactionCount({ address })) > 0) continue;
    if ((await chain.getBalance({ address })) > 0n) return address;
  }
  throw new Error('Every account of the local chain has been used');
}

export const hasJoined = async (id: number, account: Address) =>
  (await chain.readContract({ ...quietCover, functionName: 'getPosition', args: [BigInt(id), account] }))[3];

/** Zama's mock, from the side of the test. */
const zama = new ZamaSDK(
  createConfig({
    chains: [FHE_CHAIN],
    relayers: { [FHE_CHAIN.id]: relayer },
    publicClient: chain,
    walletClient: createWalletClient({ chain: CHAIN, transport: http(RPC_URLS[0]), account: DEPLOYER }),
    storage: new MemoryStorage(),
  }),
);

type Step = 'closeJoining' | 'observe' | 'settle' | 'collect' | 'revealMyCover' | 'cancelStuck';
/** Sends one of the contract's simple calls, from `account` or from someone who is in no round. */
export const send = async (step: Step, id: number, account: Address = DEPLOYER) =>
  mined(await chain.writeContract({ ...quietCover, functionName: step, args: [BigInt(id)], account }));

/** Joins without the site. `money` is what the wallet has: by default more than enough. */
export async function joinAs(account: Address, id: number, side: 'buy' | 'invest', amount: bigint, money = 10_000n) {
  await prepare(account, money);
  return mined(await sendJoin(account, id, side, amount));
}

/** Only sends the join of a wallet that has its money. With higher `fees` it comes before others in the next block. */
export async function sendJoin(account: Address, id: number, side: 'buy' | 'invest', amount: bigint, fees = {}) {
  const { encryptedValues, inputProof } = await zama.encrypt({
    values: [
      { type: 'ebool', value: side === 'buy' },
      { type: 'euint64', value: amount * UNIT },
    ],
    contractAddress: DEPLOYMENT.quietCover,
    userAddress: account,
  });
  const [sealedSide, sealedAmount] = encryptedValues;
  const args = [BigInt(id), sealedSide!, sealedAmount!, inputProof] as const;
  return chain.writeContract({ ...quietCover, functionName: 'join', args, account, gas: 6_000_000n, ...fees });
}

/** Three buyers and three investors, as in rounds 2 and 3 on BNB testnet. Returns the wallets in this order. */
export async function fillRound(id: number) {
  const all: Address[] = [];
  for (const [side, amount] of [
    ['buy', 500n],
    ['buy', 300n],
    ['buy', 200n],
    ['invest', 5_000n],
    ['invest', 3_000n],
    ['invest', 2_000n],
  ] as const) {
    const account = await newAccount();
    await joinAs(account, id, side, amount);
    all.push(account);
  }
  return all as [Address, Address, Address, Address, Address, Address];
}

export const setPrice = async (price8: bigint) => {
  const abi = parseAbi(['function setPrice(uint256 price8)']);
  const call = {
    address: DEPLOYMENT.demoFeed,
    abi,
    functionName: 'setPrice',
    args: [price8],
    account: DEPLOYER,
  } as const;
  return mined(await chain.writeContract(call));
};

/** The second demo price that anyone can lower. */
export const OTHER_FEED = DEPLOYMENT.demoPairs[0]!.feed;
/** Until when a demo price is low, or was. */
export const droppedUntil = async (address: Address) =>
  Number(await chain.readContract({ address, abi: publicDemoFeedAbi, functionName: 'droppedUntil' }));

/** Lowers a demo price that anyone can lower, from someone else than the visitor. */
export const drop = async (address: Address = DEPLOYMENT.publicDemoFeed) =>
  mined(
    await chain.writeContract({
      address,
      abi: publicDemoFeedAbi,
      functionName: 'drop',
      account: DEPLOYER,
    }),
  );

export async function finishClosing(id: number) {
  const handle = await chain.readContract({ ...quietCover, functionName: 'enoughHandle', args: [BigInt(id)] });
  const { abiEncodedClearValues, decryptionProof } = await zama.decryption.decryptPublicValues([handle]);
  const args = [BigInt(id), abiEncodedClearValues, decryptionProof] as const;
  return mined(await chain.writeContract({ ...quietCover, functionName: 'finishClosing', args, account: DEPLOYER }));
}

/** From the end of joining until cover runs. */
export async function startCover(id: number) {
  await passTime(Math.max(0, await timeLeft(id)));
  await send('closeJoining', id);
  await finishClosing(id);
}

/** Takes a running round to its end, with or without a payout. */
export async function endCover(id: number, { payout }: { payout: boolean }) {
  if (payout) {
    for (let passed = 0; passed <= 600; passed += 200) {
      await setPrice(95_000_000n);
      await send('observe', id);
      await passTime(200);
    }
  } else {
    await passTime(2 * HOUR);
  }
  await send('settle', id);
}
