import type { ReactNode } from 'react';

import { ADDRESSES, explorerUrl } from '../lib/config';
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

function sourceName({ address, demo }: PriceSource): string {
  if (address === ADDRESSES.chainlinkSource) return 'Chainlink';
  return demo ? 'A demo price, set by hand' : shortAddress(address);
}

/** The latest price from one source, and whether the round may still use it. */
export function SourcePrice({ source, coin, now }: { source: PriceSource; coin: string; now: number }) {
  const health = sourceHealth(source, now);
  const { price8, updatedAt, maxAge } = source;
  return (
    <div className="source">
      <p className="source__title">{coin} price now</p>
      <p className="source__price">
        {health !== 'broken' && price8 ? <Price price8={price8} demo={source.demo} /> : 'No price'}
      </p>
      <p className={`health health--${health}`}>
        {health === 'fresh' && <strong>Fresh.</strong>}
        {health === 'stale' && <strong>Out of date.</strong>}
        {health === 'broken' && <strong>Not usable.</strong>}{' '}
        {health === 'broken'
          ? 'This source gave no usable price, so the round cannot be checked until it does.'
          : `Updated ${timeLeft(now - (updatedAt ?? now))} ago. `}
        {health === 'stale' &&
          `The limit is ${formatDuration(maxAge)}, so the round cannot be checked until it updates.`}
      </p>
      <p>
        From <a href={explorerUrl(source.address)}>{sourceName(source)}</a>
      </p>
    </div>
  );
}

function sourceNote(round: Round): string {
  if (isDemo(round)) {
    return `This price is set by hand to show how a payout works. It is not the real ${round.coin} price.`;
  }
  const [only, ...others] = round.sources;
  if (!only || others.length > 0) return 'A payout needs every source to be fresh and low at the same time.';
  return `This round relies on one source, ${sourceName(only)}. A wrong price there could cause a payout or block one.`;
}

const STEPS: { step: Step; label: string }[] = [
  { step: 'join', label: 'Join' },
  { step: 'cover', label: 'Cover runs' },
  { step: 'collect', label: 'Collect' },
];

function Steps({ round, now }: { round: Round; now: number }) {
  const current = currentStep(round, now);
  const cancelled = round.phase === Phase.Cancelled;
  const checking = round.phase === Phase.Closing || (round.phase === Phase.Joining && now >= round.cutoff);
  const when: Record<Step, string> = {
    join: `${now < round.cutoff ? 'Until' : 'Closed'} ${formatTime(round.cutoff)}`,
    cover: cancelled
      ? 'Did not run'
      : round.triggered
        ? 'Ended early by a payout'
        : checking && isTooLate(round, now)
          ? 'Will not run'
          : `${checking ? 'After the check, until' : now < round.expiry ? 'Until' : 'Ended'} ${formatTime(round.expiry)}`,
    collect: cancelled
      ? 'Refunds are ready'
      : current === 'collect'
        ? 'Ready now'
        : 'Once final amounts are worked out',
  };
  return (
    <ol className="steps">
      {STEPS.map(({ step, label }) => (
        <li key={step} aria-current={step === current ? 'step' : undefined}>
          <strong>{label}</strong>
          <span>{when[step]}</span>
        </li>
      ))}
    </ol>
  );
}

/** Everything public about a round, and what is sealed. `actions` go below the terms. */
export function RoundCard({ round, now, actions }: { round: Round; now: number; actions?: ReactNode }) {
  const status = statusOf(round, now);
  const title = `round-${String(round.id)}`;
  const example = round.maxAmount < 1_000_000_000n ? round.maxAmount : 1_000_000_000n;
  return (
    <Envelope tint={round.id} role="article" aria-labelledby={title}>
      <Window className="terms">
        <p className="terms__status">
          <span className={`status status--${status.tone}`}>{status.label}</span>
          {isDemo(round) && <DemoBadge />}
          <span>{status.detail}</span>
        </p>
        <h3 id={title}>
          <span className="terms__id">Round {round.id}</span>
          Pays out if {round.coin} stays at or below {formatPrice(round.triggerPrice8)} for{' '}
          {formatDuration(round.lowFor)}
        </h3>
        <dl>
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
        <Steps round={round} now={now} />
        {actions}
      </Window>

      <div className="aside">
        <Window className="prices">
          {round.sources.map((source) => (
            <SourcePrice key={source.address} source={source} coin={round.coin} now={now} />
          ))}
          <p className="fine">{sourceNote(round)}</p>
          <p className="timer">
            <strong>Low-price timer</strong>
            {timerText(round, now)}
          </p>
        </Window>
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
      </div>
    </Envelope>
  );
}
