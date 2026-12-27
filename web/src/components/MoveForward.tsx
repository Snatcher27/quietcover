import { useState } from 'react';
import type { Address, PublicClient } from 'viem';
import { usePublicClient } from 'wagmi';

import { quietCoverAbi } from '../lib/abi';
import { ADDRESSES, CHAIN, GAS, GAS_PRICE } from '../lib/config';
import { minBlock, readAtOrAfter, useRounds } from '../lib/contract';
import { formatDuration, formatTbnb } from '../lib/format';
import { isDone, nextStep, PUBLIC_KINDS, type PublicKind } from '../lib/nextStep';
import { isDemo, isTooLate, MIN_PER_SIDE, Phase, type Round } from '../lib/roundStatus';
import { isAbout, useTransactions, type Transactions } from '../lib/transactions';
import { useHere } from '../lib/useHere';
import { walletProblem } from '../lib/wallet';
import { feesFor, useWalletState } from '../lib/walletState';
import { GetAccount, useAccount } from './NetworkNotice';
import { FeeNotice, TransactionStatus, type Fate } from './TransactionStatus';
import { Button, Notice } from './ui';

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

function explain(step: PublicKind, round: Round): string {
  switch (step) {
    case 'close':
      return 'The time to join is over. Closing lets the contract check, while everything stays sealed, whether enough people joined on both sides.';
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
  return step && <Panel step={step} round={round} gasPrice={GAS_PRICE} action={<GetAccount />} />;
}

function Panel({
  step,
  round,
  gasPrice,
  action,
}: {
  step: PublicKind;
  round: Round;
  gasPrice: bigint;
  action: React.ReactNode;
}) {
  const title = `forward-${String(round.id)}`;
  return (
    <div className="forward" role="group" aria-labelledby={title}>
      <p id={title} className="forward__title">
        Next step: {BUTTONS[step].toLowerCase()}
      </p>
      <p>{explain(step, round)}</p>
      <p className="fine">
        Anyone can do this, also without having joined. The network fee is at most{' '}
        {formatTbnb(feesFor([step], gasPrice), 'up')} tBNB.
      </p>
      {action}
    </div>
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
function fateOf(kind: PublicKind, round: Round, step: PublicKind | null): Fate {
  if (isDone(kind, round)) return 'done';
  return step === kind ? 'due' : 'over';
}

function WithAccount({ account, round, step }: { account: Address; round: Round; step: PublicKind | null }) {
  const tx = useTransactions(account);
  const { id } = round;
  const mine = isAbout(tx, PUBLIC_KINDS, id);
  const { working, note, act } = useStep(round, tx);
  const said = mine && (tx.asking ?? tx.pending ?? tx.ended ?? tx.failed) !== null;
  if (!step && !working && !note && !said) return null;
  return (
    <div className="forward-with-status">
      {step && <StepPanel {...{ account, round, step, tx, act }} isWorking={working !== null} />}
      <div role="status" className="progress-note">
        {working === 'checking' && <p>Checking that this step is still needed.</p>}
        {working === 'answer' && (
          <p>Fetching the yes or no from Zama’s network, with its proof. This usually takes about 10 seconds.</p>
        )}
        {note && !note.title && <p>{note.text}</p>}
      </div>
      {note?.title && <Notice title={note.title}>{note.text}</Notice>}
      {mine && <TransactionStatus tx={tx} fate={fateOf(tx.subject?.kind as PublicKind, round, step)} />}
    </div>
  );
}

function StepPanel({
  account,
  round,
  step,
  tx,
  act,
  isWorking,
}: {
  account: Address;
  round: Round;
  step: PublicKind;
  tx: Transactions;
  act: (step: PublicKind) => Promise<void>;
  isWorking: boolean;
}) {
  const { state: wallet } = useWalletState(account, round.id);
  const gasPrice = wallet?.gasPrice ?? GAS_PRICE;
  const sending = tx.asking !== null || tx.pending !== null;
  const isWaiting = !sending && wallet?.busy === true;
  const action =
    wallet && !sending && wallet.tbnb < GAS[step] * gasPrice ? (
      <FeeNotice wallet={wallet} coming={[step]} />
    ) : (
      <>
        <Button busy={isWorking || sending || isWaiting} onClick={() => void act(step)}>
          {BUTTONS[step]}
        </Button>
        {isWaiting && <p className="fine">Your wallet still has a transaction waiting to go through.</p>}
      </>
    );
  return <Panel step={step} round={round} gasPrice={gasPrice} action={action} />;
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
    const due = nextStep(round, data.time) === step;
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
