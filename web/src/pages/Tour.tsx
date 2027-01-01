import type { ReactNode } from 'react';
import { Link, Navigate, useParams } from 'react-router';
import type { Hex } from 'viem';

import { Guide } from '../components/Guide';
import { Sealed } from '../components/ui';
import { ADDRESSES, OWN_EXAMPLE } from '../lib/config';
import type { OwnExample } from '../lib/example';
import { NORMAL_PRICE } from '../lib/feed';
import { formatAmount, formatDuration, formatPrice } from '../lib/format';
import { useRoundPositions } from '../lib/positions';
import { shortAddress } from '../lib/wallet';
import { BACK, LINE, NET, UP, type Story } from '../scene/story';

interface Screen {
  title: string;
  text: string;
  show: ReactNode;
  /** Where this is from, for those who want to know. */
  source?: string;
  story: Story;
}

/** How it works, in five screens and without a wallet, told with a round that one of our own wallets was in. */
export default function Tour() {
  const { screen = '1' } = useParams();
  const query = useRecord();
  if (!OWN_EXAMPLE || !query) return <Navigate to="/public" replace />;
  const screens = screensFor(OWN_EXAMPLE, query);
  const at = Number(screen);
  const current = screens[at - 1];
  if (!current) return <Navigate to="/tour" replace />;
  const isLast = at === screens.length;
  return (
    <Guide
      label={`${String(at)} of ${String(screens.length)}. Test money and a demo price`}
      done={at}
      of={screens.length}
      title={current.title}
      story={current.story}
      act={
        <div className="guide__pair">
          {at > 1 && (
            <Link className="button button--quiet" to={`/tour/${String(at - 1)}`}>
              Back
            </Link>
          )}
          <Link className="button" to={isLast ? '/try' : `/tour/${String(at + 1)}`}>
            {isLast ? 'Try it yourself' : 'Next'}
          </Link>
        </div>
      }
      more={
        <p className="fine">
          {current.source && `${current.source} `}A real record: round {OWN_EXAMPLE.round} on BNB testnet, with one of
          our own test wallets, test money and a demo price.
        </p>
      }
    >
      <p className="guide__lead">{current.text}</p>
      {current.show}
    </Guide>
  );
}

/** What the chain stores for our wallet: read now, or else our copy of it. */
function useRecord() {
  const isCurrent = OWN_EXAMPLE?.quietCover === ADDRESSES.quietCover;
  const { data } = useRoundPositions(OWN_EXAMPLE?.round ?? 0, OWN_EXAMPLE && isCurrent ? [OWN_EXAMPLE.who] : []);
  const position = data?.positions[0];
  if (!OWN_EXAMPLE) return null;
  return position ? { isLive: true, ...position } : { isLive: false, ...OWN_EXAMPLE.sealed };
}

const Rows = ({ rows }: { rows: { label: string; value: ReactNode }[] }) => (
  <dl className="slip guide__rows">
    {rows.map(({ label, value }) => (
      <div key={label}>
        <dt>{label}</dt>
        <dd>{value}</dd>
      </div>
    ))}
  </dl>
);

const Reference = ({ handle }: { handle: Hex }) => (
  <code className="guide__reference">
    {handle.slice(0, 10)}…{handle.slice(-6)}
  </code>
);

function screensFor(
  { who, cover, paid, received, dropped8, lowFor, checks }: OwnExample,
  record: { isLive: boolean; paid: Hex; cover: Hex; deposit: Hex },
): Screen[] {
  const wallet = shortAddress(who);
  const [asked, cost, got] = [cover, paid, received].map(formatAmount);
  return [
    {
      title: 'Buying protection shows everyone what you fear',
      story: UP,
      text: 'On an ordinary public contract, anyone could look up what this wallet holds and is afraid of losing.',
      show: (
        <Rows
          rows={[
            { label: 'Wallet', value: wallet },
            { label: 'Bought', value: `${String(asked)} of protection` },
            { label: 'Against', value: 'USDT losing its value' },
            { label: 'Paid', value: cost },
          ]}
        />
      ),
    },
    {
      title: 'QuietCover seals it first',
      story: UP,
      text: `Our wallet asked for ${String(asked)} of protection and paid ${String(cost)}. Its side and amount were encrypted before they were sent.`,
      show: (
        <Rows
          rows={[
            { label: 'Wallet', value: wallet },
            { label: 'Side', value: <Sealed /> },
            { label: 'Amount', value: <Sealed /> },
            { label: 'Paid', value: <Sealed /> },
          ]}
        />
      ),
    },
    {
      title: 'What the world sees instead',
      story: LINE,
      text: 'That this wallet joined, and when, is public. The rest are references to encrypted numbers, and show neither side nor amount.',
      show: (
        <Rows
          rows={[
            { label: 'Wallet', value: wallet },
            { label: 'Protection', value: <Reference handle={record.cover} /> },
            { label: 'Invested', value: <Reference handle={record.deposit} /> },
            { label: 'Paid', value: <Reference handle={record.paid} /> },
          ]}
        />
      ),
      source: record.isLive ? 'Read from BNB testnet just now.' : 'Our copy: BNB testnet has not answered yet.',
    },
    {
      title: 'The price falls, and checks prove it',
      story: NET,
      text: `The demo price fell from ${formatPrice(NORMAL_PRICE)} to ${formatPrice(dropped8)}. Once checks had shown it low for ${formatDuration(lowFor)}, the payout opened.`,
      show: (
        <ol className="guide__checks">
          {checks.map((seconds, i) => (
            <li key={seconds}>
              <strong>{formatPrice(dropped8)}</strong>
              <span>
                {i === 0 ? 'First check' : `${String(seconds)} seconds after the first`}
                {i === checks.length - 1 && ': payout'}
              </span>
            </li>
          ))}
        </ol>
      ),
    },
    {
      title: 'Only the owner can open the payout',
      story: BACK,
      text: `Our wallet had paid ${String(cost)} and received ${String(got)}. We show it because the wallet is ours.`,
      show: (
        <Rows
          rows={[
            { label: 'The owner sees', value: <strong className="guide__big">{got}</strong> },
            { label: 'Everyone else sees', value: <Sealed /> },
          ]}
        />
      ),
    },
  ];
}
