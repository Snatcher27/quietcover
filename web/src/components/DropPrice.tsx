import { useState, type RefObject } from 'react';
import type { Address } from 'viem';

import { publicDemoFeedAbi } from '../lib/abi';
import { PUBLIC_DEMO_FEED } from '../lib/config';
import { chainNow, useRounds } from '../lib/contract';
import { DROP_SECONDS, dropOf, DROPPED_PRICE, NORMAL_PRICE, type Drop } from '../lib/drop';
import { formatDuration, formatPrice, timeLeft } from '../lib/format';
import type { Round } from '../lib/roundStatus';
import { isAbout, useTransactions, type Transactions } from '../lib/transactions';
import { useFocusAfter } from '../lib/useFocusWhen';
import { useHere } from '../lib/useHere';
import { walletProblem } from '../lib/wallet';
import { useAccount } from './NetworkNotice';
import { StepPanel } from './StepPanel';
import { TransactionStatus } from './TransactionStatus';
import { Notice } from './ui';

interface Props {
  round: Round;
  now: number;
}

/**
 * Lets anyone see a payout without waiting for a real loss of value: it lowers the demo price, and leads through the
 * price checks until the payout opens. Only for rounds whose price is the feed that anyone can lower.
 */
export function DropPrice({ round, now }: Props) {
  const account = useAccount();
  const drop = dropOf(round, now);
  if (account) return <WithAccount key={account} {...{ account, round, now, drop }} />;
  if (!drop) return null;
  return drop.state === 'ready' ? (
    <StepPanel kind="drop" round={round} title={TITLE}>
      <Explain round={round} />
    </StepPanel>
  ) : (
    <State {...{ round, now, drop }} />
  );
}

const TITLE = 'See a payout: drop the demo price';

/** The fewest price checks that can show the price low for long enough. */
const checksFor = ({ lowFor, maxGap }: Round) => 1 + Math.ceil(lowFor / maxGap);

const Explain = ({ round }: { round: Round }) => (
  <>
    <p>
      This lowers the demo price to {formatPrice(DROPPED_PRICE)} for {formatDuration(DROP_SECONDS)}. Then it goes back
      to {formatPrice(NORMAL_PRICE)} by itself. It is one price for all demo rounds that use it, so it falls for all of
      them.
    </p>
    <p>
      The payout opens once price checks have shown it low for {formatDuration(round.lowFor)}. That takes at least{' '}
      {checksFor(round)} checks, no more than {formatDuration(round.maxGap)} apart, and each is a transaction of its
      own. This page tells you when to press.
    </p>
  </>
);

function WithAccount({ account, round, now, drop }: Props & { account: Address; drop: Drop | null }) {
  const tx = useTransactions(account);
  const { isChecking, note, act } = useDrop(round.id, tx);
  const mine = isAbout(tx, ['drop'], round.id);
  // The note first: it is about the last press, while `ended` may still be about an earlier drop.
  const heading = useFocusAfter<HTMLParagraphElement>(
    note ?? (mine ? tx.ended : null),
    drop !== null && drop.state !== 'ready',
  );
  const next = useFocusAfter<HTMLParagraphElement>(
    isAbout(tx, ['observe'], round.id) ? tx.ended : null,
    drop?.state === 'low' && isWaiting(drop, now),
  );
  // How the last drop went matters only until the round has moved on.
  if (!drop) return null;
  const isLow = drop.state === 'low';
  return (
    <div className="forward-with-status">
      {drop.state === 'ready' ? (
        <StepPanel
          kind="drop"
          round={round}
          title={TITLE}
          press={{ account, tx, label: 'Drop the demo price', isWorking: isChecking, act: () => void act() }}
        >
          <Explain round={round} />
        </StepPanel>
      ) : (
        <State {...{ round, now, drop, heading, next }} />
      )}
      <div role="status" className="progress-note">
        {isChecking && <p>Checking that the price can be lowered now.</p>}
        {note && !note.title && <p>{note.text}</p>}
      </div>
      {note?.title && <Notice title={note.title}>{note.text}</Notice>}
      {mine && (isLow || tx.ended?.how !== 'success') && (
        <TransactionStatus tx={tx} fate={tx.ended?.overtaken ? 'done' : drop.state === 'ready' ? 'due' : 'over'} />
      )}
    </div>
  );
}

function State({
  round,
  now,
  drop,
  heading,
  next,
}: Props & {
  drop: Exclude<Drop, { state: 'ready' }>;
  heading?: RefObject<HTMLParagraphElement | null>;
  next?: RefObject<HTMLParagraphElement | null>;
}) {
  const id = `drop-${String(round.id)}`;
  const isLow = drop.state === 'low';
  const title = isLow
    ? `The demo price is ${formatPrice(DROPPED_PRICE)} for another ${timeLeft(drop.until - now)}`
    : drop.state === 'rest'
      ? `The demo price can be dropped again in ${timeLeft(drop.nextAt - now)}`
      : 'Too late to see a payout in this round';
  return (
    <div className="forward" role="group" aria-labelledby={id}>
      <p id={id} className="forward__title" ref={heading} tabIndex={-1}>
        {title}
      </p>
      {isLow ? (
        <Low {...{ round, now, drop, next }} />
      ) : drop.state === 'rest' ? (
        <p>
          The last drop is over, and the price is back at {formatPrice(NORMAL_PRICE)}. It rests before the next one.
        </p>
      ) : (
        <p>
          Cover ends in {timeLeft(round.expiry - now)}. That is not enough for a new drop and the{' '}
          {formatDuration(round.lowFor)} of low prices a payout needs. When cover ends, the round will most likely
          finish without one.
        </p>
      )}
    </div>
  );
}

type LowDrop = Extract<Drop, { state: 'low' }>;

/** Between two checks, when the button for them is gone. */
const isWaiting = ({ checkAt, canFinish }: LowDrop, now: number) => canFinish && checkAt !== null && now < checkAt;

function Low({ round, now, drop, next }: Props & { drop: LowDrop; next?: RefObject<HTMLParagraphElement | null> }) {
  const { proven, checkAt, deadline, canFinish, canRestart, nextAt, again } = drop;
  if (!canFinish) {
    return (
      <p>
        Too little time is left to show it low for {formatDuration(round.lowFor)}.{' '}
        {again
          ? `It can be dropped again in ${timeLeft(nextAt - now)}.`
          : 'This round ends before another drop could lead to a payout, so it will most likely finish without one.'}
      </p>
    );
  }
  const shown = `Shown low for ${formatDuration(proven)} of the ${formatDuration(round.lowFor)} needed`;
  return (
    <>
      <p>{shown}.</p>
      <progress className="proven" max={round.lowFor} value={proven} aria-label={shown} />
      {checkAt === null || deadline === null ? (
        <p>
          <strong>Check the price now.</strong> The first check starts the timer.
        </p>
      ) : isWaiting(drop, now) ? (
        <p ref={next} tabIndex={-1}>
          <strong>Next check in {timeLeft(checkAt - now)}.</strong> Stay on this page. The button appears below.
        </p>
      ) : (
        <p>
          <strong>Check the price now.</strong> Your transaction must arrive within {timeLeft(deadline - now)}. After
          that, {canRestart ? 'the timer starts again from zero.' : 'this drop can no longer open the payout.'}
        </p>
      )}
    </>
  );
}

interface Note {
  title?: string;
  text: string;
}

/** Lowers the price, once it is certain that it can be lowered now. */
function useDrop(id: number, tx: Transactions) {
  const { refetch } = useRounds();
  const [isChecking, setIsChecking] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const here = useHere();

  const act = async () => {
    setNote(null);
    setIsChecking(true);
    try {
      const { data } = await refetch({ throwOnError: true });
      const round = data?.rounds.find((one) => one.id === id);
      if (!data || !round || !PUBLIC_DEMO_FEED) throw new Error('The round could not be read');
      const state = dropOf(round, chainNow(data))?.state;
      if (state !== 'ready') {
        const why =
          state === 'low'
            ? 'Someone has just lowered the price'
            : 'The price cannot be lowered for this round right now';
        setNote({ text: `${why}, so nothing was sent and you paid nothing.` });
        return;
      }
      if (!here.current) return;
      setIsChecking(false);
      await tx.send('drop', { address: PUBLIC_DEMO_FEED, abi: publicDemoFeedAbi, functionName: 'drop', args: [] }, id);
    } catch (error) {
      setNote({
        title: 'Nothing was sent',
        text: `${walletProblem(error, 'The price could not be checked.')} Wait a few seconds, then try again.`,
      });
    } finally {
      setIsChecking(false);
    }
  };
  return { isChecking, note, act };
}
