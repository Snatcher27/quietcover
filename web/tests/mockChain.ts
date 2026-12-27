// A stand-in for BNB testnet, for tests: it answers the multicalls the site makes from `state`,
// through the real ABI, so a change to the contract's interface breaks the tests.
import { readFileSync } from 'node:fs';

import { decodeFunctionData, encodeFunctionResult, multicall3Abi, parseAbi, type Hex } from 'viem';

import { priceSourceAbi, quietCoverAbi } from '../src/lib/abi.ts';

const MULTICALL = '0xca11bde05977b3631167028862be2a173976ca11';
// Read as a file, as Playwright runs this in Node, which does not import JSON the way Vite does.
const deployment = JSON.parse(readFileSync(new URL('../../deployments/97.json', import.meta.url), 'utf8')) as Record<
  'chainlinkSource' | 'demoFeed',
  Hex
>;
export const SOURCES = { chainlink: deployment.chainlinkSource, demo: deployment.demoFeed };

const clockAbi = parseAbi([
  'function getBlockNumber() view returns (uint256)',
  'function getCurrentBlockTimestamp() view returns (uint256)',
]);

export interface MockRound {
  cutoff: number;
  expiry: number;
  phase?: number;
  participants?: number;
  lowSince?: number;
  lastReading?: number;
  triggered?: boolean;
  source?: Hex;
}

export interface MockState {
  block: bigint;
  time: number;
  /** One that is `undefined` cannot be read. */
  rounds: (MockRound | undefined)[];
  /** A source left out of here reverts. */
  prices: Record<string, { price8: bigint; updatedAt: number } | undefined>;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function answer(state: MockState, target: string, data: Hex): Hex {
  if (same(target, MULTICALL)) {
    const { functionName } = decodeFunctionData({ abi: clockAbi, data });
    const result = functionName === 'getBlockNumber' ? state.block : BigInt(state.time);
    return encodeFunctionResult({ abi: clockAbi, functionName, result });
  }
  const source = Object.values(SOURCES).find((address) => same(address, target));
  if (source) {
    const price = state.prices[source];
    if (!price) throw new Error('reverted');
    const { functionName } = decodeFunctionData({ abi: priceSourceAbi, data });
    return functionName === 'isDemo'
      ? encodeFunctionResult({ abi: priceSourceAbi, functionName, result: source === SOURCES.demo })
      : encodeFunctionResult({
          abi: priceSourceAbi,
          functionName: 'read',
          result: [price.price8, BigInt(price.updatedAt)],
        });
  }
  const call = decodeFunctionData({ abi: quietCoverAbi, data });
  if (call.functionName === 'roundCount') {
    return encodeFunctionResult({
      abi: quietCoverAbi,
      functionName: 'roundCount',
      result: BigInt(state.rounds.length),
    });
  }
  if (call.functionName !== 'getRound') throw new Error(`unexpected ${call.functionName}`);
  const round = state.rounds[Number(call.args[0])];
  if (!round) throw new Error('reverted');
  const terms = {
    coin: 'USDT',
    triggerPrice8: 97_000_000n,
    rateBps: 200,
    minAmount: 1_000_000n,
    maxAmount: 10_000_000_000n,
    maxParticipants: 20,
    cutoff: round.cutoff,
    expiry: round.expiry,
    lowFor: 600,
    maxGap: 300,
    sources: [round.source ?? SOURCES.chainlink],
    maxAges: [93_600],
  };
  const { phase = 0, participants = 0, lowSince = 0, lastReading = 0, triggered = false } = round;
  return encodeFunctionResult({
    abi: quietCoverAbi,
    functionName: 'getRound',
    result: [terms, phase, participants, lowSince, lastReading, triggered],
  });
}

/** The answer to one JSON-RPC request. */
export function answerRpc(state: MockState, method: string, params: unknown): Hex {
  if (method === 'eth_chainId') return '0x61';
  if (method === 'eth_blockNumber') return `0x${state.block.toString(16)}`;
  if (method !== 'eth_call') throw new Error(`unexpected ${method}`);
  const { data } = (params as [{ data: Hex }])[0];
  const call = decodeFunctionData({ abi: multicall3Abi, data });
  if (call.functionName !== 'aggregate3') throw new Error('not a multicall');
  const result = call.args[0].map(({ target, callData }): { success: boolean; returnData: Hex } => {
    try {
      return { success: true, returnData: answer(state, target, callData) };
    } catch {
      return { success: false, returnData: '0x' };
    }
  });
  return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result });
}
