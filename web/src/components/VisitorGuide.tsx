import { Link } from 'react-router';

import { DROP_SECONDS, visitorRounds } from '../lib/drop';
import { formatDuration, formatTime, timeLeft } from '../lib/format';
import { MIN_PER_SIDE, type Round } from '../lib/roundStatus';
import { Window } from './ui';

/** For someone who comes alone: which round to take to see everything, and what each part of it takes. */
export function VisitorGuide({ rounds, now }: { rounds: readonly Round[]; now: number }) {
  const { join, watch } = visitorRounds(rounds, now);
  if (!join && !watch) return null;
  return (
    <section aria-labelledby="alone" className="alone">
      <Window className="panel">
        <h2 id="alone">Here on your own? Try everything</h2>
        {join && (
          <>
            <p>
              Round {join.id} is the one to take. {join.participants} wallets are already in it, and anyone can lower
              its demo price to see a payout.
            </p>
            <ol className="alone__steps">
              <li>
                <strong>Join, a few minutes.</strong> The test money is free. Joining closes in{' '}
                {timeLeft(join.cutoff - now)}, and you can leave until then.
              </li>
              <li>
                <strong>Close joining, 2 transactions.</strong> If at least {MIN_PER_SIDE} buyers and {MIN_PER_SIDE}{' '}
                investors have paid, cover starts. If not, everyone gets back what they paid. Nobody can tell before.
              </li>
              <li>
                <strong>Open the payout, {formatDuration(join.lowFor)} or a little more.</strong> Drop the demo price
                for {formatDuration(DROP_SECONDS)} and check it until it has been low for long enough. Without a payout,
                cover runs until {formatTime(join.expiry)}.
              </li>
              <li>
                <strong>Collect, 2 transactions.</strong> One works out the amounts for everyone, the other pays you.
              </li>
            </ol>
            <Link className="button" to={`/join/${String(join.id)}`}>
              Start with round {join.id}
            </Link>
          </>
        )}
        {watch && (
          <p>
            {join ? 'No time to wait? ' : ''}Cover is already running in round {watch.id}. You can no longer join it,
            but you can drop its demo price and open its payout now.{' '}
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
