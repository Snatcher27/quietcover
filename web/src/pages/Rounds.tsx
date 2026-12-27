import { useEffect, useState } from 'react';

import { RoundCard } from '../components/RoundCard';
import { Button, Envelope, Notice, Sealed, Window } from '../components/ui';
import { useChainNow, useRounds, type Snapshot } from '../lib/contract';
import { formatTime } from '../lib/format';
import { currentStep, isDemo, type Round } from '../lib/roundStatus';

const GROUPS = ['Joining now', 'Under way', 'Finished'] as const;

function groupOf(round: Round, now: number): (typeof GROUPS)[number] {
  const step = currentStep(round, now);
  return step === 'join' ? 'Joining now' : step === 'collect' ? 'Finished' : 'Under way';
}

/** Demo rounds are short and add up, so older finished ones wait behind a button. */
const FINISHED_SHOWN = 3;

function Loading() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSlow(true);
    }, 8000);
    return () => {
      clearTimeout(timer);
    };
  }, []);
  return (
    <div className="envelope envelope--loading tint tint--0">
      <Window>
        <p role="status">
          Reading the rounds from BNB testnet.
          {slow && ' This is taking longer than usual. The network may be busy.'}
        </p>
      </Window>
    </div>
  );
}

/** Real rounds first, then the newest. */
const byInterest = (a: Round, b: Round) => Number(isDemo(a)) - Number(isDemo(b)) || b.id - a.id;

/** `failing`: the chain does not answer, so time stands still at the last read. */
function RoundList({ snapshot, failing }: { snapshot: Snapshot; failing: boolean }) {
  const chainNow = useChainNow(snapshot.offset);
  const now = failing ? snapshot.time : chainNow;
  const [showAll, setShowAll] = useState(false);
  const { rounds: all, unread } = snapshot;
  if (all.length + unread.length === 0) {
    return <p className="empty">There are no rounds yet. The first one will appear here as soon as it is created.</p>;
  }
  const groups = GROUPS.map((title, index) => {
    const rounds = all.filter((round) => groupOf(round, now) === title).sort(byInterest);
    const shown = title === 'Finished' && !showAll ? rounds.slice(0, FINISHED_SHOWN) : rounds;
    const hidden = rounds.length - shown.length;
    if (rounds.length === 0 && title !== 'Joining now') return null;
    return (
      <section key={title} aria-labelledby={`group-${String(index)}`} className="group">
        <h2 id={`group-${String(index)}`}>{title}</h2>
        {rounds.length === 0 && <p className="empty">No round is open to join right now.</p>}
        {shown.map((round) => (
          <RoundCard key={round.id} round={round} now={now} />
        ))}
        {hidden > 0 && (
          <Button
            quiet
            onClick={() => {
              setShowAll(true);
            }}
          >
            Show {hidden} older {hidden === 1 ? 'round' : 'rounds'}
          </Button>
        )}
      </section>
    );
  });
  return (
    <>
      {groups}
      {unread.length > 0 && (
        <p className="empty">
          {unread.length === 1 ? 'Round' : 'Rounds'} {unread.join(', ')} could not be read just now.
        </p>
      )}
    </>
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
        {data ? <RoundList snapshot={data} failing={failing} /> : !failing && <Loading />}
        <HowItWorks />
        <Privacy />
      </div>
    </>
  );
}

function Hero() {
  return (
    <div className="hero tint tint--hero">
      <div className="page hero__row">
        <Window className="hero__pitch">
          <h1>Cover for the day a stablecoin slips. Your amounts stay sealed.</h1>
          <p>
            Buy cover, and get paid if USDT stays low for long enough. Or invest, and earn the premiums for putting up
            the money that pays those buyers. Nobody can see which one you chose, or for how much.
          </p>
          <p className="hero__test">
            <strong>This is a test version.</strong> It runs on BNB testnet with free test tokens. No real money is
            involved.
          </p>
        </Window>
        <div role="group" aria-labelledby="slip-title">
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

function HowItWorks() {
  return (
    <section className="section" aria-labelledby="how">
      <h2 id="how">How a round works</h2>
      <ol className="how">
        <li>
          <h3>Join</h3>
          <p>
            Buyers pay a small premium for cover. Investors put in the money that would pay them. Both use the same
            transaction, and your browser encrypts your side and amount before sending it.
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
    </section>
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
      <div className="notes">
        <div>
          <h3>How it works while sealed</h3>
          <p>
            The contract adds up the totals, checks that cover never exceeds the money behind it, and works out every
            payout on the encrypted numbers. It never opens them, and no one, including us, can change it to let someone
            in.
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
            cover is only partly filled, you learn the share every buyer got. Someone who controlled every other wallet
            in a round could estimate your amount.
          </p>
        </div>
      </div>
    </section>
  );
}
