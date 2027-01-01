import type { ReactNode } from 'react';

import { ADDRESSES, explorerUrl } from '../lib/config';
import { publicFeedOf } from '../lib/drop';
import { DROP_SECONDS, priceAt } from '../lib/feed';
import { formatAmount, formatDuration, formatPrice, formatRate, formatTime, premiumFor, timeLeft } from '../lib/format';
import {
  currentStep,
  isDemo,
  isTooLate,
  MIN_PER_SIDE,
  Phase,
  sourceHealth,
  statusOf,
  timerText,
  type PriceSource,
  type Round,
  type Step,
} from '../lib/roundStatus';
import { shortAddress } from '../lib/wallet';
import { DemoBadge, Price, Sealed } from './ui';

function sourceName({ address, demo, droppedUntil }: PriceSource): string {
  if (droppedUntil !== undefined) return 'a demo price that anyone can lower';
  if (address === ADDRESSES.chainlinkSource) return 'Chainlink';
  return demo ? 'a demo price, set by hand' : shortAddress(address);
}

const HEALTH = { fresh: 'Fresh.', stale: 'Out of date.', broken: 'Not usable.' };

/** The latest price from one source, and whether it can be used. `needed`: the round is checking it. */
function SourcePrice({
  source,
  coin,
  needed,
  now,
}: {
  source: PriceSource;
  coin: string;
  needed: boolean;
  now: number;
}) {
  const health = sourceHealth(source);
  const { updatedAt, maxAge, readAt } = source;
  const price8 = priceAt(source, now);
  return (
    <div className="source">
      <p className="source__title">{coin} price now</p>
      <p className="source__price">
        {health !== 'broken' && price8 ? <Price price8={price8} demo={source.demo} /> : 'No price'}
      </p>
      <p className={`health health--${health}`}>
        <strong>{HEALTH[health]}</strong>{' '}
        {health === 'broken'
          ? 'This source gave no usable price.'
          : `Updated ${timeLeft(readAt - (updatedAt ?? readAt))} ago.`}
        {health === 'stale' && ` The limit is ${formatDuration(maxAge)}.`}
        {health !== 'fresh' && needed && ' The round cannot be checked until this source updates.'}
      </p>
      <p>
        From <a href={explorerUrl(source.address)}>{sourceName(source)}</a>
      </p>
    </div>
  );
}

function sourceNote(round: Round): string {
  if (publicFeedOf(round)) {
    return `Anyone can lower this price for ${formatDuration(DROP_SECONDS)} to show how a payout works. It is not the real ${round.coin} price.`;
  }
  if (isDemo(round)) {
    return `This price is set by hand to show how a payout works. It is not the real ${round.coin} price.`;
  }
  const [only, ...others] = round.sources;
  if (!only || others.length > 0) return 'A payout needs every source to be fresh and low at the same time.';
  return `This round relies on one source, ${sourceName(only)}. A wrong price there could cause a payout or block one.`;
}

const STEPS: { step: Step; label: string }[] = [
  { step: 'join', label: 'Join' },
  { step: 'check', label: 'Check' },
  { step: 'cover', label: 'Protection runs' },
  { step: 'collect', label: 'Collect' },
];

function Steps({ round, now }: { round: Round; now: number }) {
  const current = currentStep(round, now);
  // Between two steps, nothing is current: the one to come is marked instead.
  const next = current === 'settling' ? 'collect' : undefined;
  const cancelled = round.phase === Phase.Cancelled;
  const expiry = formatTime(round.expiry);

  const join = () => {
    const cutoff = formatTime(round.cutoff);
    if (current === 'join') return `Until ${cutoff}${round.closeWhenFull ? ', or once every place is taken' : ''}`;
    if (round.phase === Phase.Joining && now < round.cutoff) return 'Every place is taken';
    // Nothing on the chain says when it was closed.
    if (round.closeWhenFull && round.participants >= round.maxParticipants) return 'Closed when it was full';
    return `Closed ${cutoff}`;
  };
  const check = () => {
    if (current === 'join') return 'When joining closes';
    if (current === 'check') return 'Waiting for the result';
    return cancelled ? 'Round cancelled' : 'Passed';
  };
  const cover = () => {
    if (cancelled) return 'Did not run';
    if (round.triggered) return 'Ended early by a payout';
    if (current === 'check') return isTooLate(round) ? 'Will not run' : `If the check passes, until ${expiry}`;
    return `${now < round.expiry ? 'Until' : 'Ended'} ${expiry}`;
  };
  const when: Record<Step, string> = {
    join: join(),
    check: check(),
    cover: cover(),
    collect: cancelled ? 'Refunds are ready' : current === 'collect' ? 'Ready now' : 'Once amounts are worked out',
  };
  return (
    <ol className="steps">
      {STEPS.map(({ step, label }) => (
        <li key={step} aria-current={step === current ? 'step' : undefined}>
          <strong>
            {label}
            {step === current && <span className="steps__now">Now</span>}
            {step === next && <span className="steps__next">Next</span>}
          </strong>
          <span>{when[step]}</span>
        </li>
      ))}
    </ol>
  );
}

function Terms({ round }: { round: Round }) {
  const example = round.maxAmount < 1_000_000_000n ? round.maxAmount : 1_000_000_000n;
  return (
    <dl className="facts">
      <div>
        <dt>Premium</dt>
        <dd>{formatRate(round.rateBps)} of your protection</dd>
        <dd className="fine">
          {formatAmount(example)} of protection costs {formatAmount(premiumFor(example, round.rateBps))}
        </dd>
      </div>
      <div>
        <dt>Protection or investment</dt>
        <dd>
          {formatAmount(round.minAmount)} to {formatAmount(round.maxAmount)}
        </dd>
        <dd className="fine">Test USDC (cUSDCMock) per wallet</dd>
      </div>
      <div>
        <dt>Wallets joined</dt>
        <dd>
          {round.participants} of {round.maxParticipants}
        </dd>
        <dd className="fine">
          Needs {MIN_PER_SIDE} buyers and {MIN_PER_SIDE} investors
        </dd>
      </div>
    </dl>
  );
}

const Timer = ({ round, now }: { round: Round; now: number }) => (
  <p className="timer">
    <strong>Low-price timer</strong>
    {timerText(round, now)}
  </p>
);

const SealedRows = () => (
  <dl className="slip">
    <div>
      <dt>Buyers and investors</dt>
      <dd>
        <Sealed />
      </dd>
    </div>
    <div>
      <dt>Amounts and totals</dt>
      <dd>
        <Sealed />
      </dd>
    </div>
  </dl>
);

/** The price that decides a round, in half a line. A finished round no longer depends on it. */
function PriceNow({ round, now }: { round: Round; now: number }) {
  const [source, ...others] = round.sources;
  if (!source || others.length > 0) return null;
  const price8 = sourceHealth(source) === 'broken' ? null : priceAt(source, now);
  const from = source.address === ADDRESSES.chainlinkSource ? 'Chainlink' : isDemo(round) ? null : sourceName(source);
  return (
    <p className="line__price">
      {price8 === null ? (
        'No price'
      ) : (
        <span className={price8 <= round.triggerPrice8 ? 'is-low' : undefined}>
          <Price price8={price8} demo={source.demo} />
        </span>
      )}
      {from && <span>{from}</span>}
    </p>
  );
}

interface RoundCardProps {
  round: Round;
  now: number;
  /** The one thing to do here. */
  action: ReactNode;
  /** What else anyone can do for the round, with the details. */
  children?: ReactNode;
}

/** A round in short: what it is, how it stands, one thing to do. Everything else public about it is behind "Details". */
export function RoundCard({ round, now, action, children }: RoundCardProps) {
  const status = statusOf(round, now);
  const over = currentStep(round, now) === 'collect';
  const settling = currentStep(round, now) === 'settling';
  const title = `round-${String(round.id)}`;
  return (
    <article className="line" aria-labelledby={title}>
      <div className="line__head">
        <h3 id={title}>
          Round {round.id}
          {/* Read out, but not shown: the terms are on a line of their own. */}
          <i>: </i>
          <span>
            {round.coin} at or below {formatPrice(round.triggerPrice8)} for {formatDuration(round.lowFor)}
          </span>
        </h3>
        <p className="line__status">
          <span className={`status status--${status.tone}`}>{status.label}</span>
        </p>
        {over ? (
          isDemo(round) && (
            <p className="line__price">
              <DemoBadge />
            </p>
          )
        ) : (
          <PriceNow round={round} now={now} />
        )}
      </div>
      {action}
      <details>
        <summary>Details of round {round.id}</summary>
        <div className="terms">
          <p>{status.detail}</p>
          {!over && !settling && (
            <p>
              The full {formatDuration(round.lowFor)} must pass before protection ends. A drop that starts after{' '}
              {formatTime(round.expiry - round.lowFor)} is too late to pay out.
            </p>
          )}
          {children}
          <Terms round={round} />
          <Steps round={round} now={now} />
          {!over && (
            <div className="prices">
              {round.sources.map((source) => (
                <SourcePrice
                  key={source.address}
                  source={source}
                  coin={round.coin}
                  now={now}
                  needed={round.phase === Phase.Active && now < round.expiry}
                />
              ))}
              <p className="fine">{sourceNote(round)}</p>
            </div>
          )}
          <Timer round={round} now={now} />
          <SealedRows />
        </div>
      </details>
    </article>
  );
}
