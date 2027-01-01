// Choosing a side and an amount, and what that can lead to.
import { useId, useState, type ReactNode } from 'react';

import { amountProblem, buyerGets, investorGets, madeChoice, ONE, costOf, type Choice, type Side } from '../lib/choice';
import { formatAbout, formatAmount, formatDuration, formatPrice, formatRate, formatTime } from '../lib/format';
import { isDemo, type Round } from '../lib/roundStatus';

const SIDES: { side: Side; title: string; text: string }[] = [
  { side: 'buy', title: 'Buy protection', text: 'Pay a small price. Get paid if the digital dollar stays low.' },
  { side: 'invest', title: 'Invest', text: 'Put up the money that pays buyers. Earn what they pay.' },
];

export const SIDE_NAME: Record<Side, string> = { buy: 'Buying protection', invest: 'Investing' };

export function ChoiceFields({
  round,
  choice,
  setChoice,
  locked = false,
  legend,
}: {
  round: Round;
  choice: Choice;
  setChoice: (choice: Choice) => void;
  locked?: boolean;
  legend: ReactNode;
}) {
  const { side, amount: text } = choice;
  const [touched, setTouched] = useState(false);
  const field = useId();
  const problem = amountProblem(text, round);
  const shown = touched && text !== '' ? problem : null;
  return (
    <fieldset disabled={locked}>
      <legend>{legend}</legend>
      <div className="sides" role="radiogroup" aria-label="Your side">
        {SIDES.map(({ side: one, title, text }) => (
          <label key={one} className="side">
            <input
              type="radio"
              name="side"
              checked={side === one}
              onChange={() => {
                setChoice({ ...choice, side: one });
              }}
            />
            <span>
              <strong>{title}</strong>
              <span>{text}</span>
            </span>
          </label>
        ))}
      </div>
      <div className="amount">
        <label htmlFor={field}>{side === 'invest' ? 'How much to invest' : 'How much protection'}</label>
        <div className="amount__field">
          <input
            id={field}
            inputMode="decimal"
            autoComplete="off"
            value={text}
            aria-invalid={shown ? true : undefined}
            aria-describedby={`${field}-hint`}
            onChange={(event) => {
              setChoice({ ...choice, amount: event.target.value });
            }}
            onBlur={() => {
              setTouched(true);
            }}
          />
          <span>test USDC</span>
        </div>
        <p id={`${field}-hint`} className={shown ? 'amount__problem' : 'fine'} role={shown ? 'alert' : undefined}>
          {shown ?? `From ${formatAmount(round.minAmount)} to ${formatAmount(round.maxAmount)}`}
        </p>
      </div>
    </fieldset>
  );
}

/** What the choice costs, and everything it can lead to. */
export function Outcomes({ round, choice }: { round: Round; choice: Choice }) {
  const made = madeChoice(choice, round);
  if (!made) {
    return (
      <p className="choice__empty">
        Choose a side and an amount to see what you would pay, and everything you could get back.
      </p>
    );
  }
  const { side, amount } = made;
  const { rateBps, triggerPrice8, lowFor, expiry } = round;
  const cost = formatAmount(costOf(side, amount, rateBps));
  const what = isDemo(round) ? 'the demo price' : round.coin;
  const full = buyerGets(amount, rateBps, ONE);
  const half = buyerGets(amount, rateBps, ONE / 2n);
  const range = investorGets(amount, rateBps);
  const buying = side === 'buy';
  return (
    <div className="outcomes">
      <dl>
        <div className="outcomes__now">
          <dt>You pay now</dt>
          <dd>{cost}</dd>
          <dd className="fine">
            {buying ? `${formatRate(rateBps)} of your protection` : 'All of it, until the round ends'}
          </dd>
        </div>
        <div>
          <dt>
            If {what} stays at or below {formatPrice(triggerPrice8)} for {formatDuration(lowFor)}, you get
          </dt>
          <dd className="is-paid">
            {buying
              ? formatAmount(full.payout)
              : `About ${formatAbout(range.payout[0])} to ${formatAmount(range.payout[1])}`}
          </dd>
          <dd className="fine">
            {buying
              ? `If you can only get half of your protection: ${formatAmount(half.payout)}`
              : 'You can lose money: buyers are paid from it. The more protection was bought, the less is left.'}
          </dd>
        </div>
        <div>
          <dt>If it does not, you get</dt>
          <dd>
            {buying
              ? formatAmount(full.quiet)
              : `${formatAmount(range.quiet[0])} to about ${formatAbout(range.quiet[1])}`}
          </dd>
          <dd className="fine">
            {buying
              ? `What you paid is spent. If you only got half: ${formatAmount(half.quiet)}`
              : 'Your money, and a share of what buyers paid. The totals are sealed, so nobody can say how big it is.'}
          </dd>
        </div>
        <div>
          <dt>If the round is cancelled, you get</dt>
          <dd>{cost}</dd>
          <dd className="fine">Exactly what you paid</dd>
        </div>
      </dl>
      {buying && (
        <p>
          If buyers ask for more than investors can pay, you get only a part of it. What you paid for the rest comes
          back at the end.
        </p>
      )}
      <Locked expiry={expiry} />
    </div>
  );
}

export const Locked = ({ expiry }: { expiry: number }) => (
  <p>
    <strong>Your money is locked until this round ends.</strong> You can usually collect soon after {formatTime(expiry)}
    , or earlier if the round pays out or is cancelled.
  </p>
);
