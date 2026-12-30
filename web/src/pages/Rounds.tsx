import { Link } from 'react-router';

import { DropPrice } from '../components/DropPrice';
import { MoveForward } from '../components/MoveForward';
import { RoundCard } from '../components/RoundCard';
import { Button, Envelope, Loading, Notice, Sealed, Window } from '../components/ui';
import { DEMO_HELPER } from '../lib/config';
import { useChainNow, useRounds, type Snapshot } from '../lib/contract';
import { visitorRound } from '../lib/drop';
import { formatTime } from '../lib/format';
import { currentStep, isDemo, statusOf, takesJoins, type Round } from '../lib/roundStatus';
import { useUnfinishedDemo } from '../lib/useUnfinishedDemo';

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
    <section aria-labelledby="open" className="group">
      <h2 id="open">Open rounds</h2>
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
    </section>
  );
}

export function Rounds() {
  const { data, error, errorUpdateCount, isFetching, refetch } = useRounds();
  // Trying again clears the error, but the message must stay until there is an answer.
  const failing = error !== null || (!data && errorUpdateCount > 0);
  const retry = (
    <Button busy={isFetching} onClick={() => void refetch()}>
      {isFetching ? 'Trying again' : 'Try again'}
    </Button>
  );
  return (
    <>
      <Hero />
      <div className="page">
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
        <Privacy />
      </div>
    </>
  );
}

function Hero() {
  const unfinished = useUnfinishedDemo();
  return (
    <div className="hero tint tint--hero">
      <div className="page hero__row">
        <Window className="hero__pitch">
          <h1>Cover for the day a stablecoin slips. Your amounts stay sealed.</h1>
          <p>
            A test version on BNB testnet: buy cover with free test money, let the price fall, and collect a payout that
            is encrypted on the chain.
          </p>
          <div className="hero__acts">
            {unfinished === undefined ? (
              <Link className="button" to="/try">
                Try it
              </Link>
            ) : (
              <Link className="button" to={`/try/${String(unfinished.id)}`}>
                Continue the demo
              </Link>
            )}
            <Link className="button button--quiet" to="/tour">
              See how it works
            </Link>
          </div>
        </Window>
        <div role="group" aria-labelledby="slip-title" className="hero__slip">
          <p id="slip-title" className="slip-title">
            What the public sees when you join
          </p>
          <dl className="slip">
            <div>
              <dt>Your wallet address</dt>
              <dd>Visible</dd>
            </div>
            <div>
              <dt>The round and the time</dt>
              <dd>Visible</dd>
            </div>
            <div>
              <dt>Buying or investing</dt>
              <dd>
                <Sealed />
              </dd>
            </div>
            <div>
              <dt>Your amount</dt>
              <dd>
                <Sealed />
              </dd>
            </div>
          </dl>
        </div>
      </div>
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
            Buyers pay a small premium for cover. Investors put in the money that would pay them. Both use the same
            transaction, and your browser encrypts your side and amount before sending it. Nobody can join while the
            price is already low, or out of date.
          </p>
        </li>
        <li>
          <h3>Check</h3>
          <p>
            A round needs at least 3 buyers and 3 investors, and enough time left for cover to run. If not, it is
            cancelled and everyone gets back what they paid. If buyers ask for more cover than investors can pay, each
            gets the same share of what they asked for, and the unused premium back.
          </p>
        </li>
        <li>
          <h3>Cover runs</h3>
          <p>
            The price is checked again and again. If it stays at or below the trigger for the full time, the round pays
            out. That full time must pass before cover ends. A check above the trigger, or too long between two checks,
            restarts the timer.
          </p>
        </li>
        <li>
          <h3>Collect</h3>
          <p>
            After a payout, buyers receive their cover and investors share what is left. Without one, investors get
            their money back plus the premiums. Your money is locked until the round is finished or cancelled. If the
            check never completes, anyone can cancel the round 7 days after cover was due to end.
          </p>
        </li>
      </ol>
    </details>
  );
}

function Privacy() {
  return (
    <section className="section" aria-labelledby="privacy">
      <h2 id="privacy">What is public, and what is sealed</h2>
      <div className="privacy">
        <div className="window">
          <h3>Anyone can see</h3>
          <ul>
            <li>Your wallet address, and when you joined and collected</li>
            <li>The terms of each round, its price checks and its outcome</li>
            <li>Whether at least 3 buyers and 3 investors joined, as a yes or no</li>
            <li>Any amount of ordinary test USDC you make private, or turn back into ordinary test USDC</li>
          </ul>
        </div>
        <Envelope className="privacy__sealed">
          <Window>
            <h3>Only you can open</h3>
            <ul>
              <li>Whether you bought cover or invested</li>
              <li>Your amount and your premium</li>
              <li>How much cover you got, and your payout</li>
            </ul>
          </Window>
          <Window>
            <h3>Nobody is allowed to open</h3>
            <ul>
              <li>The total cover, investments and premiums in a round</li>
              <li>How many buyers and how many investors joined</li>
            </ul>
          </Window>
        </Envelope>
      </div>
      <details>
        <summary>Who holds the key, and what can still be worked out</summary>
        <div className="notes">
          <div>
            <h3>How it works while sealed</h3>
            <p>
              The contract adds up the totals, checks that cover never exceeds the money behind it, and works out every
              payout on the encrypted numbers. It never opens them, and no one, including us, can change it to let
              someone in.
            </p>
          </div>
          <div>
            <h3>Who holds the key</h3>
            <p>
              Zama’s network does, split between its operators. They open a value only for someone the contract allows,
              and you prove that is you with a wallet signature. You are trusting that enough of them do not break this
              rule together. Private balances are kept by Zama’s test token, which Zama can update.
            </p>
          </div>
          <div>
            <h3>What can still be worked out</h3>
            <p>
              If you invest, your own return shows quite exactly how the round’s premiums, or its payouts, compare with
              all the money invested. When amounts are round numbers, that can be enough to estimate the totals. If your
              cover is only partly filled, you learn the share every buyer got. Someone who controlled every other
              wallet in a round could estimate your amount. In a demo round with one place left, that is us: the six
              wallets already in it are ours, so we can work out the side, and nearly the amount, of a visitor who is
              the only other one.
            </p>
          </div>
        </div>
      </details>
    </section>
  );
}
