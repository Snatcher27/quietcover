import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { Address, Hex } from 'viem';
import { useConnection } from 'wagmi';

import { ChoiceFields, Outcomes, SIDE_NAME } from '../components/Choice';
import { GetTestMoney } from '../components/GetTestMoney';
import { Guide } from '../components/Guide';
import { useSwitchNetwork } from '../components/NetworkNotice';
import { NotAnswering } from '../components/NotAnswering';
import { OpeningStatus } from '../components/OpeningStatus';
import { TransactionStatus } from '../components/TransactionStatus';
import { Button, Compare, Loading, Notice, Price, Sealed } from '../components/ui';
import { WalletButton } from '../components/WalletButton';
import { ZamaRoot } from '../components/ZamaRoot';
import { demoHelperAbi } from '../lib/abi';
import { amountProblem, costOf, madeChoice, type Choice } from '../lib/choice';
import {
  ADDRESSES,
  CHAIN,
  DEMO_HELPER,
  FAUCET_BOT,
  FAUCET_BOT_URL,
  FAUCET_URL,
  GAS_PRICE,
  explorerUrl,
} from '../lib/config';
import { useChainNow, useRounds, type Snapshot } from '../lib/contract';
import {
  afterJoining,
  beforeJoining,
  DEMO_COSTS,
  DEMO_KINDS,
  hasLapsed,
  pickDemo,
  type Demo,
  type DemoStep,
} from '../lib/demo';
import { visitorRound } from '../lib/drop';
import { DROP_SECONDS, DROPPED_PRICE, priceAt } from '../lib/feed';
import { formatAmount, formatDuration, formatPrice, formatTbnb, formatTime, timeLeft } from '../lib/format';
import { OURS } from '../lib/ours';
import { usePositions, type Position } from '../lib/positions';
import { NOT_CHARGED, resultOf } from '../lib/result';
import { isTooLate, joinPause, MIN_PER_SIDE, Phase, statusOf, type Round } from '../lib/roundStatus';
import { tokenAbi } from '../lib/tokenAbi';
import { isAbout, useTransactions, type Transactions } from '../lib/transactions';
import { useChoice } from '../lib/useChoice';
import { useCopy } from '../lib/useCopy';
import { useDemoAct } from '../lib/useDemoAct';
import { useFocusKeeper } from '../lib/useFocusWhen';
import { STAGE_TEXT, useJoin } from '../lib/useJoin';
import { useKnownMoney } from '../lib/useKnownMoney';
import { useOpen } from '../lib/useOpen';
import { feesFor, useWalletState, type WalletState } from '../lib/walletState';
import { BACK, isLow, storyOf, UP } from '../scene/story';

const STEPS = DEMO_KINDS.length;
const FIRST_CHOICE: Choice = { side: 'buy', amount: '1000' };

export default function Try() {
  return (
    <ZamaRoot>
      <TryPage />
    </ZamaRoot>
  );
}

interface ChoiceProps {
  choice: Choice;
  setChoice: (choice: Choice) => void;
}

function TryPage() {
  const query = useRounds();
  const { address, chainId, isConnected } = useConnection();
  const [choice, setChoice] = useChoice(address, FIRST_CHOICE);
  const { data } = query;
  const props = { choice, setChoice };
  return (
    <>
      {query.error && (
        <div className="page">
          <NotAnswering query={query} />
        </div>
      )}
      {!data ? (
        !query.error && (
          <div className="page guide-wait">
            <Loading what="the demo" />
          </div>
        )
      ) : !DEMO_HELPER ? (
        <NoRound />
      ) : !isConnected || !address ? (
        <Stranger snapshot={data} {...props} />
      ) : chainId !== CHAIN.id ? (
        <WrongNetwork />
      ) : (
        <OfAccount key={address} account={address} snapshot={data} {...props} />
      )}
    </>
  );
}

/** After collecting, the coin is up again. */
const DONE = { label: 'All steps done', done: STEPS, of: STEPS, story: BACK };
const BEFORE = { label: 'Before you start', done: 0, of: STEPS, story: UP };

/** Without a wallet: which round it would be, and connecting. */
function Stranger({ snapshot, ...props }: ChoiceProps & { snapshot: Snapshot }) {
  const now = useChainNow(snapshot.offset);
  const round = visitorRound(snapshot.rounds, now);
  if (!round) return <NoRound mayBeIn />;
  return (
    <Guide
      {...BEFORE}
      story={storyOf(round, 1, now)}
      title="Try it with free test money"
      act={<WalletButton />}
      more={
        <>
          <p className="guide__phone">On a phone, this page must be open in your wallet app’s own browser.</p>
          <Fold>
            <p>
              You need a browser wallet, such as MetaMask. Connecting shows your address to this site and moves no
              money.
            </p>
            <p>
              The demo is {STEPS} steps, and your wallet asks you to confirm each one. The network fees are paid in
              tBNB, which is free: about {formatTbnb(feesFor(DEMO_COSTS, GAS_PRICE), 'up')} for all of them.
            </p>
            <p>
              <Link to="/tour">See how it works first, without a wallet</Link>
            </p>
          </Fold>
        </>
      }
    >
      <p className="guide__lead">Buy cover, let the price fall, and collect the payout. No real money is involved.</p>
      <ChoiceLine round={round} {...props} />
    </Guide>
  );
}

function WrongNetwork() {
  const { button, problem } = useSwitchNetwork();
  return (
    <Guide {...BEFORE} title="Switch to BNB testnet" act={button}>
      <p className="guide__lead" role={problem ? 'alert' : undefined}>
        {problem ?? 'The demo runs only there. Your wallet will ask you to confirm.'}
      </p>
    </Guide>
  );
}

function NoRound({ mayBeIn }: { mayBeIn?: boolean }) {
  return (
    <Guide
      {...BEFORE}
      title="No demo round is open right now"
      act={
        <Link className="button" to="/tour">
          See how it works
        </Link>
      }
      more={
        mayBeIn && (
          <Fold title="Have you begun the demo already?">
            <p>Connect the wallet you joined with, and you go on where you were.</p>
            <WalletButton quiet />
          </Fold>
        )
      }
    >
      <p className="guide__lead">
        You can still see how it works, with a round that is over. Come back later to try it yourself.
      </p>
    </Guide>
  );
}

function Fold({ title = 'What happens here?', children }: { title?: string; children: ReactNode }) {
  return (
    <details className="guide__fold">
      <summary>{title}</summary>
      <div className="panel">{children}</div>
    </details>
  );
}

/** What the visitor will join with, in one line. It is chosen already, and can be changed. */
function ChoiceLine({
  round,
  choice,
  setChoice,
  startOpen,
  onChange,
}: ChoiceProps & {
  round: Round;
  startOpen?: boolean;
  /** Leads back to where it can be changed, if that is not here. */
  onChange?: () => void;
}) {
  const made = madeChoice(choice, round);
  const amount = made && formatAmount(made.amount);
  return (
    <div className="guide__choice">
      {made ? (
        <p>
          {made.side === 'buy' ? (
            <>
              You buy <strong>{amount} of cover</strong> for{' '}
              <strong>{formatAmount(costOf(made.side, made.amount, round.rateBps))}</strong>.
            </>
          ) : (
            <>
              You invest <strong>{amount}</strong>.
            </>
          )}
        </p>
      ) : (
        <p role="alert" className="amount__problem">
          {amountProblem(choice.amount, round)}
        </p>
      )}
      {onChange ? (
        <button type="button" className="link" onClick={onChange}>
          Change
        </button>
      ) : (
        <details open={startOpen}>
          <summary>Change</summary>
          <div className="choice">
            <ChoiceFields
              {...{ round, choice, setChoice }}
              legend={<span className="hidden">What you join with</span>}
            />
            <Outcomes round={round} choice={choice} />
          </div>
        </details>
      )}
    </div>
  );
}

/** While a transaction ends, the last state stays on show: everything is being read again. */
function useSteady<T>(value: T | undefined, hold: boolean) {
  const [last, setLast] = useState(value);
  if (value !== undefined && value !== last) setLast(value);
  return value ?? (hold ? last : undefined);
}

/**
 * While a transaction is under way, the first answer stays, whatever is read in the meantime: its parts arrive one by one,
 * and mean something only together. Without one under way, it is always the current answer.
 */
function useFrozen<T>(value: T | undefined, hold: boolean) {
  const [last, setLast] = useState(value);
  const current = hold ? (last ?? value) : value;
  if (current !== last) setLast(current);
  return current;
}

function OfAccount({ account, snapshot, ...props }: ChoiceProps & { account: Address; snapshot: Snapshot }) {
  const now = useChainNow(snapshot.offset);
  const navigate = useNavigate();
  const { id = '' } = useParams();
  const wanted = /^\d{1,9}$/.test(id) ? Number(id) : undefined;
  const tx = useTransactions(account);
  const query = usePositions(account);
  // Also while it is not clear whether something was sent: the step below counts what went wrong, and must stay.
  const positions = useSteady(query.positions, tx.pending !== null || tx.asking !== null || tx.failed !== null);

  const isJoining = tx.subject?.kind === 'join' && !tx.failed && (tx.ended?.how ?? 'success') === 'success';
  const joining = isJoining ? tx.subject?.round : undefined;
  const demo = positions && pickDemo(snapshot.rounds, positions, now, { wanted, joining });
  const current = demo?.round.id;

  // Which round was on offer before, to say so if it went to someone else.
  const [seen, setSeen] = useState<{ id: number; joined: boolean } | null>(null);
  const [gone, setGone] = useState<number | null>(null);
  // The private balance of which its owner has said that it is enough for the choice.
  const [said, setSaid] = useState<Hex | null>(null);
  const joined = demo?.position !== undefined;
  if (current !== undefined && (seen?.id !== current || seen.joined !== joined)) {
    setSeen({ id: current, joined });
    setGone(seen && !seen.joined && seen.id !== current ? seen.id : null);
  }
  useEffect(() => {
    if (wanted !== undefined && current !== undefined && wanted !== current) {
      void navigate(`/try/${String(current)}`, { replace: true });
    }
  }, [wanted, current, navigate]);

  if (!positions) return <Reading query={query} />;
  if (!demo) return <NoRound />;
  const others = snapshot.rounds.filter((round) => round.id !== demo.round.id);
  return (
    <OneRound
      key={demo.round.id}
      {...{ account, tx, now, demo, gone, said, setSaid }}
      next={visitorRound(others, now)}
      {...props}
    />
  );
}

function Reading({ query }: { query: { error: unknown; isFetching: boolean; refetch: () => unknown } }) {
  return (
    <div className="page guide-wait">
      {query.error ? (
        <Notice
          title="Your wallet’s state could not be read"
          action={
            <Button busy={query.isFetching} onClick={() => void query.refetch()}>
              {query.isFetching ? 'Trying again' : 'Try again'}
            </Button>
          }
        >
          BNB testnet did not answer. Your money is not affected. If you have just sent a transaction, do not send it
          again.
        </Notice>
      ) : (
        <Loading what="your wallet" />
      )}
    </div>
  );
}

interface OneRoundProps extends ChoiceProps {
  account: Address;
  tx: Transactions;
  now: number;
  demo: Demo;
  /** The round that was on offer until someone else took its last place. */
  gone: number | null;
  said: Hex | null;
  setSaid: (balance: Hex | null) => void;
  /** Another round to do it again with. */
  next: Round | undefined;
}

function OneRound({ demo: { round, position }, next, ...props }: OneRoundProps) {
  return position?.collected ? (
    <Result {...{ round, position, next }} isFresh={isAbout(props.tx, ['collect'], round.id)} />
  ) : (
    <Step {...{ round, position }} {...props} />
  );
}

/** Whether the last transaction is one of the demo's, about this round or before one. */
const isOurs = (tx: Transactions, id: number) =>
  isAbout(tx, DEMO_KINDS, id) || isAbout(tx, [...DEMO_KINDS, 'mint', 'approve', 'wrap']) || tx.subject?.kind === 'join';

/** The number of the step that a transaction belongs to. Steps 5 to 7 use the same call, so they count as one. */
const groupOf = (number: number) => (number === 6 || number === 7 ? 5 : number);

function Step({
  account,
  tx,
  now,
  round,
  position,
  gone,
  said,
  setSaid,
  choice,
  setChoice,
}: Omit<OneRoundProps, 'demo' | 'next'> & Demo) {
  const query = useWalletState(account, round.id);
  const wallet = useSteady(query.state, tx.pending !== null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { stage, problem, join } = useJoin(account, round, tx);
  const { working, note, act } = useDemoAct(round.id, tx);

  // Making the test money in one go may fail, for example if the token behind it changes. Then in three steps. An error
  // that says little may have been the wallet's own, so after a first one the single button is offered again.
  const [trouble, setTrouble] = useState<{ last: object | null; count: number }>({ last: null, count: 0 });
  const failure = tx.ended?.how === 'reverted' ? tx.ended : tx.failed?.refused === false ? tx.failed : null;
  if (failure && failure !== trouble.last && tx.subject?.kind === 'money') {
    setTrouble({ last: failure, count: trouble.count + (failure === tx.ended ? 2 : 1) });
  }
  const direct = trouble.count >= 2;

  // From the last of the three, too: here they make the same amount.
  const isKnownNow = useKnownMoney(account, tx, query.state?.balance, direct ? ['money', 'wrap'] : ['money']);
  const enough = useFrozen(
    !query.state
      ? undefined
      : isKnownNow
        ? 'known'
        : said !== null && query.state.balance === said
          ? 'said'
          : 'unknown',
    tx.pending !== null,
  );
  const [isKnown, hasSaid] = [enough === 'known', enough === 'said'];
  const hasMoney = wallet !== undefined && wallet.balance !== null;
  // Whether the join was sent with enough money for sure. Otherwise it may have been in vain, and nobody can tell.
  const [isPaid, setPaid] = useState(false);
  // Someone who comes back to change the choice finds it open.
  const [isChanging, setChanging] = useState(false);

  // The wallet may be read before the positions are.
  const step =
    position || wallet?.joined ? afterJoining(round, now) : wallet && beforeJoining(wallet, isKnown || hasSaid);
  const number = step?.number ?? 0;
  const pause = number === 3 && !stage ? joinPause(round, now) : null;
  const isSending = tx.asking !== null || tx.pending !== null;
  const busy = isSending || stage !== null || working !== null || wallet?.busy === true;
  // Up to joining, for the whole way: nobody should get stuck in the middle.
  const fees =
    !wallet || !step ? 0n : feesFor(number <= 3 ? DEMO_COSTS.slice(number - 1) : [kindOf(step)], wallet.gasPrice);
  const isShort = wallet !== undefined && !busy && wallet.tbnb < fees;
  const news = useNews(step, round, tx);

  useFocusKeeper(heading, `${String(number)} ${String(isShort)} ${String(step?.wait !== undefined || pause !== null)}`);
  useEffect(() => {
    if (gone !== null && document.activeElement === document.body) heading.current?.focus();
  }, [gone]);

  if (!step || !wallet) return <Reading query={query} />;
  if (isShort) return <GetFees {...{ account, wallet, fees, heading }} />;

  const words = wordsFor(step, round, now, { hasMoney, isPaid });
  const isUndone = !isSending && tx.ended?.how === 'success' && hasLapsed(round, now);
  const made = madeChoice(choice, round);
  const isFallback = number === 1 && direct;
  const cost = made && formatAmount(costOf(made.side, made.amount, round.rateBps));
  const press = () => {
    if (number === 1 && DEMO_HELPER) {
      // The same for every choice, and enough for any.
      const args = [round.maxAmount];
      void tx.send('money', { address: DEMO_HELPER, abi: demoHelperAbi, functionName: 'testMoney', args });
    } else if (number === 2) {
      const args = [ADDRESSES.quietCover, now + 3_600];
      void tx.send('operator', { address: ADDRESSES.token, abi: tokenAbi, functionName: 'setOperator', args });
    } else if (number === 3) {
      if (!made) return;
      setPaid(isKnown);
      void join(made.side, made.amount);
    } else {
      void act(number);
    }
  };
  const wait = pause ? { title: 'Joining opens again in', until: pause.until } : step.wait && waitFor(step.wait);

  const [source] = round.sources;
  const price8 = source && priceAt(source, now);
  const story = storyOf(round, number, now);
  // While it says something about this step.
  const hasPrice = price8 != null && number <= 7 && round.phase <= Phase.Active && (number >= 4 || isLow(round, now));

  return (
    <Guide
      label={`Step ${String(number)} of ${String(STEPS)}`}
      done={number - 1}
      of={STEPS}
      heading={heading}
      title={pause ? 'Joining is paused' : words.title}
      story={story}
      // Sealing takes all the browser has.
      paused={stage === 'preparing' || stage === 'sealing'}
      price={
        hasPrice && (
          <span className={isLow(round, now) ? 'is-low' : undefined}>
            <Price price8={price8} demo={source?.demo ?? null} />
          </span>
        )
      }
      act={
        isFallback ? (
          <GetTestMoney wallet={wallet} tx={tx} largest />
        ) : wait ? (
          <Countdown title={wait.title} seconds={wait.until === null ? null : wait.until - now} />
        ) : (
          <>
            <Button key={number} busy={busy || (number === 3 && !made)} onClick={press}>
              {words.button}
            </Button>
            {step.deadline && tx.pending === null && (
              <p className="guide__deadline">
                Confirm within <strong>{timeLeft(step.deadline.at - now)}</strong>, or{' '}
                {step.deadline.canRestart ? 'the timer starts again.' : 'the price is back up before the payout opens.'}
              </p>
            )}
          </>
        )
      }
      status={
        <>
          <div role="status" className="progress-note">
            {working === 'checking' && <p>Checking that this step is still needed.</p>}
            {working === 'zama' && <p>Waiting for Zama, about 20 seconds. Then your wallet asks you to confirm.</p>}
            {(stage === 'preparing' || stage === 'sealing') && (
              <p>
                {STAGE_TEXT[stage].title}. {STAGE_TEXT[stage].text}
              </p>
            )}
            {wallet.busy && !isSending && (
              <p>Your wallet still has a transaction waiting. This page goes on by itself when it is done.</p>
            )}
            {!busy && note && !note.failed && <p>{note.text}</p>}
            {!busy && !note && news && <p>{news}</p>}
            {!busy && step.deadline && !step.wait && <p className="hidden">You can press the button now.</p>}
          </div>
          {!busy && note?.failed && <Notice title="Nothing was sent">{note.text}</Notice>}
          {!stage && problem && (!problem.passing || pause) && <Notice title={problem.title}>{problem.text}</Notice>}
          {/* "Done" would be odd below the news that the step has to be done again. */}
          {isOurs(tx, round.id) && !isUndone && working === null && (stage === null || isSending) && (
            <TransactionStatus tx={tx} fate={tx.ended?.overtaken ? 'done' : 'due'} />
          )}
        </>
      }
      more={
        <>
          {number === 1 && !busy && hasMoney && cost && (
            <p>
              <button
                type="button"
                className="link"
                onClick={() => {
                  setSaid(wallet.balance);
                }}
              >
                I have at least {cost}, go on
              </button>
            </p>
          )}
          {number === 1 && !busy && !isFallback && (
            <p className="fine">
              All {STEPS} steps together cost at most {formatTbnb(fees, 'up')} tBNB in network fees. You have{' '}
              {formatTbnb(wallet.tbnb, 'down')}.
            </p>
          )}
          {number === 3 && hasSaid && cost && !stage && (
            <p className="fine">
              You said that you have at least {cost}. With less, nothing is charged, you are not in the round, and this
              wallet cannot join it again.
            </p>
          )}
          <Fold>
            {words.more}
            <p className="fine">
              This is round {round.id}. <Link to={`/public/${String(round.id)}`}>See its public record</Link>
            </p>
          </Fold>
        </>
      }
    >
      <p className="guide__lead">{pause ? statusOf(round, now).detail : words.text}</p>
      {gone !== null && number <= 3 && (
        <p role="alert" className="guide__news">
          Round {gone} takes no more joins, so you go on with round {round.id}. Nothing was charged.
        </p>
      )}
      {number === 1 && !busy && <ChoiceLine {...{ round, choice, setChoice }} startOpen={isChanging} />}
      {number === 3 && (
        <>
          {stage ? (
            <Sealing stage={stage} choice={choice} round={round} />
          ) : (
            <ChoiceLine
              {...{ round, choice, setChoice }}
              // What was said held for this choice only.
              onChange={
                hasSaid
                  ? () => {
                      setSaid(null);
                      setChanging(true);
                    }
                  : undefined
              }
            />
          )}
          <p>{OURS}</p>
        </>
      )}
    </Guide>
  );
}

const kindOf = ({ number, advance }: DemoStep) => advance?.kind ?? DEMO_KINDS[number - 1] ?? 'check';

/** What has just changed by itself, or not as expected. It stays until the next change. */
function useNews(step: DemoStep | undefined, round: Round, tx: Transactions) {
  const number = step?.number ?? 0;
  const { lowSince } = round;
  const [seen, setSeen] = useState({ number, lowSince });
  const [news, setNews] = useState<string | null>(null);
  if (number !== seen.number || lowSince !== seen.lowSince) {
    const own = tx.subject && !tx.failed ? DEMO_KINDS.findIndex((kind) => kind === tx.subject?.kind) + 1 : 0;
    const isOwn = groupOf(own) === groupOf(seen.number);
    setSeen({ number, lowSince });
    setNews(
      seen.lowSince !== 0 && lowSince !== 0 && lowSince !== seen.lowSince
        ? 'The last check came too late, so the timer has started again from zero.'
        : seen.number >= 4 && number > seen.number && !isOwn
          ? `Someone else has done step ${String(seen.number)} for this round. You go on from here.`
          : null,
    );
  }
  return news;
}

function Countdown({ title, seconds }: { title: string; seconds: number | null }) {
  return (
    <div className="guide__wait">
      {seconds !== null && (
        <p>
          {title} <strong>{timeLeft(seconds)}</strong>
        </p>
      )}
      <p className="fine">Stay on this page. The button comes here by itself.</p>
    </div>
  );
}

function waitFor({ why, until }: NonNullable<DemoStep['wait']>) {
  const titles = {
    places: 'Joining ends in',
    timer: 'Next check in',
    rest: 'The price can fall again in',
    late: 'Cover ends in',
  };
  return { title: titles[why], until };
}

/** The choice, as its owner reads it until it is sealed. */
function Sealing({ stage, choice, round }: { stage: string; choice: Choice; round: Round }) {
  const made = madeChoice(choice, round);
  const isSealed = stage === 'confirming' || stage === 'waiting' || !made;
  const rows = [
    { label: 'Your side', value: made && SIDE_NAME[made.side] },
    { label: 'Your amount', value: made && formatAmount(made.amount) },
  ];
  return (
    <dl className="slip">
      {rows.map(({ label, value }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{isSealed ? <Sealed /> : <strong>{value}</strong>}</dd>
        </div>
      ))}
    </dl>
  );
}

interface Words {
  title: string;
  /** One sentence. */
  text: string;
  button: string;
  more: ReactNode;
}

interface Known {
  /** There is a private balance, of whatever size. */
  hasMoney: boolean;
  /** The join was sent with enough money for sure. */
  isPaid: boolean;
}

function wordsFor(step: DemoStep, round: Round, now: number, { hasMoney, isPaid }: Known): Words {
  const { number, wait } = step;
  const low = formatDuration(round.lowFor);
  const gap = formatDuration(round.maxGap);
  const price = formatPrice(DROPPED_PRICE);
  const timer = (
    <p>
      The contract knows the price only at the moments when someone checks it, and each check is a transaction. The
      payout opens once checks have shown it low for {low}, with no more than {gap} between two of them. If a check
      comes later than that, the timer starts again.
    </p>
  );
  switch (number) {
    case 1:
      return {
        title: 'Get free test money',
        text: hasMoney
          ? 'You have some, but how much is sealed, also to this page. More is free.'
          : 'Your balance is stored encrypted.',
        button: 'Get test money',
        more: (
          <>
            <p>
              You get {formatAmount(round.maxAmount)} test USDC, worth nothing. One transaction makes the ordinary kind,
              whose balance anyone can look up, and swaps it for the private kind.
            </p>
            <p>
              That this wallet got {formatAmount(round.maxAmount)} is public. It is the same for everyone in the demo.
              The amount you join with is not public.
            </p>
          </>
        ),
      };
    case 2:
      return {
        title: 'Allow the payment',
        text: 'QuietCover may take your payment when you join, and nothing else.',
        button: 'Allow for one hour',
        more: (
          <p>
            For one hour, the QuietCover contract may take private test USDC from this wallet. It does so only when you
            join a round, and takes only what you seal in the next step. After an hour the permission ends by itself.
            Others can see that you gave it. No amount is part of it.
          </p>
        ),
      };
    case 3:
      return {
        title: 'Seal and join',
        text: 'Your browser encrypts your side and amount before it sends them.',
        button: 'Seal and join',
        more: (
          <>
            <p>
              Everyone can see that this wallet joined, and when. Your side and your amount arrive on the chain only as
              encrypted numbers. Each wallet can join a round once, and the choice cannot be changed.
            </p>
            <p>
              Your money is locked until the round ends. In this demo you end it yourself in the next steps. Otherwise
              cover ends at {formatTime(round.expiry)}. One place is left. Once you have it, anyone can close joining,
              so cover may start before {formatTime(round.cutoff)}.
            </p>
            <p>
              Cover may be partly filled if buyers ask for more than the pool holds. Unused premium comes back at the
              end.
            </p>
          </>
        ),
      };
    case 4: {
      const doubt = !isPaid && (
        <p>
          This page cannot tell whether this wallet had enough to pay. If it had too little, it paid nothing and is not
          in the round. <Link to={`/join/${String(round.id)}`}>Open your position</Link> to find out.
        </p>
      );
      return wait
        ? {
            title: isPaid ? 'You are in the round' : 'Your join has arrived',
            text: 'It goes on once every place is taken, or when the time to join ends.',
            button: '',
            more: (
              <>
                {doubt}
                <p>{round.maxParticipants - round.participants} places are still free.</p>
              </>
            ),
          }
        : {
            title: 'Close joining',
            text: isPaid
              ? 'You are in. Every place is taken, so nobody has to wait.'
              : 'Your join has arrived, and counts if this wallet had enough to pay. Every place is taken now.',
            button: 'Close joining',
            more: (
              <>
                {doubt}
                <p>
                  Closing lets the contract check, while everything stays sealed, whether at least {MIN_PER_SIDE} buyers
                  and {MIN_PER_SIDE} investors have paid. It also shares out the cover. Anyone can do this step.
                </p>
              </>
            ),
          };
    }
    case 5:
      return { ...wordsForDrop(step, round, now), more: <DropMore step={step} round={round} timer={timer} /> };
    case 6:
      return {
        title: 'Check the price again',
        text: `The payout opens once the price has stayed at ${price} for ${low}.`,
        button: 'Check the price',
        more: timer,
      };
    case 7: {
      const isOver = round.phase !== Phase.Triggered && round.readAt >= round.expiry;
      return {
        title: isOver ? 'Cover has ended' : 'Open the payout',
        text: isOver
          ? 'There was no payout. One step works out what everyone gets.'
          : round.phase === Phase.Triggered
            ? 'The price stayed low for long enough. Now the contract works out what everyone gets.'
            : 'This last check shows that the price stayed low, and works out what everyone gets.',
        button: isOver || round.phase === Phase.Triggered ? 'Work out the amounts' : 'Open the payout',
        more: (
          <>
            {round.phase === Phase.Active && !isOver && timer}
            <p>
              The contract works out every payment on the encrypted numbers. No total and no amount is opened, and
              nobody else learns what you get.
            </p>
          </>
        ),
      };
    }
    default: {
      const isCancelled = round.phase === Phase.Cancelled;
      return {
        title: isCancelled ? 'Take back what you paid' : 'Collect your money',
        text: isCancelled
          ? 'The round was cancelled, so everyone gets back exactly what they paid.'
          : `The round ended ${round.triggered ? 'with' : 'without'} a payout. What you are owed goes to your private balance.`,
        button: isCancelled ? 'Take it back' : 'Collect',
        more: (
          <>
            {isCancelled && (
              <p>
                A round is cancelled if fewer than {MIN_PER_SIDE} buyers or {MIN_PER_SIDE} investors have paid, or if
                too little time is left for cover to run.
              </p>
            )}
            <p>
              Everyone can see that this wallet collected, and when, but not how much. Collect even if it may owe you
              nothing: everyone can see who never collects, and may guess why. It can be done once.
            </p>
          </>
        ),
      };
    }
  }
}

function wordsForDrop({ wait, advance }: DemoStep, round: Round, now: number): Omit<Words, 'more'> {
  const why = wait?.why;
  const price = formatPrice(DROPPED_PRICE);
  if (why === 'late') {
    return {
      title: 'No payout in this round',
      text: 'Too little time is left to show the price low. When cover ends, you can finish the round and collect.',
      button: '',
    };
  }
  if (round.phase === Phase.Closing && isTooLate(round)) {
    return {
      title: 'Finish the round',
      text: 'Too little time is left for cover to run, so it will be cancelled and everyone gets back what they paid.',
      button: 'Finish the round',
    };
  }
  if (advance?.dropPrice === false) {
    return {
      title: 'Start cover',
      text: `Too little time is left for a payout. Cover runs until ${formatTime(round.expiry)}, and then you can finish the round and collect.`,
      button: 'Start cover',
    };
  }
  const isAgain = round.phase === Phase.Active && round.lastReading !== 0;
  if (why === 'rest') {
    return {
      title: isAgain ? 'The price is going back up' : 'One moment',
      text: isAgain
        ? 'It did not stay low for long enough, so it has to fall once more.'
        : 'Someone else has just lowered the demo price, with too little time left for you. The next drop is yours.',
      button: '',
    };
  }
  const isLow = (round.sources[0]?.droppedUntil ?? 0) > now;
  if (isAgain && isLow) {
    return {
      title: 'Start the timer again',
      text: hasLapsed(round, now)
        ? 'The last check is too long ago, so the timer starts again from zero.'
        : 'The price is low, and a check starts the timer.',
      button: 'Check the price',
    };
  }
  return {
    title: isAgain ? 'Let the price fall again' : 'Let the price fall',
    text:
      round.phase === Phase.Closing
        ? `This starts your cover and lowers the demo price to ${price}, as if USDT had slipped.`
        : `This lowers the demo price to ${price}, as if USDT had slipped.`,
    button: 'Lower the price',
  };
}

const DropMore = ({ step, round, timer }: { step: DemoStep; round: Round; timer: ReactNode }) => (
  <>
    {round.phase === Phase.Closing && (
      <p>
        First, Zama’s network opens one thing about this round: whether it has at least {MIN_PER_SIDE} buyers and{' '}
        {MIN_PER_SIDE} investors, as a yes or no. If yes, cover starts. If no, the round is cancelled and everyone can
        take back what they paid.
      </p>
    )}
    {step.advance?.dropPrice === false || step.wait?.why === 'late' ? (
      <p>Without a payout, the premium for the cover that a buyer got is spent.</p>
    ) : (
      <>
        <p>
          The demo price then falls for {formatDuration(DROP_SECONDS)} and goes back up by itself. It is not the real
          USDT price. It is one price for all demo rounds that use it, so it falls for all of them, and nobody can join
          one while it is low.
        </p>
        {timer}
      </>
    )}
  </>
);

interface GetFeesProps {
  account: Address;
  wallet: WalletState;
  fees: bigint;
  heading: React.RefObject<HTMLHeadingElement | null>;
}

/** The wallet cannot pay the network fees: first the address to send, then where to. */
function GetFees({ account, wallet, fees, heading }: GetFeesProps) {
  const { copied, copy } = useCopy();
  return (
    <Guide
      {...BEFORE}
      heading={heading}
      title="Get a little tBNB"
      act={
        copied === 'yes' ? (
          <a className="button" href={FAUCET_BOT_URL} target="_blank" rel="noreferrer">
            How to reach the bot
          </a>
        ) : (
          <Button onClick={() => void copy(account)}>Copy my address</Button>
        )
      }
      status={
        <div role="status" className="progress-note">
          {copied === 'yes' && <p>Copied. Paste it to the bot, then come back.</p>}
          {copied === 'failed' && <p>Copying did not work here. Press and hold the address to copy it.</p>}
        </div>
      }
      more={
        <>
          <p className="fine">
            You need {formatTbnb(fees, 'up')} tBNB and have {formatTbnb(wallet.tbnb, 'down')}. This page goes on by
            itself when it arrives.
          </p>
          <Fold title="Other ways to get it">
            <p>
              According to BNB Chain, the bot asks for no BNB on the main network. The{' '}
              <a href={FAUCET_URL} target="_blank" rel="noreferrer">
                web faucet
              </a>{' '}
              is a second way, but asks for 0.002 BNB there.
            </p>
            <p>
              <a href={explorerUrl(account)}>See this wallet on BscScan</a>
            </p>
          </Fold>
        </>
      }
    >
      <p className="guide__lead">
        It pays the network fees, and is free. Send your address to the Telegram bot {FAUCET_BOT}.
      </p>
      <p className="address guide__address">{account}</p>
    </Guide>
  );
}

/** After collecting: one signature, and then what came of it, beside what everyone else sees. */
function Result({
  round,
  position,
  next,
  isFresh,
}: {
  round: Round;
  position: Position;
  next: Round | undefined;
  /** Whether it takes the place of the button that collected. */
  isFresh: boolean;
}) {
  const opener = useOpen();
  const { opened, opening, open } = opener;
  const { paid, cover, deposit, payout } = position;
  const heading = useRef<HTMLHeadingElement>(null);
  const [paidValue, coverValue, depositValue] = [opened[paid], opened[cover], opened[deposit]];
  const received = payout ? opened[payout] : undefined;
  const isOpen =
    paidValue !== undefined && coverValue !== undefined && depositValue !== undefined && received !== undefined;
  useFocusKeeper(heading, String(isOpen));
  useEffect(() => {
    if (isFresh && document.activeElement === document.body) heading.current?.focus();
  }, [isFresh]);
  const again = next && (
    <p>
      <Link to={`/try/${String(next.id)}`}>Do it again in another round</Link>
    </p>
  );
  const record = `/public/${String(round.id)}`;

  if (!isOpen) {
    const handles = [paid, cover, deposit, payout].filter((handle) => handle !== null);
    return (
      <Guide
        {...DONE}
        heading={heading}
        title="See what you received"
        act={
          <Button
            busy={opening !== null}
            onClick={() => void open(handles.map((handle) => ({ handle, contract: ADDRESSES.quietCover })))}
          >
            {opening ? 'Opening' : 'Open my result'}
          </Button>
        }
        status={<OpeningStatus opener={opener} />}
        more={
          <Fold>
            <p>
              Your money has arrived in your private balance already. The amounts are sealed, also to this page. Your
              signature proves to Zama’s network that you are the owner. It is not a transaction.
            </p>
            <p>What you open stays on this page, and is gone when you reload or leave it.</p>
            <p>
              This was round {round.id}. <Link to={record}>See its public record</Link>
            </p>
            {again}
          </Fold>
        }
      >
        <p className="guide__lead">
          Sign once in your wallet to open it, for you alone. It is free and moves no money.
        </p>
      </Guide>
    );
  }
  const isBuyer = coverValue > 0n;
  return (
    <Guide
      {...DONE}
      heading={heading}
      title={
        paidValue === 0n ? (
          NOT_CHARGED
        ) : (
          <>
            You paid {formatAmount(paidValue)}.{' '}
            <span className="guide__received">You received {formatAmount(received)}.</span>
          </>
        )
      }
      act={
        <Link className="button" to={record}>
          See what everyone else sees
        </Link>
      }
      more={
        <>
          <Fold title="More about this result">
            <p>{resultOf(round, { paid: paidValue, cover: coverValue, deposit: depositValue }, received)}</p>
            <p>
              All amounts are in test USDC. Only you can open them. But the six other wallets in this round are ours, so
              we can work out your side, and nearly your amount, if you were the only other one. Strangers outside the
              round cannot.
            </p>
          </Fold>
          {again}
        </>
      }
    >
      <Compare
        caption={`Your record in round ${String(round.id)}`}
        rows={[
          {
            label: 'Side',
            you: paidValue === 0n ? 'None' : SIDE_NAME[isBuyer ? 'buy' : 'invest'],
            everyone: <Sealed />,
          },
          { label: 'Paid', you: formatAmount(paidValue), everyone: <Sealed /> },
          { label: 'Received', you: formatAmount(received), everyone: <Sealed /> },
        ]}
      />
    </Guide>
  );
}
