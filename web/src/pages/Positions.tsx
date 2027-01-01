import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { Address, Hex } from 'viem';

import { SIDE_NAME } from '../components/Choice';
import { DropPrice } from '../components/DropPrice';
import { MoveForward } from '../components/MoveForward';
import { GetAccount, useAccount } from '../components/NetworkNotice';
import { NotAnswering } from '../components/NotAnswering';
import { OpeningStatus } from '../components/OpeningStatus';
import { Drawing } from '../components/Scene';
import { FeeNotice, TransactionStatus } from '../components/TransactionStatus';
import { Button, Compare, DemoBadge, Loading, Notice, Sealed, type Compared } from '../components/ui';
import { ZamaRoot } from '../components/ZamaRoot';
import { quietCoverAbi } from '../lib/abi';
import { ADDRESSES, OWN_EXAMPLE } from '../lib/config';
import { useChainNow, useRounds, type Snapshot } from '../lib/contract';
import { dropOf } from '../lib/drop';
import { formatAmount, formatDuration, formatPrice, formatTime, timeLeft } from '../lib/format';
import { isFailing } from '../lib/isFailing';
import { nextStep } from '../lib/nextStep';
import { usePositions, type Position } from '../lib/positions';
import { NOT_CHARGED, resultOf, type Stake } from '../lib/result';
import { canCloseEarly, currentStep, isDemo, Phase, statusOf, type Round } from '../lib/roundStatus';
import { isAbout, useTransactions, type Transactions } from '../lib/transactions';
import { useFocusWhen } from '../lib/useFocusWhen';
import { ROUNDS } from '../lib/usePageChange';
import { useOpen, type Opener } from '../lib/useOpen';
import { useWalletState } from '../lib/walletState';

export default function Positions() {
  return (
    <ZamaRoot>
      <PositionsPage />
    </ZamaRoot>
  );
}

function PositionsPage() {
  const rounds = useRounds();
  const account = useAccount();
  return (
    <div className="page join">
      <header className="head">
        <div>
          <h1>Your positions</h1>
          <p>Every round this wallet has joined. Only you can open what is inside.</p>
        </div>
        <Drawing />
      </header>
      <NotAnswering query={rounds} />
      {!account ? (
        <Nothing title="Connect the wallet you joined with" act={<GetAccount />}>
          Your rounds are found on the chain by your address. Nothing about them is kept in this browser.
        </Nothing>
      ) : rounds.data ? (
        // Everything opened goes at once with the account, before another one is shown.
        <OfAccount key={account} account={account} snapshot={rounds.data} />
      ) : (
        !isFailing(rounds) && <Loading what="your positions" />
      )}
    </div>
  );
}

/** Before there is anything to show: what to do, and what it will look like. */
function Nothing({ title, act, children }: { title: string; act?: ReactNode; children: ReactNode }) {
  return (
    <div className="desk">
      <div className="panel">
        <h2>{title}</h2>
        <p>{children}</p>
        {act}
        <h3>{act ? 'Not joined a round yet?' : 'Start with the demo'}</h3>
        <p>
          The demo leads you through a round with free test money, from joining to the payout. Or see first how it
          works, without a wallet.
        </p>
        <div className="panel__acts">
          <Link className={`button${act ? ' button--quiet' : ''}`} to="/try">
            Try the demo
          </Link>
          <Link className="button button--quiet" to="/tour">
            See how it works
          </Link>
          <Link className="button button--quiet" to={ROUNDS}>
            See the rounds
          </Link>
        </div>
      </div>
      {OWN_EXAMPLE && (
        <div>
          <Compare
            caption={`What it looks like: one of our own test wallets, after round ${String(OWN_EXAMPLE.round)}`}
            you="Its owner"
            rows={[
              { label: 'Side', you: SIDE_NAME.buy, everyone: <Sealed /> },
              { label: 'Protection', you: formatAmount(OWN_EXAMPLE.cover), everyone: <Sealed /> },
              { label: 'Paid', you: formatAmount(OWN_EXAMPLE.paid), everyone: <Sealed /> },
              {
                label: 'Received',
                you: <span className="is-paid">{formatAmount(OWN_EXAMPLE.received)}</span>,
                everyone: <Sealed />,
              },
            ]}
          />
        </div>
      )}
    </div>
  );
}

/** The sealed values of a position that exist by now. */
const handlesOf = ({ paid, cover, deposit, filled, payout }: Position) =>
  [paid, cover, deposit, filled, payout].filter((handle) => handle !== null);

function stakeOf({ paid, cover, deposit }: Position, opened: Opener['opened']): Stake | null {
  const [a, b, c] = [opened[paid], opened[cover], opened[deposit]];
  return a === undefined || b === undefined || c === undefined ? null : { paid: a, cover: b, deposit: c };
}

const sealed = (handles: readonly Hex[]) => handles.map((handle) => ({ handle, contract: ADDRESSES.quietCover }));

function OfAccount({ account, snapshot }: { account: Address; snapshot: Snapshot }) {
  const query = usePositions(account);
  const { positions, isFetching, refetch } = query;
  const now = useChainNow(snapshot.offset);
  const opener = useOpen();
  const { opened, opening, open } = opener;
  /** Where something was last asked to be opened: at the top, or in one round. */
  const [asked, setAsked] = useState<'all' | number>('all');

  const closed = (positions ?? []).flatMap(handlesOf).filter((handle) => opened[handle] === undefined);
  const heading = useFocusWhen<HTMLHeadingElement>(positions !== undefined && closed.length === 0);
  const hasOpened = Object.keys(opened).length > 0;

  // Once the owner has opened their amounts, what comes later, such as a payout, opens by itself. It
  // needs no other signature. Each value is tried once, so that a failure does not repeat itself.
  const tried = useRef(new Set<Hex>());
  useEffect(() => {
    if (!hasOpened || opening !== null) return;
    const fresh = closed.filter((handle) => !tried.current.has(handle));
    if (fresh.length === 0) return;
    for (const handle of fresh) tried.current.add(handle);
    void open(sealed(fresh));
  });

  if (!positions) {
    return isFailing(query) ? (
      <Notice
        title="Your positions could not be read"
        action={
          <Button busy={isFetching} onClick={() => void refetch()}>
            {isFetching ? 'Trying again' : 'Try again'}
          </Button>
        }
      >
        BNB testnet did not answer. Your money is not affected.
      </Notice>
    ) : (
      <Loading what="your positions" />
    );
  }
  if (positions.length === 0) {
    return (
      <Nothing title="This wallet has not joined a round yet">
        If you joined with another wallet or account, switch to it.
      </Nothing>
    );
  }

  const openAll = () => {
    setAsked('all');
    for (const handle of closed) tried.current.add(handle);
    void open(sealed(closed));
  };
  const cards = positions.map((position) => {
    const round = snapshot.rounds.find(({ id }) => id === position.round);
    return { position, round, waits: round && currentStep(round, now) === 'collect' && !position.collected };
  });
  // Money that can be collected comes first, then the newest round.
  cards.sort((a, b) => Number(b.waits ?? false) - Number(a.waits ?? false));
  // One button stands out: collecting from the first of them, or else opening. Nothing that is known to be zero does.
  const first = cards.find(({ position, waits }) => waits && stakeOf(position, opened)?.paid !== 0n)?.position.round;
  return (
    <>
      <div className="opener">
        <div className="opener__text">
          <h2 ref={heading} tabIndex={-1}>
            {closed.length === 0 ? 'Your amounts are open' : 'Your amounts are sealed'}
          </h2>
          <p>
            {closed.length === 0
              ? 'They are in test USDC, and only this page shows them. They are gone when you reload it, leave it, or switch account.'
              : 'Sign once in your wallet to open them all, on this page only. It is not a transaction and costs nothing.'}
          </p>
        </div>
        {closed.length > 0 && (
          <Button quiet={first !== undefined} busy={opening !== null} onClick={openAll}>
            {opening ? 'Opening' : 'Open my amounts'}
          </Button>
        )}
        {asked === 'all' && <OpeningStatus opener={opener} />}
      </div>
      {cards.map(({ position, round }) =>
        round ? (
          <PositionCard
            key={position.round}
            {...{ account, position, round, now, opener }}
            isFirst={position.round === first}
            status={asked === position.round && <OpeningStatus opener={opener} />}
            onAsk={() => {
              setAsked(position.round);
            }}
          />
        ) : (
          <p key={position.round} className="empty">
            You joined round {position.round}, but it could not be read just now. This page tries again every few
            seconds.
          </p>
        ),
      )}
    </>
  );
}

interface CardProps {
  account: Address;
  position: Position;
  round: Round;
  now: number;
  opener: Opener;
  /** Whether its button is the one that stands out. */
  isFirst: boolean;
  /** How opening something in this card is going. */
  status: ReactNode;
  onAsk: () => void;
}

function PositionCard({ account, position, round, now, opener, isFirst, status, onAsk }: CardProps) {
  const tx = useTransactions(account);
  const stake = stakeOf(position, opener.opened);
  const received = position.payout ? opener.opened[position.payout] : undefined;
  const state = statusOf(round, now);
  const canCollect = currentStep(round, now) === 'collect' && !position.collected;
  const canReveal =
    CAN_REVEAL.includes(round.phase) && !position.collected && position.filled === null && stake?.paid !== 0n;
  const title = `position-${String(round.id)}`;
  const openThis = () => {
    onAsk();
    void opener.open(sealed(handlesOf(position)));
  };
  return (
    <div role="article" aria-labelledby={title} className="position">
      <div className="panel">
        <div className="position__head">
          <h2 id={title}>Round {round.id}</h2>
          <span className={`status status--${state.tone}`}>{state.label}</span>
          {isDemo(round) && <DemoBadge />}
          <p className="fine">
            {round.coin} at or below {formatPrice(round.triggerPrice8)} for {formatDuration(round.lowFor)}
          </p>
        </div>
        {stake?.paid === 0n ? (
          <NotCharged canCollect={canCollect} />
        ) : position.collected ? (
          <Collected {...{ round, stake, received, opener }} openThis={openThis} />
        ) : (
          <p>{whatNext(round, now)}</p>
        )}
        {canCollect && (
          <Collect {...{ account, round, tx }} isEmpty={stake?.paid === 0n} quiet={!isFirst} onAsk={onAsk} />
        )}
        {status}
        {isAbout(tx, ['collect', 'reveal'], round.id) && (
          <TransactionStatus
            tx={tx}
            fate={(tx.subject?.kind === 'collect' ? position.collected : position.filled !== null) ? 'own' : 'due'}
          />
        )}
        <DropPrice round={round} now={now} />
        <MoveForward round={round} now={now} />
        {canReveal && <Reveal {...{ account, round, tx, onAsk }} />}
        <p>
          <Link to={`/public/${String(round.id)}`}>See what the world sees of round {round.id}</Link>
        </p>
      </div>
      <Values canReveal={canReveal} position={position} stake={stake} opened={opener.opened} />
    </div>
  );
}

function whatNext(round: Round, now: number): string {
  const due = nextStep(round, now) !== null;
  switch (currentStep(round, now)) {
    case 'join':
      return `You are in the round. Joining closes in ${timeLeft(round.cutoff - now)}${round.closeWhenFull ? ', or once every place is taken' : ''}. Then the contract checks whether enough people joined.`;
    case 'check':
      return `${canCloseEarly(round) && now < round.cutoff ? 'You are in the round, and every place is taken.' : 'Joining is over.'} ${due ? 'The step below helps to find out' : 'The contract is checking'} whether enough people joined. If they did, protection starts. If not, you can take back what you paid.`;
    case 'cover':
      return `Protection runs until ${formatTime(round.expiry)}, or until a payout. ${dropOf(round, now) ? 'This is a demo price that anyone can lower.' : 'You have nothing to do now. Come back after that to collect.'}`;
    case 'settling':
      return `Protection is over. ${due ? 'Once the step below is done, you can collect.' : 'You can collect as soon as the final amounts are worked out.'}`;
    case 'collect':
      return round.phase === Phase.Cancelled
        ? 'This round was cancelled. Take back exactly what you paid.'
        : `This round ended ${round.triggered ? 'with' : 'without'} a payout. Collect, even if it may owe you nothing: everyone can see who never collects, and may guess why. It can be done once, and there is no hurry.`;
  }
}

function NotCharged({ canCollect }: { canCollect: boolean }) {
  return (
    <>
      <p>
        <strong>{NOT_CHARGED}</strong> When you joined, the private balance was smaller than the payment, or the amount
        was outside the limits.
      </p>
      {canCollect && (
        <p>
          There is nothing to collect. Everyone else can see who never collects, though, and may guess why. Collecting
          zero makes this wallet look like the others, and costs only the network fee.
        </p>
      )}
    </>
  );
}

function Collected({
  round,
  stake,
  received,
  opener,
  openThis,
}: {
  round: Round;
  stake: Stake | null;
  received: bigint | undefined;
  opener: Opener;
  openThis: () => void;
}) {
  if (stake && received !== undefined) {
    return (
      <div className="result">
        <dl className="result__sums">
          <div>
            <dt>You received</dt>
            <dd>{formatAmount(received)}</dd>
          </div>
          <div>
            <dt>You had paid</dt>
            <dd>{formatAmount(stake.paid)}</dd>
          </div>
        </dl>
        <p>{resultOf(round, stake, received)}</p>
      </div>
    );
  }
  return (
    <>
      <p>
        <strong>You have collected from this round.</strong> The money has arrived in your private balance, whether or
        not the amount is opened here.
      </p>
      {opener.opening === null && (
        <Button quiet onClick={openThis}>
          {opener.problem ? 'Try to open the amount again' : 'Open what I received'}
        </Button>
      )}
    </>
  );
}

interface ActionProps {
  account: Address;
  round: Round;
  tx: Transactions;
  onAsk: () => void;
}

const quietCover = { address: ADDRESSES.quietCover, abi: quietCoverAbi } as const;

/** Whether a transaction of this wallet is under way, wherever it was started. */
function useBusy(account: Address, round: Round, tx: Transactions) {
  const { state: wallet } = useWalletState(account, round.id);
  return { wallet, busy: tx.asking !== null || tx.pending !== null || wallet?.busy === true };
}

function Collect({
  account,
  round,
  tx,
  isEmpty,
  quiet,
  onAsk,
}: ActionProps & { quiet: boolean; /** Nothing was paid, so nothing comes back. */ isEmpty: boolean }) {
  const { wallet, busy } = useBusy(account, round, tx);
  return (
    <>
      {wallet && !busy && <FeeNotice wallet={wallet} coming={['collect']} />}
      <Button
        quiet={quiet}
        busy={busy}
        onClick={() => {
          onAsk();
          void tx.send('collect', { ...quietCover, functionName: 'collect', args: [BigInt(round.id)] }, round.id);
        }}
      >
        {isEmpty ? 'Collect zero' : round.phase === Phase.Cancelled ? 'Take back what I paid' : 'Collect my money'}
      </Button>
    </>
  );
}

const CAN_REVEAL: readonly Phase[] = [Phase.Active, Phase.Triggered, Phase.Settled];

/** Optional, and open to both sides, so that asking for it says nothing. */
function Reveal({ account, round, tx, onAsk }: ActionProps) {
  const { busy } = useBusy(account, round, tx);
  return (
    <details>
      <summary>Did buyers get all the protection they asked for?</summary>
      <div className="panel reveal">
        <p>
          If buyers asked for more than investors can pay, each got the same share of it. The contract can work out your
          part, for you alone. This is optional: you are paid the right amount without it.
        </p>
        <p>
          It takes one transaction, which others can see. Buyers and investors can both send it, and for an investor the
          answer is always zero. Still, buyers have more reason to ask, so others may take it as a hint.
        </p>
        <Button
          quiet
          busy={busy}
          onClick={() => {
            onAsk();
            void tx.send(
              'reveal',
              { ...quietCover, functionName: 'revealMyCover', args: [BigInt(round.id)] },
              round.id,
            );
          }}
        >
          Work out my part
        </Button>
      </div>
    </details>
  );
}

interface ValuesProps {
  position: Position;
  stake: Stake | null;
  opened: Opener['opened'];
  /** Whether the step that works out the filled cover is offered. */
  canReveal: boolean;
}

/** The record of a position, as its owner and as everyone else see it. */
function Values({ position, stake, opened, canReveal }: ValuesProps) {
  const { filled, payout, collected } = position;
  const show = (value: bigint | undefined, isPayout = false) =>
    value === undefined ? (
      <Sealed />
    ) : (
      <span className={`unsealed${isPayout ? ' is-paid' : ''}`}>{formatAmount(value)}</span>
    );
  const isBuyer = stake !== null && stake.cover > 0n;
  const isInvestor = stake !== null && stake.deposit > 0n;
  const rows: Compared[] = [
    {
      label: 'Your side',
      you: stake ? (
        <span className="unsealed">{isBuyer ? 'Buyer' : isInvestor ? 'Investor' : 'None'}</span>
      ) : (
        <Sealed />
      ),
      everyone: <Sealed />,
    },
    {
      label: isBuyer ? 'Protection you asked for' : isInvestor ? 'You invested' : 'Your amount',
      you: show(stake ? stake.cover + stake.deposit : undefined),
      everyone: <Sealed />,
    },
    { label: 'You paid', you: show(stake?.paid), everyone: <Sealed /> },
    ...(filled || canReveal
      ? [
          {
            label: 'Protection you got',
            you: filled ? show(opened[filled]) : isInvestor ? 'None, as you invested' : 'Can be worked out',
            everyone: filled ? <Sealed /> : 'Not worked out',
          },
        ]
      : []),
    {
      label: 'You received',
      you: collected && payout ? show(opened[payout], true) : 'Not collected',
      everyone: collected ? <Sealed /> : 'Not collected',
    },
  ];
  return <Compare caption="What this position shows" rows={rows} />;
}
