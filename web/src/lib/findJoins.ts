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
/** How many such pieces are asked for at once, and in all: about 9 days of blocks. */
const AT_ONCE = 4;
const MOST = 180;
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
  logIndex: Hex;
}

const topicOf = (name: 'Joined' | 'RoundCreated') => toEventSelector(getAbiItem({ abi: quietCoverAbi, name }));
const JOINED = topicOf('Joined');
const CREATED = topicOf('RoundCreated');

/**
 * The joins of a round, oldest first. `count` is how many the contract says there are, and `until` a time
 * by which all of them had happened. Searches backwards, and stops once it has them all or has reached the
 * round's creation. Not `complete` if the node gave fewer.
 */
export async function findJoins(
  client: PublicClient,
  cover: Address,
  { id, count, until }: { id: number; count: number; until: number },
): Promise<{ joins: Join[]; complete: boolean }> {
  if (count === 0) return { joins: [], complete: true };
  const end = await blockAfter(client, until);

  const logs: Log[] = [];
  let atStart = false;
  for (let piece = 0; piece < MOST && !atStart; piece += AT_ONCE) {
    const tops = Array.from({ length: AT_ONCE }, (_, i) => end - (piece + i) * (SPAN + 1)).filter((top) => top >= 0);
    const answers = await Promise.all(
      tops.map((top) =>
        client.request<{ Method: 'eth_getLogs'; Parameters: unknown[]; ReturnType: Log[] }>({
          method: 'eth_getLogs',
          params: [
            {
              address: cover,
              topics: [[JOINED, CREATED], toHex(id, { size: 32 })],
              fromBlock: toHex(Math.max(top - SPAN, 0)),
              toBlock: toHex(top),
            },
          ],
        }),
      ),
    );
    logs.push(...answers.flat());
    const joined = logs.filter(({ topics }) => topics[0] === JOINED).length;
    atStart = joined >= count || joined < logs.length || tops.length < AT_ONCE;
  }

  const joins = await Promise.all(
    logs
      .filter(({ topics }) => topics[0] === JOINED)
      .sort((a, b) => Number(a.blockNumber) - Number(b.blockNumber) || Number(a.logIndex) - Number(b.logIndex))
      .map(async ({ topics, transactionHash, blockNumber, blockTimestamp }) => ({
        who: getAddress(`0x${topics[2]?.slice(-40) ?? ''}`),
        hash: transactionHash,
        block: Number(blockNumber),
        time: Number(blockTimestamp ?? (await getBlock(client, { blockNumber: BigInt(blockNumber) })).timestamp),
      })),
  );
  return { joins, complete: joins.length >= count };
}
