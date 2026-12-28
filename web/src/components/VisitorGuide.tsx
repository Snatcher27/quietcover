import { Link } from 'react-router';

import { FAUCET_BOT, FAUCET_BOT_URL, GAS_PRICE } from '../lib/config';
import { dropOf, visitorRounds, wholeWay } from '../lib/drop';
import { DROP_SECONDS } from '../lib/feed';
import { finishedRound } from '../lib/example';
import { formatDuration, formatTbnb, formatTime } from '../lib/format';
import { OURS } from '../lib/ours';
import { joinPause, MIN_PER_SIDE, statusOf, type Round } from '../lib/roundStatus';
import { feesFor } from '../lib/walletState';
import { Window } from './ui';

/** For someone who comes alone: which round to take to see everything, and what each part of it takes. */
export function VisitorGuide({ rounds, now }: { rounds: readonly Round[]; now: number }) {
  const { join, watch } = visitorRounds(rounds, now);
  const finished = finishedRound(rounds, now);
  const isLow = watch && dropOf(watch, now)?.state === 'low';
  return (
    <section aria-labelledby="alone" className="alone">
      <Window className="panel">
        <h2 id="alone" tabIndex={-1}>
          Try the whole thing in a few minutes
        </h2>
        {!join && (
          <p>
            No round is ready for one person right now.
            {finished && (
              <>
                {' '}
                You can look at one that is over, with the record that each wallet left:{' '}
                <Link to={`/public/${String(finished.id)}`}>See finished round {finished.id}</Link>
              </>
            )}
          </p>
        )}
        {join && (
          <>
            <p>
              Round {join.id} has one place left, for you. Take it, and one person can go all the way from joining to a
              payout.
            </p>
            <ol className="alone__steps">
              <li>
                <strong>Join.</strong> Get free test money, choose a side and an amount, and seal them.
              </li>
              <li>
                <strong>Start cover.</strong> The round is full then, so you can close joining yourself. If at least{' '}
                {MIN_PER_SIDE} buyers and {MIN_PER_SIDE} investors have paid, cover starts. If not, everyone gets back
                what they paid.
              </li>
              <li>
                <strong>Open the payout.</strong> Drop the demo price for {formatDuration(DROP_SECONDS)}, and check it
                until it has been low for {formatDuration(join.lowFor)}.
              </li>
              <li>
                <strong>Collect,</strong> and open what you received. Only you can.
              </li>
            </ol>
            <p>{OURS}</p>
            <p className="fine">
              You need a browser wallet and about {formatTbnb(feesFor(wholeWay(join), GAS_PRICE), 'up')} tBNB for the
              network fees of {wholeWay(join).length} transactions. BNB Chain’s Telegram bot,{' '}
              <a href={FAUCET_BOT_URL}>{FAUCET_BOT}</a>, gives it for free. You can join until {formatTime(join.cutoff)}
              , and cover ends at {formatTime(join.expiry)}.
            </p>
            {joinPause(join, now) && (
              <p>
                <strong>Joining is paused right now.</strong> {statusOf(join, now).detail} You can get your test money
                meanwhile.
              </p>
            )}
            <Link className="button" to={`/join/${String(join.id)}`}>
              Start with round {join.id}
            </Link>
          </>
        )}
        {watch && (
          <p>
            {join ? 'Only want to look? ' : ''}Cover is already running in round {watch.id}. You can no longer join it.{' '}
            {isLow
              ? 'Its demo price is low right now, so you can help to open its payout.'
              : 'But you can drop its demo price and open its payout now.'}{' '}
            <button
              type="button"
              className="link"
              onClick={() => {
                const title = document.getElementById(`round-${String(watch.id)}`);
                title?.scrollIntoView();
                title?.focus({ preventScroll: true });
              }}
            >
              Go to round {watch.id}
            </button>
          </p>
        )}
      </Window>
    </section>
  );
}
