// Writes src/lib/recordedJoins.json: who joined which round of the contract in deployments/97.json, from its public
// log on BNB testnet. It only reads. Run `npm run joins` before a release, and `npm run joins -- 151018000` with a
// block just before the contract was created when it is new.
import { readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, getAbiItem, getAddress, http, type Address } from 'viem';
import { bscTestnet } from 'viem/chains';

import { quietCoverAbi } from '../src/lib/abi.ts';
import type { Join } from '../src/lib/findJoins.ts';

const file = new URL('../src/lib/recordedJoins.json', import.meta.url);
const read = (url: URL) => JSON.parse(readFileSync(url, 'utf8')) as unknown;
const { quietCover } = read(new URL('../../deployments/97.json', import.meta.url)) as { quietCover: Address };
const before = read(file) as { quietCover: string; upTo: number; rounds: Record<string, Join[]> };

const isSame = before.quietCover === quietCover;
const start = isSame ? before.upTo + 1 : Number(process.argv[2]);
if (!Number.isInteger(start)) throw new Error('This contract is new: give a block from just before it was created.');
const rounds = isSame ? before.rounds : {};

const client = createPublicClient({
  chain: bscTestnet,
  transport: http('https://bsc-testnet-rpc.publicnode.com', { retryCount: 5, timeout: 20_000 }),
});
const upTo = Number(await client.getBlockNumber()) - 100;
for (let from = start; from <= upTo; from += 9_900) {
  const logs = await client.getLogs({
    address: quietCover,
    event: getAbiItem({ abi: quietCoverAbi, name: 'Joined' }),
    fromBlock: BigInt(from),
    toBlock: BigInt(Math.min(from + 9_899, upTo)),
    strict: true,
  });
  for (const { args, transactionHash, blockNumber } of logs) {
    const { timestamp } = await client.getBlock({ blockNumber });
    (rounds[String(args.id)] ??= []).push({
      who: getAddress(args.who),
      hash: transactionHash,
      block: Number(blockNumber),
      time: Number(timestamp),
    });
  }
}
writeFileSync(file, `${JSON.stringify({ quietCover, upTo, rounds }, null, 2)}\n`);
console.log(`${String(Object.values(rounds).flat().length)} joins up to block ${String(upTo)}`);
