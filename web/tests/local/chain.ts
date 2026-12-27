// The local chain behind the join tests, from the side of the test: contracts, rounds, time, money.
import { readFileSync } from 'node:fs';
import {
  createTestClient,
  encodeFunctionData,
  http,
  publicActions,
  walletActions,
  type Abi,
  type Address,
  type Hex,
} from 'viem';

import { quietCoverAbi } from '../../src/lib/abi.ts';
import { tokenAbi } from '../../src/lib/tokenAbi.ts';
import { CHAIN, DEPLOYER, DEPLOYMENT, RPC_URLS } from './network.ts';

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
  const { underlying, token, quietCover, demoFeed } = DEPLOYMENT;
  await deploy('test/TestWrapper', 'TestUnderlying', [], underlying);
  await deploy('test/TestWrapper', 'TestWrapper', [underlying], token);
  await deploy('QuietCover', 'QuietCover', [token], quietCover);
  await deploy('prices/DemoPriceFeed', 'DemoPriceFeed', ['Demo USDT/USD'], demoFeed);

  // viem has the code of this contract, but does not export it.
  const viem = new URL('../../node_modules/viem/_esm/constants/contracts.js', import.meta.url);
  const { multicall3Bytecode } = (await import(viem.href)) as { multicall3Bytecode: Hex };
  const { contractAddress } = await mined(await chain.sendTransaction({ data: multicall3Bytecode, account: DEPLOYER }));
  const bytecode = await chain.getCode({ address: contractAddress! });
  await chain.setCode({ address: CHAIN.contracts.multicall3.address, bytecode: bytecode! });
}

const quietCover = { address: DEPLOYMENT.quietCover, abi: quietCoverAbi } as const;
const HOUR = 3_600;

/** Opens a round like the live demo round, and returns its id. It takes joins for two hours. */
export async function openRound(): Promise<number> {
  const now = Number((await chain.getBlock()).timestamp);
  const id = await chain.readContract({ ...quietCover, functionName: 'roundCount' });
  const terms = {
    coin: 'USDT',
    triggerPrice8: 97_000_000n,
    rateBps: 200,
    minAmount: UNIT,
    maxAmount: 10_000n * UNIT,
    maxParticipants: 6,
    cutoff: now + 2 * HOUR,
    expiry: now + 4 * HOUR,
    lowFor: 600,
    maxGap: 300,
    sources: [DEPLOYMENT.demoFeed],
    maxAges: [300],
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
