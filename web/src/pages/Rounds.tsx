import { Link } from 'react-router';

import { DropPrice } from '../components/DropPrice';
import { MoveForward } from '../components/MoveForward';
import { RoundCard } from '../components/RoundCard';
import { Drawing } from '../components/Scene';
import { Button, Loading, Notice } from '../components/ui';
import { DEMO_HELPER } from '../lib/config';
import { useChainNow, useRounds, type Snapshot } from '../lib/contract';
import { visitorRound } from '../lib/drop';
import { formatTime } from '../lib/format';
import { isFailing } from '../lib/isFailing';
import { currentStep, isDemo, statusOf, takesJoins, type Round } from '../lib/roundStatus';

const isOver = (round: Round, now: number) => currentStep(round, now) === 'collect';

/** Real rounds first, then those that can be joined, then the newest. */
const byInterest = (now: number) => (a: Round, b: Round) =>
  Number(isDemo(a)) - Number(isDemo(b)) || Number(takesJoins(b, now)) - Number(takesJoins(a, now)) || b.id - a.id;

/** The one thing to do about a round. */
function Action({ round, now }: { round: Round; now: number }) {
  const id = String(round.id);
  if (DEMO_HELPER && visitorRound([round], now)) {
    return (
      <Link className="button button--quiet" to={`/try/${id}`}>
        Try round {id}
      </Link>
    );
  }
  if (takesJoins(round, now)) {
    return (
      <Link className="button button--quiet" to={`/join/${id}`}>
        {statusOf(round, now).tone === 'open' ? 'Join' : 'Get ready for'} round {id}
      </Link>
    );
  }
  return round.participants > 0 ? (
    <Link className="button button--quiet" to={`/public/${id}`}>
      See public record {id}
    </Link>
  ) : null;
}

function RoundList({ snapshot }: { snapshot: Snapshot }) {
  const now = useChainNow(snapshot.offset);
  const { rounds, unread } = snapshot;
  if (rounds.length + unread.length === 0) {
    return <p className="empty">There are no rounds yet. The first one will appear here as soon as it is created.</p>;
  }
  const sorted = [...rounds].sort(byInterest(now));
  const [open, over] = [sorted.filter((round) => !isOver(round, now)), sorted.filter((round) => isOver(round, now))];
  const card = (round: Round) => (
    <RoundCard key={round.id} round={round} now={now} action={<Action round={round} now={now} />}>
      <DropPrice round={round} now={now} />
      <MoveForward round={round} now={now} />
    </RoundCard>
  );
  return (
    <div className="group">
      {!open.some((round) => takesJoins(round, now)) && (
        <p className="empty">
          {unread.length === 0
            ? 'No round is open to join right now.'
            : 'Some rounds could not be read just now, so one of them may be open to join.'}
        </p>
      )}
      {open.map(card)}
      {unread.length > 0 && (
        <p className="empty">
          {unread.length === 1 ? 'Round' : 'Rounds'} {unread.join(', ')} could not be read just now.
        </p>
      )}
      {over.length > 0 && (
        <details className="finished">
          <summary>
            {over.length} finished {over.length === 1 ? 'round' : 'rounds'}
          </summary>
          <div className="group">{over.map(card)}</div>
        </details>
      )}
      <Rules />
      <p className="section__next">
        <Link to="/privacy">What is public, and what is sealed</Link>
      </p>
    </div>
  );
}

export default function Rounds() {
  const query = useRounds();
  const { data, isFetching, refetch } = query;
  const failing = isFailing(query);
  const retry = (
    <Button busy={isFetching} onClick={() => void refetch()}>
      {isFetching ? 'Trying again' : 'Try again'}
    </Button>
  );
  return (
    <div className="page join">
      <header className="head">
        <div>
          <h1>Rounds</h1>
          <p>In a round, some people buy protection, and others put up the money that pays them.</p>
        </div>
        <Drawing />
      </header>
      {failing &&
        (data ? (
          <Notice title="BNB testnet is not answering" action={retry}>
            Prices and statuses below are from {formatTime(data.time)} and may have changed.
          </Notice>
        ) : (
          <Notice title="The rounds could not be loaded" action={retry}>
            BNB testnet did not answer. Check your internet connection, then try again.
          </Notice>
        ))}
      {data ? <RoundList snapshot={data} /> : !failing && <Loading what="the rounds" />}
    </div>
  );
}

/** Everything someone may want to know about the terms before joining, for those who look for it. */
function Rules() {
  return (
    <details className="rules">
      <summary>How a round works</summary>
      <ol className="how how--rules">
        <li>
          <h3>Join</h3>
          <p>
            Buyers pay a small price for protection, called the premium. Investors put in the money that would pay them.
            Both use the same transaction, and your browser encrypts your side and amount before sending it. Nobody can
            join while the price is already low, or out of date.
          </p>
        </li>
        <li>
          <h3>Check</h3>
          <p>
            A round needs at least 3 buyers and 3 investors, and enough time left for protection to run. If not, it is
            cancelled and everyone gets back what they paid. If buyers ask for more protection than investors can pay,
            each gets the same share of what they asked for, and what they paid for the rest back.
          </p>
        </li>
        <li>
          <h3>Protection runs</h3>
          <p>
            The price is checked again and again. If it stays at or below the limit for the full time, the round pays
            out. That full time must pass before protection ends. A check above the limit, or too long between two
            checks, restarts the timer.
          </p>
        </li>
        <li>
          <h3>Collect</h3>
          <p>
            After a payout, buyers receive their protection and investors share what is left. Without one, investors get
            their money back plus what buyers paid. Your money is locked until the round is finished or cancelled. If
            the check never completes, anyone can cancel the round 7 days after protection was due to end.
          </p>
        </li>
      </ol>
    </details>
  );
}
