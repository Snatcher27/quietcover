import { useState } from 'react';
import type { Address, PublicClient } from 'viem';
import { usePublicClient } from 'wagmi';

import { quietCoverAbi } from '../lib/abi';
import { ADDRESSES, CHAIN } from '../lib/config';
import { chainNow, minBlock, readAtOrAfter, useRounds } from '../lib/contract';
import { formatDuration } from '../lib/format';
import { isDone, nextStep, PUBLIC_KINDS, type PublicKind } from '../lib/nextStep';
import { canCloseEarly, isDemo, isTooLate, MIN_PER_SIDE, Phase, type Round } from '../lib/roundStatus';
import { isAbout, useTransactions, type Transactions } from '../lib/transactions';
import { useFocusAfter } from '../lib/useFocusWhen';
import { useHere } from '../lib/useHere';
import { walletProblem } from '../lib/wallet';
import { useAccount } from './NetworkNotice';
import { StepPanel } from './StepPanel';
import { TransactionStatus, type Fate } from './TransactionStatus';
import { Notice } from './ui';

const CALLS = {
  close: 'closeJoining',
  finish: 'finishClosing',
  observe: 'observe',
  settle: 'settle',
  cancel: 'cancelStuck',
} as const satisfies Record<PublicKind, string>;

const BUTTONS: Record<PublicKind, string> = {
  close: 'Close joining',
  finish: 'Get the answer',
  observe: 'Check the price',
  settle: 'Work out the amounts',
  cancel: 'Cancel the round',
};

const titleOf = (step: PublicKind) => `Next step: ${BUTTONS[step].toLowerCase()}`;

function explain(step: PublicKind, round: Round): string {
  switch (step) {
    case 'close':
      return `${canCloseEarly(round) && round.readAt < round.cutoff ? 'Every place is taken, so nobody has to wait for the time to join to end' : 'The time to join is over'}. Closing lets the contract check, while everything stays sealed, whether enough people joined on both sides.`;
    case 'finish':
      return `Zama’s network opens one thing about this round: whether it has at least ${String(MIN_PER_SIDE)} buyers and ${String(MIN_PER_SIDE)} investors, as a yes or no. ${
        isTooLate(round)
          ? 'Too little time is left for cover to run, so the round will be cancelled whatever the answer is, and everyone can take back what they paid.'
          : 'If yes, cover starts. If no, the round is cancelled and everyone can take back what they paid.'
      }`;
    case 'observe':
      return `The contract reads ${isDemo(round) ? 'the demo price' : 'the price'} and updates the low-price timer. The timer only counts if checks are no more than ${formatDuration(round.maxGap)} apart.`;
    case 'settle':
      return `${round.phase === Phase.Triggered ? 'The price stayed low for long enough' : 'Cover has ended without a payout'}. The contract now works out what everyone gets, while everything stays sealed. Then everyone can collect.`;
    case 'cancel':
      return 'This round never finished closing, and 7 days have passed since its cover was due to end. Cancelling lets everyone take back exactly what they paid.';
  }
}

interface Props {
  round: Round;
  now: number;
}

/**
 * The next step of a round that anyone may take, so that no round waits for one person or script. Shows
 * nothing when no step is due, unless there is still something to say about the last one.
 */
export function MoveForward({ round, now }: Props) {
  const account = useAccount();
  const step = nextStep(round, now);
  if (account) return <WithAccount key={account} account={account} round={round} step={step} />;
  if (!step) return null;
  return (
    <StepPanel kind={step} round={round} title={titleOf(step)}>
      <p>{explain(step, round)}</p>
    </StepPanel>
  );
}

interface Note {
  title?: string;
  text: string;
}

const DONE_BY_ANOTHER: Note = { text: 'Someone has just done this step, so nothing was sent and you paid nothing.' };
const NOT_DUE: Note = {
  text: 'This step is no longer needed or possible right now, so nothing was sent and you paid nothing.',
};

/** What became of the step of the last transaction, for when the network refused it. */
function fateOf({ subject, ended }: Transactions, step: PublicKind | null): Fate {
  if (ended?.overtaken) return 'done';
  return step === subject?.kind ? 'due' : 'over';
}

function WithAccount({ account, round, step }: { account: Address; round: Round; step: PublicKind | null }) {
  const tx = useTransactions(account);
  const { id } = round;
  const mine = isAbout(tx, PUBLIC_KINDS, id);
  const { working, note, act } = useStep(round, tx);
  // The step can be gone together with its button.
  const why = useFocusAfter<HTMLParagraphElement>(note, step === null);
  const said = mine && (tx.asking ?? tx.pending ?? tx.ended ?? tx.failed) !== null;
  if (!step && !working && !note && !said) return null;
  return (
    <div className="forward-with-status">
      {step && (
        <StepPanel
          kind={step}
          round={round}
          title={titleOf(step)}
          press={{ account, tx, label: BUTTONS[step], isWorking: working !== null, act: () => void act(step) }}
        >
          <p>{explain(step, round)}</p>
        </StepPanel>
      )}
      <div role="status" className="progress-note">
        {working === 'checking' && <p>Checking that this step is still needed.</p>}
        {working === 'answer' && (
          <p>Fetching the yes or no from Zama’s network, with its proof. This usually takes about 10 seconds.</p>
        )}
        {note && !note.title && (
          <p ref={why} tabIndex={-1}>
            {note.text}
          </p>
        )}
      </div>
      {note?.title && <Notice title={note.title}>{note.text}</Notice>}
      {mine && <TransactionStatus tx={tx} fate={fateOf(tx, step)} />}
    </div>
  );
}

/** Takes one step: checks that it is still due, fetches the answer if it needs one, and asks the wallet. */
function useStep(shown: Round, tx: Transactions) {
  const { id } = shown;
  const client = usePublicClient({ chainId: CHAIN.id }) as PublicClient;
  const { refetch } = useRounds();
  const [working, setWorking] = useState<'checking' | 'answer' | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const here = useHere();
  const quietCover = { address: ADDRESSES.quietCover, abi: quietCoverAbi } as const;

  const isDue = async (step: PublicKind) => {
    const { data } = await refetch({ throwOnError: true });
    const round = data?.rounds.find((one) => one.id === id);
    if (!data || !round) throw new Error('The round could not be read');
    const due = nextStep(round, chainNow(data)) === step;
    if (!due) setNote(isDone(step, round, shown) ? DONE_BY_ANOTHER : NOT_DUE);
    return due;
  };

  const fetchAnswer = async () => {
    const read = await readAtOrAfter(
      client,
      [{ ...quietCover, functionName: 'enoughHandle', args: [BigInt(id)] }],
      minBlock(),
    );
    const [handle] = read.results;
    if (handle.status !== 'success') throw handle.error;
    const { openPublicAnswer } = await import('../lib/publicAnswer');
    return openPublicAnswer(handle.result);
  };

  const act = async (step: PublicKind) => {
    setNote(null);
    setWorking('checking');
    try {
      if (!(await isDue(step))) return;
      let args: readonly unknown[] = [BigInt(id)];
      if (step === 'finish') {
        setWorking('answer');
        args = [...args, ...(await fetchAnswer())];
        setWorking('checking');
        if (!(await isDue(step))) return;
      }
      if (!here.current) return;
      setWorking(null);
      await tx.send(step, { ...quietCover, functionName: CALLS[step], args }, id);
    } catch (error) {
      setNote({
        title: 'Nothing was sent',
        text: `${walletProblem(error, step === 'finish' ? 'Zama’s network did not give the answer yet.' : 'The round could not be checked.')} Wait a few seconds, then try again.`,
      });
    } finally {
      setWorking(null);
    }
  };
  return { working, note, act };
}
