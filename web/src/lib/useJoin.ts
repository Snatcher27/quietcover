// The one transaction that joins a round: encrypt first, check that joining is still possible, and
// only then ask the wallet. A side or an amount leaves this file only in encrypted form.
import { useZamaSDK } from '@zama-fhe/react-sdk';
import { useState } from 'react';
import type { Address, PublicClient } from 'viem';
import { usePublicClient } from 'wagmi';

import { quietCoverAbi } from './abi';
import type { Side } from './choice';
import { ADDRESSES, CHAIN } from './config';
import { minBlock, useAfterReceipt } from './contract';
import { inTime } from './inTime';
import type { Round } from './roundStatus';
import { isAbout, type Transactions } from './transactions';
import { useHere } from './useHere';
import { walletProblem } from './wallet';
import { joinObstacle, readBeforeJoin, type Obstacle } from './walletState';

export const STAGES = ['preparing', 'sealing', 'confirming', 'waiting'] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_TEXT: Record<Stage, { title: string; text: string }> = {
  preparing: { title: 'Preparing', text: 'Checking the round, and fetching the public key that locks your choice.' },
  sealing: {
    title: 'Sealing in your browser',
    text: 'Usually 5 to 15 seconds. Your side and amount do not leave this page until they are encrypted.',
  },
  confirming: {
    title: 'Confirm in your wallet',
    text: 'It shows a join with unreadable data. That is your sealed choice. If nothing shows, open your wallet.',
  },
  waiting: { title: 'Waiting for the network', text: '' },
};

/** In seconds: what sealing and confirming take, and confirming alone. */
const TO_SEAL = 20;
const TO_CONFIRM = 5;

export interface JoinProblem {
  title: string;
  text: string;
  /** Only true while joining is paused, which the page shows by itself. */
  passing?: boolean;
}

const OBSTACLES: Record<Obstacle, JoinProblem> = {
  closed: {
    title: 'Joining has just closed',
    text: 'It closed before your join could be sent. Nothing was sent and nothing was charged, and your side and amount never left this page unsealed.',
  },
  full: {
    title: 'The last place has just gone',
    text: 'Nothing was sent and nothing was charged.',
  },
  joined: { title: 'This wallet is already in the round', text: 'Nothing was sent a second time.' },
  price: {
    title: 'Joining has just been paused',
    text: 'The price fell too low, or is out of date. Nothing was sent and nothing was charged.',
    passing: true,
  },
  permission: {
    title: 'Your permission has run out',
    text: 'Nothing was sent. Give it again, then join.',
  },
};

export function useJoin(account: Address, { id, sources }: Round, tx: Transactions) {
  const sdk = useZamaSDK();
  const client = usePublicClient({ chainId: CHAIN.id }) as PublicClient;
  const afterReceipt = useAfterReceipt();
  const [working, setWorking] = useState<'preparing' | 'sealing' | null>(null);
  const [problem, setProblem] = useState<JoinProblem | null>(null);
  // Leaving the page or switching account must not bring up a wallet request later on.
  const here = useHere();

  /** Whether joining is possible at this moment, by the newest block. Says why if it is not. */
  const isPossible = async (seconds: number) => {
    const read = await readBeforeJoin(
      client,
      account,
      id,
      sources.map(({ address }) => address),
      minBlock(),
    );
    const obstacle = joinObstacle(read);
    if (!obstacle && read.cutoff - read.time < seconds) {
      setProblem({
        title: 'Too little time is left to join',
        text: 'Joining closes in a few seconds, before your join could arrive. Nothing was sent and nothing was charged.',
      });
      return false;
    }
    if (obstacle) {
      setProblem(OBSTACLES[obstacle]);
      // The page itself must know at least as much.
      void afterReceipt({ blockNumber: read.block });
    }
    return !obstacle;
  };

  const join = async (side: Side, amount: bigint) => {
    setProblem(null);
    setWorking('preparing');
    try {
      if (!(await isPossible(TO_SEAL))) return;
      await inTime(sdk.relayer.fetchFheEncryptionKeyBytes(), 45_000);
      setWorking('sealing');
      const { encryptedValues, inputProof } = await sdk.encrypt(
        {
          values: [
            { type: 'ebool', value: side === 'buy' },
            { type: 'euint64', value: amount },
          ],
          contractAddress: ADDRESSES.quietCover,
          userAddress: account,
        },
        { timeout: 60_000 },
      );
      const [sealedSide, sealedAmount] = encryptedValues;
      if (!sealedSide || !sealedAmount) throw new Error('Two sealed values were expected');
      if (!(await isPossible(TO_CONFIRM)) || !here.current) return;
      setWorking(null);
      const args = [BigInt(id), sealedSide, sealedAmount, inputProof];
      await tx.send('join', { address: ADDRESSES.quietCover, abi: quietCoverAbi, functionName: 'join', args }, id);
    } catch (error) {
      setProblem({
        title: 'Your choice could not be sealed',
        text: `${walletProblem(error, 'Zama’s network or your internet connection may be busy.')} Nothing was sent and nothing was charged. Try again.`,
      });
    } finally {
      setWorking(null);
    }
  };

  const stage: Stage | null =
    working ?? (!isAbout(tx, ['join'], id) ? null : tx.asking ? 'confirming' : tx.pending ? 'waiting' : null);
  return { stage, problem, join };
}
