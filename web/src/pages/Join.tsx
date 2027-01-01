import { useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link, useParams } from 'react-router';
import type { Address } from 'viem';
import { useConnection } from 'wagmi';

import { ChoiceFields, Locked, Outcomes, SIDE_NAME } from '../components/Choice';
import { Where } from '../components/Guide';
import { GetTestMoney, MONEY_STEPS } from '../components/GetTestMoney';
import { useSwitchNetwork } from '../components/NetworkNotice';
import { NotAnswering } from '../components/NotAnswering';
import { OpeningStatus } from '../components/OpeningStatus';
import { Drawing } from '../components/Scene';
import { FeeNotice, TransactionStatus } from '../components/TransactionStatus';
import { Button, Compare, DemoBadge, Loading, Notice, Sealed } from '../components/ui';
import { WalletButton } from '../components/WalletButton';
import { ZamaRoot } from '../components/ZamaRoot';
import { amountProblem, costOf, NO_CHOICE, type Choice, type Side } from '../lib/choice';
import { ADDRESSES, CHAIN, OWN_WALLETS, transactionUrl } from '../lib/config';
import { useChainNow, useRound } from '../lib/contract';
import { isVisitorRound, otherRound, wholeWay } from '../lib/drop';
import { formatAmount, formatDuration, formatPrice, formatTime, parseAmount } from '../lib/format';
import { isFailing } from '../lib/isFailing';
import { joinStep, type JoinStep } from '../lib/joinSteps';
import { OURS } from '../lib/ours';
import { useRoundPositions } from '../lib/positions';
import { canCloseEarly, currentStep, isDemo, joinPause, statusOf, takesJoins, type Round } from '../lib/roundStatus';
import { tokenAbi } from '../lib/tokenAbi';
import { isAbout, useTransactions, type Kind, type Transactions } from '../lib/transactions';
import { useChoice } from '../lib/useChoice';
import { useFocusKeeper } from '../lib/useFocusWhen';
import { ROUNDS } from '../lib/usePageChange';
import { STAGES, STAGE_TEXT, useJoin, type Stage } from '../lib/useJoin';
import { useOpen, type Opener } from '../lib/useOpen';
import { shortAddress } from '../lib/wallet';
import { useWalletState, type WalletState } from '../lib/walletState';
import { isLow } from '../scene/story';

export default function Join() {
  return (
    <ZamaRoot>
      <JoinPage />
    </ZamaRoot>
  );
}

function JoinPage() {
  const { id = '' } = useParams();
  const number = /^\d{1,9}$/.test(id) ? Number(id) : -1;
  const query = useRound(number);
  const { round, data } = query;

  return (
    <div className="page join">
      <p className="back">
        <Link to={ROUNDS}>All rounds</Link>
      </p>
      <NotAnswering query={query} />
      {round && data ? (
        <JoinRound round={round} rounds={data.rounds} offset={data.offset} />
      ) : data ? (
        <>
          <h1>{data.unread.includes(number) ? `Round ${id} could not be read` : 'There is no such round'}</h1>
          <p>
            {data.unread.includes(number)
              ? 'BNB testnet did not return it just now. This page tries again every few seconds.'
              : 'The list shows every round, and which of them are open.'}
          </p>
          {!data.unread.includes(number) && (
            <p>
              <Link to={ROUNDS}>Find an open round</Link>
            </p>
          )}
        </>
      ) : (
        !isFailing(query) && <Loading what="the round" />
      )}
    </div>
  );
}

interface ChoiceProps {
  /** Which round it is, and its terms. */
  head: ReactNode;
  round: Round;
  /** Another one to join, for when this one is gone. */
  other: Round | undefined;
  choice: Choice;
  setChoice: (choice: Choice) => void;
}

function JoinRound({ round, rounds, offset }: { round: Round; rounds: readonly Round[]; offset: number }) {
  const now = useChainNow(offset);
  const { address, chainId, isConnected } = useConnection();
  const [choice, setChoice] = useChoice(address, NO_CHOICE);
  const status = statusOf(round, now);
  const what = isDemo(round) ? `the demo ${round.coin} price` : round.coin;
  const head = (
    <header className="head head--terms">
      <div>
        <h1>Join round {round.id}</h1>
        <p className="terms__status">
          <span className={`status status--${status.tone}`}>{status.label}</span>
          {isDemo(round) && <DemoBadge />}
          <span>{status.detail}</span>
        </p>
      </div>
      <Drawing place={isLow(round, now) ? 'net' : 'line'} />
      <dl className="pays">
        <div>
          <dt>Pays out if {what} is at or below</dt>
          <dd className="is-low">{formatPrice(round.triggerPrice8)}</dd>
        </div>
        <div>
          <dt>and stays there for</dt>
          <dd>{formatDuration(round.lowFor)}</dd>
        </div>
        <div>
          <dt>before</dt>
          <dd>{formatTime(round.expiry)}</dd>
        </div>
      </dl>
      {round.closeWhenFull && takesJoins(round, now) && <WhenFull round={round} />}
      {takesJoins(round, now) && <Ours round={round} />}
    </header>
  );
  const props = { head, round, other: otherRound(rounds, round, now), now, choice, setChoice };
  return isConnected && address && chainId === CHAIN.id ? (
    // Everything about an account and a round goes with them when others take their place.
    <WithWallet key={`${address} ${String(props.round.id)}`} account={address} {...props} />
  ) : (
    <Desk
      {...props}
      step={joinStep({
        connected: isConnected,
        chainOk: false,
        balanceKnown: false,
        hasOperator: false,
        joined: false,
      })}
      closed={isConnected ? <SwitchToSee /> : <ConnectToSee />}
    >
      {isConnected ? <SwitchPanel /> : <ConnectPanel />}
    </Desk>
  );
}

/** Said before anyone joins: with nobody else in a round, there is nobody to hide among from us. */
function Ours({ round }: { round: Round }) {
  const { data } = useRoundPositions(round.id, OWN_WALLETS);
  if (isVisitorRound(round)) return <p>{OURS}</p>;
  const count = data?.positions.length;
  if (!count || count < round.participants) return null;
  return (
    <p>
      {count === 1 ? 'The only wallet' : `All ${String(count)} wallets`} in this round so far{' '}
      {count === 1 ? 'is' : 'are'} ours. If nobody else joins, we can work out your side, and nearly your amount.
      Strangers outside the round cannot.
    </p>
  );
}

/** What it means to join a round that can be closed as soon as it is full. */
function WhenFull({ round }: { round: Round }) {
  const isLast = round.participants === round.maxParticipants - 1;
  return (
    <p>
      {isLast
        ? 'One place is left. Once you have it, anyone can close joining at once, you too.'
        : 'Once every place is taken, anyone can close joining at once.'}{' '}
      So protection may start earlier than {formatTime(round.cutoff)}. It still ends at {formatTime(round.expiry)}.
    </p>
  );
}

const STEPS: readonly JoinStep[] = ['connect', 'fund', 'approve', 'join'];
const STEP_NAMES = ['connect a wallet', 'get private money', 'give permission', 'seal and join'];

function Progress({ step }: { step: JoinStep }) {
  const done = step === 'switch' ? 0 : STEPS.indexOf(step);
  const name = step === 'switch' ? 'switch the network' : STEP_NAMES[done];
  const label = `Step ${String(done + 1)} of ${String(STEPS.length)}: ${name ?? ''}`;
  return <Where label={label} done={done} of={STEPS.length} />;
}

/** The two halves of joining: the round and the choice on the left, what to do next on the right. */
function Desk({
  step,
  stage = null,
  notice,
  compared,
  closed,
  children,
  ...props
}: ChoiceProps & {
  now: number;
  step: JoinStep;
  stage?: Stage | null;
  /** What went wrong with a join. */
  notice?: ReactNode;
  compared?: ReactNode;
  /** What to say about this wallet once the round takes no more joins. */
  closed: ReactNode;
  children: ReactNode;
}) {
  const { head, round, other, now } = props;
  if (!takesJoins(round, now) && !stage) {
    return (
      <>
        {head}
        {notice}
        <section className="panel">
          <h2>
            {statusOf(round, now).label === 'Full'
              ? 'Every place in this round is taken'
              : 'This round takes no more joins'}
          </h2>
          {closed}
          {other ? (
            <>
              <p>
                Round {other.id} works the same way and still has a place. Your choice and your test money stay as they
                are.
              </p>
              <Link className="button" to={`/join/${String(other.id)}`}>
                Go on with round {other.id}
              </Link>
            </>
          ) : (
            <p>
              <Link to={ROUNDS}>Find an open round</Link>
            </p>
          )}
        </section>
      </>
    );
  }
  return (
    <div className="desk">
      <div className="desk__round">
        {head}
        <ChoiceForm {...props} locked={stage !== null} />
      </div>
      <div className="desk__next">
        <div>
          <Progress step={step} />
          {notice}
          {children}
        </div>
        {compared}
      </div>
    </div>
  );
}

function ChoiceForm({ round, choice, setChoice, locked }: Omit<ChoiceProps, 'head'> & { locked: boolean }) {
  return (
    <form
      className="choice"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <ChoiceFields {...{ round, choice, setChoice, locked }} legend={<h2>Your choice</h2>} />
      <Outcomes round={round} choice={choice} />
    </form>
  );
}

function ConnectToSee() {
  return (
    <>
      <p>If you joined it, connect your wallet to see your position.</p>
      <WalletButton />
    </>
  );
}

function SwitchToSee() {
  const { button, problem } = useSwitchNetwork();
  return (
    <>
      <p>{problem ?? 'If you joined it, switch your wallet to BNB testnet to see your position.'}</p>
      {button}
    </>
  );
}

function ConnectPanel() {
  return (
    <div className="panel">
      <h2>Connect a wallet to join</h2>
      <p>You can try out a side and an amount without one. Connecting shares your address and moves no money.</p>
      <WalletButton />
    </div>
  );
}

function SwitchPanel() {
  const { button, problem } = useSwitchNetwork();
  return (
    <div className="panel">
      <h2>Switch your wallet to BNB testnet</h2>
      <p>{problem ?? 'QuietCover runs only there. Your wallet will ask you to confirm the change.'}</p>
      {button}
    </div>
  );
}

const WALLET_KINDS: readonly Kind[] = [...MONEY_STEPS, 'operator'];

/** Leaves out how a transaction of another page, or a join in another round, ended. */
function useJoinTransactions(account: Address, id: number): Transactions {
  const tx = useTransactions(account);
  return isAbout(tx, WALLET_KINDS) || isAbout(tx, ['join'], id) ? tx : { ...tx, ended: null, failed: null };
}

type WithWalletProps = ChoiceProps & { account: Address; now: number };

function WithWallet({ account, ...props }: WithWalletProps) {
  const { round, now, choice } = props;
  const tx = useJoinTransactions(account, round.id);
  const query = useWalletState(account, round.id);
  const { state: wallet, isFetching, refetch } = query;
  const { stage, problem, join } = useJoin(account, round, tx);
  const pause = joinPause(round, now);
  const opener = useOpen();
  const heading = useRef<HTMLHeadingElement>(null);
  const step =
    wallet &&
    joinStep({
      connected: true,
      chainOk: true,
      balanceKnown: wallet.balance !== null,
      hasOperator: wallet.hasOperator,
      joined: wallet.joined,
    });
  useFocusKeeper(heading, `${step ?? ''} ${stage ?? ''}`);

  if (!wallet || !step) {
    const sent = tx.pending ?? tx.ended;
    const undone = tx.ended?.how === 'reverted' || tx.ended?.how === 'replaced';
    const news = isFailing(query) ? (
      <Notice
        title="Your wallet’s balances could not be read"
        action={
          <Button busy={isFetching} onClick={() => void refetch()}>
            {isFetching ? 'Trying again' : 'Try again'}
          </Button>
        }
      >
        BNB testnet did not answer.
        {sent && (
          <>
            {' '}
            {undone
              ? 'Your last transaction did not go through as sent.'
              : 'Your last transaction was sent, so do not send it again.'}{' '}
            <a href={transactionUrl(sent.hash)}>See it on BscScan</a>
          </>
        )}
      </Notice>
    ) : (
      <Loading what="your wallet" />
    );
    // Where the step will be, so that nothing moves when it is known.
    return takesJoins(round, now) ? (
      <div className="desk">
        <div className="desk__round">{props.head}</div>
        <div>{news}</div>
      </div>
    ) : (
      <>
        {props.head}
        {news}
      </>
    );
  }

  const problemNotice = problem && (!problem.passing || pause) && <Notice title={problem.title}>{problem.text}</Notice>;
  if (step === 'done') {
    return (
      <>
        {props.head}
        <Joined round={round} other={props.other} now={now} wallet={wallet} opener={opener} heading={heading} />
      </>
    );
  }

  const working = tx.asking ?? tx.pending;
  const busy = wallet.busy && !working && (
    <div className="panel">
      <h2 ref={heading} tabIndex={-1}>
        Your wallet is still busy
      </h2>
      <p role="status">
        A transaction from this wallet is waiting to go through, perhaps one you confirmed before reloading this page.
        This page carries on by itself when it is done. If it takes long, look at it in your wallet.
      </p>
    </div>
  );
  const settled = !working && (tx.failed?.certain ?? true);
  const closed = busy || (
    <>
      {settled && <p>This wallet has not joined it, and nothing was charged.</p>}
      <TransactionStatus tx={tx} />
    </>
  );
  const panel = stage ? (
    <Sealing stage={stage} tx={tx} heading={heading} />
  ) : busy ? (
    busy
  ) : (
    <div className="panel">
      {step === 'fund' && <FundPanel round={round} wallet={wallet} tx={tx} heading={heading} />}
      {step === 'approve' && <ApprovePanel now={now} wallet={wallet} tx={tx} heading={heading} />}
      {step === 'join' && (
        <SealPanel
          round={round}
          now={now}
          choice={choice}
          wallet={wallet}
          tx={tx}
          opener={opener}
          join={join}
          heading={heading}
        />
      )}
    </div>
  );

  return (
    <Desk
      {...props}
      step={step}
      stage={stage}
      closed={closed}
      notice={problemNotice}
      compared={<WhoSees account={account} stage={stage} {...props} />}
    >
      {panel}
    </Desk>
  );
}

interface PanelProps {
  wallet: WalletState;
  tx: Transactions;
  heading: RefObject<HTMLHeadingElement | null>;
}

/** The two kinds of money, told apart where they matter. */
function Balances({ wallet, opener }: { wallet: WalletState; opener?: Opener }) {
  const { balance, ordinary } = wallet;
  const opened = balance && opener?.opened[balance];
  return (
    <dl className="slip balances">
      <div>
        <dt>
          Ordinary test USDC <span className="fine">Anyone can look this up</span>
        </dt>
        <dd>{formatAmount(ordinary)}</dd>
      </div>
      <div>
        <dt>
          Private test USDC <span className="fine">Only you can open this</span>
        </dt>
        <dd>
          {opened != null ? (
            formatAmount(opened)
          ) : balance === null ? (
            'None yet'
          ) : opener ? (
            <Button
              quiet
              busy={opener.opening !== null}
              onClick={() => void opener.open([{ handle: balance, contract: ADDRESSES.token }])}
            >
              {opener.opening ? 'Opening' : 'Show it'}
            </Button>
          ) : (
            <Sealed />
          )}
        </dd>
      </div>
    </dl>
  );
}

function FundPanel({ round, wallet, tx, heading }: PanelProps & { round: Round }) {
  // Whoever comes alone also takes the steps after joining.
  const coming = isVisitorRound(round) ? wholeWay(round) : [...MONEY_STEPS, 'operator' as const, 'join' as const];
  return (
    <>
      <h2 ref={heading} tabIndex={-1}>
        Get private test money
      </h2>
      <p>
        Rounds are paid in private test USDC. You start with the ordinary kind, whose balance anyone can look up, and
        swap it for the private kind, whose balance only you can open.
      </p>
      <FeeNotice wallet={wallet} coming={coming} />
      <Balances wallet={wallet} />
      <GetTestMoney wallet={wallet} tx={tx} />
      <TransactionStatus tx={tx} />
    </>
  );
}

function ApprovePanel({ now, wallet, tx, heading }: PanelProps & { now: number }) {
  return (
    <>
      <h2 ref={heading} tabIndex={-1}>
        Let QuietCover collect your payment
      </h2>
      <p>
        For one hour, the QuietCover contract may take private test USDC from this wallet. It does so only when you join
        a round, and takes only what you seal in the next step. After an hour the permission ends by itself.
      </p>
      <p className="fine">Others can see that you gave this permission. No amount is part of it.</p>
      <FeeNotice wallet={wallet} coming={['operator', 'join']} />
      <Button
        busy={tx.asking !== null || tx.pending !== null}
        onClick={() =>
          void tx.send('operator', {
            address: ADDRESSES.token,
            abi: tokenAbi,
            functionName: 'setOperator',
            args: [ADDRESSES.quietCover, now + 3_600],
          })
        }
      >
        Allow for one hour
      </Button>
      <TransactionStatus tx={tx} />
    </>
  );
}

interface SealPanelProps extends PanelProps {
  round: Round;
  now: number;
  choice: Choice;
  opener: Opener;
  join: (side: Side, amount: bigint) => Promise<void>;
}

function SealPanel({ round, now, choice, wallet, tx, opener, join, heading }: SealPanelProps) {
  const { side, amount: text } = choice;
  const amount = amountProblem(text, round) ? null : parseAmount(text);
  const cost = side && amount ? costOf(side, amount, round.rateBps) : null;
  const balance = wallet.balance ? opener.opened[wallet.balance] : undefined;
  const short = balance !== undefined && balance < (cost ?? 1n);
  const [asked, setAsked] = useState(false);
  const missing = side ? amountProblem(text, round) : 'Choose whether to buy protection or invest.';
  const working = tx.asking !== null || tx.pending !== null;
  return (
    <>
      <h2 ref={heading} tabIndex={-1}>
        Seal your choice and join
      </h2>
      <FeeNotice wallet={wallet} coming={['join']} />
      <Balances wallet={wallet} opener={opener} />
      <OpeningStatus opener={opener} />
      {balance === undefined && (
        <p>
          Your private balance is sealed even to this page, so you can join without showing it. But if it is smaller
          than what you pay, nothing is charged and you are not in the round, and{' '}
          <strong>this wallet cannot join the same round again.</strong> If you are not sure, show it first.
        </p>
      )}
      {short ? (
        <Notice title="Your private balance is too small">
          {cost
            ? `You would pay ${formatAmount(cost)}, and you have ${formatAmount(balance)}.`
            : `You have ${formatAmount(balance)}.`}{' '}
          Joining now would charge nothing, and this wallet could not join the same round again. Make more money private
          below{cost && ', or choose a smaller amount'}.
        </Notice>
      ) : joinPause(round, now) ? (
        <p>
          <strong>Joining is paused.</strong> {statusOf(round, now).detail} Stay on this page: the button to join
          appears here by itself, and your choice is kept.
        </p>
      ) : (
        <>
          <p>Each wallet can join a round once, and the choice cannot be changed.</p>
          <Button
            busy={working}
            onClick={() => {
              setAsked(true);
              if (side && amount) void join(side, amount);
            }}
          >
            Seal and join round {round.id}
          </Button>
          {asked && missing && (
            <p role="alert" className="amount__problem">
              {missing}
            </p>
          )}
        </>
      )}
      <TransactionStatus tx={tx} />
      <details open={short || undefined}>
        <summary>Get more test money</summary>
        <GetTestMoney wallet={wallet} tx={tx} />
      </details>
    </>
  );
}

function Sealing({ stage, tx, heading }: { stage: Stage; tx: Transactions; heading: PanelProps['heading'] }) {
  const at = STAGES.indexOf(stage);
  return (
    <div className="panel">
      <h2 ref={heading} tabIndex={-1}>
        Sealing your choice
      </h2>
      <ol className="todo todo--stages">
        {STAGES.map((one, i) => (
          <li key={one} className={i < at ? 'todo__done' : undefined} aria-current={i === at ? 'step' : undefined}>
            {STAGE_TEXT[one].title}
            {i < at && <span className="hidden">, done</span>}
          </li>
        ))}
      </ol>
      {stage === 'waiting' ? (
        <TransactionStatus tx={tx} />
      ) : (
        <p role="status">
          <span className="hidden">{STAGE_TEXT[stage].title}. </span>
          {STAGE_TEXT[stage].text}
        </p>
      )}
    </div>
  );
}

/** The same join as its owner and as everyone else see it. It seals before the visitor's eyes. */
function WhoSees({
  account,
  round,
  choice,
  stage,
}: { account: Address; stage: Stage | null } & Pick<ChoiceProps, 'round' | 'choice'>) {
  const sealed = stage === 'confirming' || stage === 'waiting';
  const everyone = sealed ? <Sealed /> : stage === 'sealing' ? 'Sealing' : 'Nothing yet';
  const amount = amountProblem(choice.amount, round) ? null : parseAmount(choice.amount);
  // After a reload the page no longer knows them.
  const unknown = stage ? 'Not kept here' : 'Not chosen yet';
  return (
    <Compare
      caption="What this join shows"
      rows={[
        { label: 'Wallet', you: shortAddress(account), everyone: shortAddress(account) },
        { label: 'Side', you: choice.side ? SIDE_NAME[choice.side] : unknown, everyone },
        { label: 'Amount', you: amount === null ? unknown : formatAmount(amount), everyone },
      ]}
    />
  );
}

/** After joining: whether the payment went through is sealed too, so offer to open it. */
function Joined({
  round,
  other,
  now,
  wallet,
  opener,
  heading,
}: {
  round: Round;
  other: Round | undefined;
  wallet: WalletState;
  opener: Opener;
  heading: PanelProps['heading'];
  now: number;
}) {
  const { opened, opening, open } = opener;
  const { paid, cover, deposit } = wallet.position;
  const [paidValue, coverValue, depositValue] = [opened[paid], opened[cover], opened[deposit]];
  const known = paidValue !== undefined && coverValue !== undefined && depositValue !== undefined;
  const bought = known && coverValue > 0n;
  const hidden = 'Not opened yet';
  const contract = ADDRESSES.quietCover;
  return (
    <div className="desk desk--joined">
      <div className="panel">
        {!known ? (
          <>
            <h2 ref={heading} tabIndex={-1}>
              Your join is in. Did the payment go through?
            </h2>
            <p>
              From outside, every join looks the same, also one that could not be paid. Only you can open the result.
              Your wallet will ask for a signature, which is free and moves no money.
            </p>
            <Button
              busy={opening !== null}
              onClick={() => void open([paid, cover, deposit].map((handle) => ({ handle, contract })))}
            >
              {opening ? 'Opening' : 'Check my position'}
            </Button>
          </>
        ) : paidValue === 0n ? (
          <div role="alert" className="panel">
            <h2>Nothing was charged and you are not in this round.</h2>
            <p>
              Your private balance was smaller than what you would have paid. This wallet cannot join round {round.id}{' '}
              again. You can make more test money private and join another round, or use another wallet for this one.
            </p>
            <Link className="button" to={other ? `/join/${String(other.id)}` : ROUNDS}>
              {other ? `Go on with round ${String(other.id)}` : 'Find another round'}
            </Link>
          </div>
        ) : (
          <div role="status" className="panel">
            <h2>You are in round {round.id}</h2>
            <p>
              {bought
                ? `You asked for ${formatAmount(coverValue)} of protection and paid ${formatAmount(paidValue)}.`
                : `You invested ${formatAmount(depositValue)}.`}{' '}
              Nobody else can open these amounts.
            </p>
            {bought && (
              <p>
                If buyers ask for more than investors can pay, you get only a part of it. What you paid for the rest
                comes back at the end.
              </p>
            )}
          </div>
        )}
        <OpeningStatus opener={opener} />
        {canCloseEarly(round) && isVisitorRound(round) && !(known && paidValue === 0n) && (
          <>
            <p>
              <strong>Every place is taken now, so you can start protection yourself,</strong> and go on to a payout.
              The demo leads you through it, one step at a time.
            </p>
            <Link className="button" to={`/try/${String(round.id)}`}>
              Continue the demo
            </Link>
          </>
        )}
        <p>
          <Link to="/positions">Your positions</Link> shows what happens next, and lets you collect.{' '}
          <Link to={`/public/${String(round.id)}`}>See what the world sees</Link> of this join.
        </p>
        {!(known && paidValue === 0n) && currentStep(round, now) !== 'collect' && <Locked expiry={round.expiry} />}
      </div>
      <Compare
        caption="What this join shows"
        rows={[
          { label: 'Wallet', you: shortAddress(wallet.account), everyone: shortAddress(wallet.account) },
          {
            label: 'Side',
            you: !known ? hidden : paidValue === 0n ? 'None' : SIDE_NAME[bought ? 'buy' : 'invest'],
            everyone: <Sealed />,
          },
          {
            label: 'Amount',
            you: known ? formatAmount(bought ? coverValue : depositValue) : hidden,
            everyone: <Sealed />,
          },
          { label: 'Paid', you: known ? formatAmount(paidValue) : hidden, everyone: <Sealed /> },
        ]}
      />
    </div>
  );
}
