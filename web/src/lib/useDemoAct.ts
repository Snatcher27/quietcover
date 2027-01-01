import { useState } from 'react';
import type { Hex, PublicClient } from 'viem';
import { usePublicClient } from 'wagmi';

import { demoHelperAbi, quietCoverAbi } from './abi';
import { fetchAnswer } from './answer';
import { ADDRESSES, CHAIN, pairOf } from './config';
import { chainNow, useRounds } from './contract';
import { afterJoining } from './demo';
import { Phase } from './roundStatus';
import type { Transactions } from './transactions';
import { useHere } from './useHere';
import { walletProblem } from './wallet';

const quietCover = { address: ADDRESSES.quietCover, abi: quietCoverAbi } as const;
const MOVED =
  'The round has moved on in the meantime, so nothing was sent and you paid nothing. This page has caught up.';

/** Takes steps 4 to 8 of the demo in round `id`: checks that the step is still the one to take, then asks the wallet. */
export function useDemoAct(id: number, tx: Transactions) {
  const client = usePublicClient({ chainId: CHAIN.id }) as PublicClient;
  const { refetch } = useRounds();
  const [working, setWorking] = useState<'checking' | 'zama' | null>(null);
  const [note, setNote] = useState<{ failed: boolean; text: string } | null>(null);
  const here = useHere();

  /** The round as it is now, if `number` is still the step to take. */
  const check = async (number: number) => {
    const { data } = await refetch({ throwOnError: true });
    const round = data?.rounds.find((one) => one.id === id);
    if (!data || !round) throw new Error('The round could not be read');
    const step = afterJoining(round, chainNow(data));
    if (step.number === number && !step.wait) return { round, step };
    setNote({ failed: false, text: MOVED });
    return null;
  };

  const act = async (number: number) => {
    setNote(null);
    setWorking('checking');
    try {
      let now = await check(number);
      let answer: readonly [Hex, Hex] = ['0x', '0x'];
      if (now?.step.advance && now.round.phase === Phase.Closing) {
        setWorking('zama');
        answer = await fetchAnswer(client, id);
        setWorking('checking');
        now = await check(number);
      }
      if (!now || !here.current) return;
      setWorking(null);
      const { advance } = now.step;
      const helper = pairOf(now.round)?.helper;
      if (advance && helper) {
        const args = [BigInt(id), advance.dropPrice, ...answer];
        await tx.send(advance.kind, { address: helper, abi: demoHelperAbi, functionName: 'advance', args }, id);
      } else if (number === 4) {
        await tx.send('close', { ...quietCover, functionName: 'closeJoining', args: [BigInt(id)] }, id);
      } else if (number === 8) {
        await tx.send('collect', { ...quietCover, functionName: 'collect', args: [BigInt(id)] }, id);
      }
    } catch (error) {
      setNote({
        failed: true,
        text: `${walletProblem(error, 'The network did not answer in time.')} Wait a few seconds, then try again.`,
      });
    } finally {
      setWorking(null);
    }
  };
  return { working, note, act };
}
