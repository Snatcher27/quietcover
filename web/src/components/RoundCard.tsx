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
import { DemoBadge, Envelope, Price, Sealed, Window } from './ui';

function sourceName({ address, demo, droppedUntil }: PriceSource): string {
  if (droppedUntil !== undefined) return 'a demo price that anyone can lower';
  if (address === ADDRESSES.chainlinkSource) return 'Chainlink';
  return demo ? 'a demo price, set by hand' : shortAddress(address);
}

const HEALTH = { fresh: 'Fresh.', stale: 'Out of date.', broken: 'Not usable.' };

/** The latest price from one source, and whether it can be used. `needed`: the round is checking it. */
export function SourcePrice({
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
  { step: 'cover', label: 'Cover runs' },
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

function Heading({ round, now }: { round: Round; now: number }) {
  const status = statusOf(round, now);
  const what = isDemo(round) ? `the demo ${round.coin} price` : round.coin;
  const over = currentStep(round, now) === 'collect';
  return (
    <>
      <p className="terms__status">
        <span className={`status status--${status.tone}`}>{status.label}</span>
        {isDemo(round) && <DemoBadge />}
        <span>{status.detail}</span>
      </p>
      <h3 id={titleId(round)} tabIndex={-1}>
        <span className="terms__id">Round {round.id}</span>
        {over ? `Cover for ${what}` : `Pays out if ${what} stays`} at or below {formatPrice(round.triggerPrice8)} for{' '}
        {formatDuration(round.lowFor)}
      </h3>
    </>
  );
}

function Terms({ round }: { round: Round }) {
  const example = round.maxAmount < 1_000_000_000n ? round.maxAmount : 1_000_000_000n;
  return (
    <dl className="facts">
      <div>
        <dt>Premium</dt>
        <dd>{formatRate(round.rateBps)} of your cover</dd>
        <dd className="fine">
          {formatAmount(example)} of cover costs {formatAmount(premiumFor(example, round.rateBps))}
        </dd>
      </div>
      <div>
        <dt>Cover or investment</dt>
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

const titleId = ({ id }: Round) => `round-${String(id)}`;

interface RoundCardProps {
  round: Round;
  now: number;
  /** What the visitor can do. Always in view, also on a finished round. */
  actions?: ReactNode;
  /** For another round like one shown in full. */
  short?: boolean;
}

/**
 * Everything public about a round, and what is sealed. A finished round is always short, with the rest behind
 * "Details", and without a price: the one there is now no longer concerns it.
 */
export function RoundCard({ round, now, actions, short }: RoundCardProps) {
  if (short || currentStep(round, now) === 'collect') {
    return (
      <Envelope tint={round.id} className="envelope--finished" role="article" aria-labelledby={titleId(round)}>
        <Window className="terms">
          <Heading round={round} now={now} />
          {actions}
          <details>
            <summary>Details of round {round.id}</summary>
            <div className="terms">
              <Terms round={round} />
              <Steps round={round} now={now} />
              <Timer round={round} now={now} />
              <SealedRows />
            </div>
          </details>
        </Window>
      </Envelope>
    );
  }

  const over = currentStep(round, now) === 'settling';
  return (
    <Envelope tint={round.id} role="article" aria-labelledby={titleId(round)}>
      <Window className="terms">
        <Heading round={round} now={now} />
        {!over && (
          <p className="terms__late">
            The full {formatDuration(round.lowFor)} must pass before cover ends. A drop that starts after{' '}
            {formatTime(round.expiry - round.lowFor)} is too late to pay out.
          </p>
        )}
        <Terms round={round} />
        <Steps round={round} now={now} />
        {actions}
      </Window>

      <div className="aside">
        <Window className="prices">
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
          <Timer round={round} now={now} />
        </Window>
        <SealedRows />
      </div>
    </Envelope>
  );
}
