// Who joined a round, from the contract's public log. The contract itself keeps no list, so this is the
// one thing the site needs a node's history for. Nothing else depends on it.
import { getAbiItem, getAddress, toEventSelector, toHex, type Address, type Hex, type PublicClient } from 'viem';
import { getBlock } from 'viem/actions';

import { quietCoverAbi } from './abi';

export interface Join {
  who: Address;
  hash: Hex;
  block: number;
  time: number;
}

/** The node gives at most 10,000 blocks at a time. */
const SPAN = 9_900;
/** How many such pieces are asked for at once, and in one search: about 9 days of blocks. */
const AT_ONCE = 4;
const MOST = 180;
/** In blocks: the newest ones may still be missing something. */
const SETTLED = 20;
/** On BNB testnet, in December 2026. Only a first guess: the search corrects itself. */
const SECONDS_PER_BLOCK = 0.45;

/** A block at or soon after `time`, or the newest one. */
async function blockAfter(client: PublicClient, time: number): Promise<number> {
  const at = async (blockNumber?: bigint) => {
    const { number, timestamp } = await getBlock(client, { blockNumber });
    return { number: Number(number), time: Number(timestamp) };
  };
  const newest = await at();
  // Also when the node is behind: nothing newer can be had from it.
  if (newest.number <= SPAN || newest.time < time) return newest.number;
  let best = newest;
  let here = newest;
  for (let tries = 0; tries < 8; tries++) {
    if (here.time >= time) {
      best = here;
      if (here.time - time < 600) break;
    }
    // Aims a few minutes late, as too early would miss joins.
    const back = Math.round((here.time - time - 300) / SECONDS_PER_BLOCK);
    here = await at(BigInt(Math.min(Math.max(here.number - back, 0), newest.number)));
  }
  return best.number;
}

interface Log {
  topics: Hex[];
  transactionHash: Hex;
  blockNumber: Hex;
  blockTimestamp?: Hex;
}

const topicOf = (name: 'Joined' | 'RoundCreated') => toEventSelector(getAbiItem({ abi: quietCoverAbi, name }));
const JOINED = topicOf('Joined');
const CREATED = topicOf('RoundCreated');

/** What the log says about all rounds in each piece asked for. A later search goes on from there. */
export type Pieces = Map<number, Log[]>;
const asked: Pieces = new Map();

interface Wanted {
  id: number;
  /** How many the contract says there are, and a time by which all of them had happened. */
  count: number;
  until: number;
  /** Joins that need no search, and the first block that may hold others. */
  known: readonly Join[];
  from: number;
  /** About when the round was created, if that can be guessed. The search starts there. */
  began?: number;
}

/**
 * The joins of a round, oldest first. Searches forwards from where the round began, then before that in case the
 * guess was wrong, until it has them all. Not `complete` if some are missing: another call goes on searching.
 */
export async function findJoins(
  client: PublicClient,
  cover: Address,
  { id, count, until, known, from, began }: Wanted,
  pieces = asked,
): Promise<{ joins: Join[]; complete: boolean }> {
  if (known.length >= count) return { joins: [...known], complete: true };
  const logs: Log[] = [];
  let problem: Error | undefined;
  const round = toHex(id, { size: 32 });
  const of = (topic: Hex) => logs.filter(({ topics }) => topics[0] === topic && topics[1] === round);
  const isKnown = ({ transactionHash }: Log) => known.some(({ hash }) => hash === transactionHash);
  const missing = () => count - known.length - of(JOINED).filter((log) => !isKnown(log)).length;

  try {
    const end = await blockAfter(client, until);
    // The guess may land a few minutes late.
    const start = began === undefined ? from : (await blockAfter(client, began)) - 1_500;
    const pieceOf = (block: number) => Math.floor(block / SPAN);
    const first = pieceOf(Math.min(Math.max(start, from), end));
    const ask = async (piece: number) => {
      const before = pieces.get(piece);
      if (before) return before;
      const top = (piece + 1) * SPAN - 1;
      const found = await client.request<{ Method: 'eth_getLogs'; Parameters: unknown[]; ReturnType: Log[] }>({
        method: 'eth_getLogs',
        params: [
          {
            address: cover,
            topics: [[JOINED, CREATED]],
            fromBlock: toHex(piece * SPAN),
            toBlock: toHex(Math.min(top, end)),
          },
        ],
      });
      if (top <= end - SETTLED) pieces.set(piece, found);
      return found;
    };
    let budget = MOST;
    const search = async (order: number[], isOver: () => boolean) => {
      while (order.length > 0 && budget > 0 && missing() > 0 && !isOver()) {
        const next = order.splice(0, AT_ONCE);
        budget -= next.filter((piece) => !pieces.has(piece)).length;
        logs.push(...(await Promise.all(next.map(ask))).flat());
      }
    };
    const range = (length: number, at: (i: number) => number) => Array.from({ length }, (_, i) => at(i));
    await search(
      range(pieceOf(end) - first + 1, (i) => first + i),
      () => false,
    );
    await search(
      range(first - pieceOf(from), (i) => first - 1 - i),
      () => of(CREATED).length > 0,
    );
  } catch (error) {
    problem = error as Error;
  }

  const found = await Promise.all(
    of(JOINED)
      .filter((log) => !isKnown(log))
      .map(async ({ topics, transactionHash, blockNumber, blockTimestamp }) => ({
        who: getAddress(`0x${topics[2]?.slice(-40) ?? ''}`),
        hash: transactionHash,
        block: Number(blockNumber),
        time: Number(blockTimestamp ?? (await getBlock(client, { blockNumber: BigInt(blockNumber) })).timestamp),
      })),
  );
  const joins = [...known, ...found].sort((a, b) => a.block - b.block);
  if (problem && joins.length === 0) throw problem;
  return { joins, complete: joins.length >= count };
}
