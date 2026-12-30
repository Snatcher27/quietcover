// The yes or no that a round needs to finish closing. Zama's SDK is loaded only when someone asks for it.
import type { PublicClient } from 'viem';

import { quietCoverAbi } from './abi';
import { ADDRESSES } from './config';
import { minBlock, readAtOrAfter } from './contract';

/** Whether enough people joined round `id` on both sides, with the proof that the contract checks. */
export async function fetchAnswer(client: PublicClient, id: number) {
  const { results } = await readAtOrAfter(
    client,
    [{ address: ADDRESSES.quietCover, abi: quietCoverAbi, functionName: 'enoughHandle', args: [BigInt(id)] }],
    minBlock(),
  );
  const [handle] = results;
  if (handle.status !== 'success') throw handle.error;
  const { openPublicAnswer } = await import('./publicAnswer');
  return openPublicAnswer(handle.result);
}
