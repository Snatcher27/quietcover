// The demo for someone without a wallet, in three presses. Which step is due, and every step itself, are those of the
// demo with a wallet: here they only follow each other without being asked for.
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link, useNavigate } from 'react-router';
import type { Address } from 'viem';
import { useConnect, useConnection, useConnectors } from 'wagmi';

import { costOf, madeChoice } from '../lib/choice';
import { MOST_GAS_PRICE, transactionUrl } from '../lib/config';
import { useChainNow, type Snapshot } from '../lib/contract';
import { costsFrom, DEMO_KINDS, hasLapsed, stepFor, type Demo } from '../lib/demo';
import { moneyCall, operatorCall } from '../lib/demoCalls';
import { visitorRound } from '../lib/drop';
import { DROPPED_PRICE, priceAt } from '../lib/feed';
import { formatAmount, formatDuration, formatPrice, timeLeft } from '../lib/format';
import { GUEST, hasGuest } from '../lib/guest';
import { isPassing, useGuestFees, useGuestStatus, type FeeAnswer } from '../lib/guestFees';
import { goesOn, PARTS, partOf, USUAL, type Part, type Press } from '../lib/guestRun';
import { isFailing } from '../lib/isFailing';
import type { Position } from '../lib/positions';
import { CLOCK_ERROR, joinPause, Phase, type Pause, type Round } from '../lib/roundStatus';
import { ADVANCE_KINDS, type Kind, type Transactions } from '../lib/transactions';
import { useAuto, useTooLong } from '../lib/useAuto';
import { useAwake } from '../lib/useAwake';
import { useDemo, type Gone } from '../lib/useDemo';
import { useDemoAct } from '../lib/useDemoAct';
import { useFocusKeeper } from '../lib/useFocusWhen';
import { useJoin } from '../lib/useJoin';
import { useKnownMoney } from '../lib/useKnownMoney';
import { useResult } from '../lib/useResult';
import { useFrozen, useSteady } from '../lib/useSteady';
import { feesFor, useWalletState } from '../lib/walletState';
import { BACK, isLow, storyOf, UP, type Story } from '../scene/story';
import { Guide } from './Guide';
import { Button, Compare, Fold, Notice, Price, Sealed } from './ui';
import { WalletButton } from './WalletButton';

const STEPS = DEMO_KINDS.length;
/** The start has no number yet, so it says how long all of it takes. */
const START = { label: 'Free demo, about 3 minutes', done: 0, of: STEPS, story: UP };
const at = (part: Part, done: number) => ({
  label: `Step ${String(part)} of ${String(PARTS)}`,
  done,
  of: STEPS,
});

export interface Guest {
  press: Press | null;
  setPress: (press: Press | null) => void;
  /** Whether something was pressed since the page was opened. Then the heading of what follows takes the focus. */
  isFresh: boolean;
  /** What is chosen for the next press. */
  amount: string;
  setAmount: (amount: string) => void;
}

/**
 * Takes the focus over from a button that is gone, also when another component has taken its place. What follows a press,
 * and each screen with another heading, is shown from its top, with the heading and the progress in sight.
 */
function useHeading(isFresh: boolean, screen: string) {
  const heading = useRef<HTMLHeadingElement>(null);
  const wasFresh = useRef(isFresh);
  const title = useRef<string | null>(null);
  useEffect(() => {
    const now = heading.current?.textContent;
    // Another component has the heading.
    if (now === undefined) return;
    if (title.current === null ? isFresh : title.current !== now) scrollTo(0, 0);
    title.current = now;
  });
  useEffect(() => {
    // A new address of the page has moved it to the main part.
    const isLost = document.activeElement === document.body || document.activeElement?.tagName === 'MAIN';
    if (wasFresh.current && isLost) heading.current?.focus();
  }, []);
  useFocusKeeper(heading, screen);
  return heading;
}

const Tour = ({ quiet = false }: { quiet?: boolean }) => (
  <Link className={`button${quiet ? ' button--quiet' : ''}`} to="/tour">
    See a real run
  </Link>
);
const OwnWallet = () => <WalletButton quiet label="Use my own wallet" />;

/** The one thing to press, and beside it the quiet way round. */
const Acts = ({ children }: { children: ReactNode }) => <div className="guide__acts">{children}</div>;

/** Forgets this guest wallet for a new one, and begins again. */
function useStartOver({ setPress }: Pick<Guest, 'setPress'>) {
  const navigate = useNavigate();
  const [hasFailed, setFailed] = useState(false);
  const startOver = async () => {
    setFailed(false);
    try {
      const { renewGuest } = await import('../lib/guestSigner');
      setPress(null);
      void navigate('/try', { replace: true });
      renewGuest();
    } catch {
      setFailed(true);
    }
  };
  const problem = hasFailed && (
    <Notice title="The new guest wallet did not load">
      Nothing has changed. Check your internet connection, then try again.
    </Notice>
  );
  return { startOver, problem };
}

// ---------------------------------------------------------------------------------------------------------------------
// When it cannot run

type Why =
  | Exclude<FeeAnswer, 'sent' | 'funded' | 'ready' | 'used'>
  /** No demo round has its last place free. */
  | 'no-round'
  /** The price is low. This guest may have let it fall, in the run before. */
  | 'paused'
  /** There is no price to go by, and the contract takes no join without one. */
  | 'no-price'
  /** Paid, as far as we know, but not there. */
  | 'late'
  /** The network's fees are higher than what a guest wallet pays. */
  | 'dear';

const pauseWhy = ({ reason }: Pause): Why => (reason === 'low' ? 'paused' : 'no-price');

/** The same for an answer of the endpoint, if it stands in the way. */
const whyOf = (code: FeeAnswer | null | undefined): Why | null =>
  !code || code === 'sent' || code === 'funded' || code === 'ready' ? null : code === 'used' ? 'not-ready' : code;

const LATER = 'You can see a real run that is over, or use a wallet of your own.';
/** Said in their own words, or soon over. */
const WITHOUT_LATER: readonly Why[] = ['no-round', 'paused'];
const WHY: Record<Why, { title: string; text: string }> = {
  'no-round': {
    title: 'No demo round is open right now',
    text: 'New ones open a few times a day. Until then, you can see a real run that is over.',
  },
  paused: {
    title: 'The demo price is low right now',
    text: 'Nobody can buy protection while it is low. Anyone can let it fall, for 10 minutes each time. This page goes on by itself as soon as the price in an open round is back up.',
  },
  'no-price': {
    title: 'There is no fresh price right now',
    text: 'Nobody can buy protection without one. This page goes on by itself once there is one.',
  },
  late: {
    title: 'Our payment has not arrived yet',
    text: 'We sent your guest wallet the money for its network fees, and the test network does not show it yet. We keep looking, and this page goes on by itself.',
  },
  'limit-visitor': {
    title: 'You have had today’s free runs',
    text: 'We pay for five guests a day on each internet connection. Come back tomorrow.',
  },
  'limit-today': {
    title: 'Today’s free runs are used up',
    text: 'We pay for a fixed number of guests a day. Come back tomorrow.',
  },
  'no-money': { title: 'Guest mode is taking a break', text: 'Our wallet that pays for guests is empty.' },
  'not-ready': { title: 'Guest mode is not open yet', text: '' },
  'bad-request': { title: 'Guest mode does not work here', text: '' },
  'chain-silent': {
    title: 'The test network is not answering',
    text: 'We keep asking, and this page goes on by itself.',
  },
  silent: {
    title: 'Our server is not answering',
    text: 'Check your internet connection. We keep asking, and this page goes on by itself.',
  },
  dear: {
    title: 'The test network is too busy right now',
    text: 'Its fees are higher than we can pay. This page goes on by itself once they are lower.',
  },
};

/** Why a new guest would not get a run right now, if that is known, and whether one surely would. */
function useLimit() {
  const status = useGuestStatus();
  return {
    isKnown: status !== undefined,
    isOpen: status === 'ready',
    limit: status && !isPassing(status) ? whyOf(status) : null,
  };
}

const Limit = ({ why }: { why: Why }) => (
  <>
    <strong>{WHY[why].title}.</strong> {WHY[why].text}
  </>
);

interface CannotProps {
  why: Why;
  heading?: RefObject<HTMLHeadingElement | null>;
  /** Until when, if that is known. */
  seconds?: number | null;
  where?: ReturnType<typeof at>;
  story?: Story;
  more?: ReactNode;
}

/** Why it cannot run, and two other ways. */
function Cannot({ why, heading, seconds, where = START, story = UP, more }: CannotProps) {
  return (
    <Guide
      {...where}
      story={story}
      heading={heading}
      title={WHY[why].title}
      act={
        <Acts>
          <Tour />
          <OwnWallet />
        </Acts>
      }
      status={<p className="hidden">{WHY[why].title}</p>}
      more={more}
    >
      <p className="guide__lead">
        {WHY[why].text} {!WITHOUT_LATER.includes(why) && LATER}
      </p>
      {seconds != null && <Countdown title="It opens again in" seconds={seconds} />}
    </Guide>
  );
}

const Countdown = ({ title, seconds, children }: { title: string; seconds: number; children?: ReactNode }) => (
  <div className="guide__wait">
    <p>
      {title} <strong>{timeLeft(seconds)}</strong>
    </p>
    {children}
  </div>
);

// ---------------------------------------------------------------------------------------------------------------------
// The start

/** Amounts to choose from, all small enough to be filled whole beside the wallets that are in every demo round. */
const AMOUNTS = ['500', USUAL, '2000', '5000'];

const priceOf = (amount: string, round: Round) => {
  const made = madeChoice({ side: 'buy', amount }, round);
  return made && { amount: formatAmount(made.amount), cost: formatAmount(costOf('buy', made.amount, round.rateBps)) };
};

interface StartProps extends Guest {
  round: Round;
  now: number;
  /** The guest wallet has its fees already, or may have. */
  isPaid: boolean;
  isBusy?: boolean;
  problem?: string;
  onBuy: () => void;
  more?: ReactNode;
}

function Start({ round, now, isPaid, isBusy, problem, onBuy, more, isFresh, amount, setAmount }: StartProps) {
  const status = useGuestStatus();
  const pause = joinPause(round, now);
  const why = (isPaid ? null : whyOf(status)) ?? (pause && pauseWhy(pause));
  const heading = useHeading(isFresh, String(why));
  if (why) {
    const seconds = why === 'paused' && pause?.until ? pause.until - now : null;
    return <Cannot {...{ why, heading, seconds, more }} story={storyOf(round, 1, now)} />;
  }
  const price = priceOf(amount, round);
  return (
    <Guide
      {...START}
      story={storyOf(round, 1, now)}
      heading={heading}
      title="Try it now, without a wallet"
      act={
        <Acts>
          <Button busy={isBusy === true || !price} onClick={onBuy}>
            Buy protection
          </Button>
          <OwnWallet />
        </Acts>
      }
      status={problem && <Notice title="Nothing was sent">{problem}</Notice>}
      more={
        <>
          <p className="fine">Test money, a test network and a demo price. It costs you nothing.</p>
          {more}
          <Fold title="Good to know">
            <p>
              This is a real run on BNB testnet, a network for trying things out. It takes about 3 minutes. For half of
              that, the price has to stay low.
            </p>
            <p>
              Your browser makes a guest wallet for you. Its key stays in this browser, and we do not get it. It is only
              for this demo, so do not send anything to it.
            </p>
            <p>
              We pay its network fees from the one address that pays for every guest, which is how anyone can tell. How
              much you buy is sealed in your browser before it is sent. Others may still guess{' '}
              {formatAmount(1_000_000_000n)}, as that is what this page starts with. In a real round the six other
              wallets would belong to strangers.
            </p>
          </Fold>
        </>
      }
    >
      <p className="guide__lead">
        A digital dollar should always be worth $1. Buy protection, let the price fall, and collect the payout.
      </p>
      {price && (
        <div className="guide__choice">
          <p>
            You buy <strong>{price.amount} of protection</strong> for <strong>{price.cost}</strong>, in test money. If
            the price stays low, it pays you {price.amount}.
          </p>
          <details>
            <summary>Change</summary>
            <fieldset className="sizes">
              <legend>How much protection?</legend>
              {AMOUNTS.filter((one) => priceOf(one, round)).map((one) => (
                <label key={one}>
                  <input
                    type="radio"
                    name="protection"
                    checked={one === amount}
                    onChange={() => {
                      setAmount(one);
                    }}
                  />
                  <span>{priceOf(one, round)?.amount}</span>
                </label>
              ))}
            </fieldset>
          </details>
        </div>
      )}
      <p>
        Everyone can tell that a guest buys, but not how much. We can nearly work that out, as the six other wallets in
        this demo are ours.
      </p>
    </Guide>
  );
}

/** For someone without a wallet: the first press makes the guest wallet. */
export function GuestStart({ snapshot, ...guest }: Guest & { snapshot: Snapshot }) {
  const now = useChainNow(snapshot.offset);
  const round = visitorRound(snapshot.rounds, now);
  const connectors = useConnectors();
  const { mutate: connect, isPending, error } = useConnect();
  const isBack = hasGuest();
  const connector = connectors.find(({ id }) => id === GUEST);
  const goBack = () => {
    if (connector) connect({ connector });
  };
  const back = (
    <Fold title="Have you begun the demo already?">
      <p>{isBack ? 'Your guest wallet is still in this browser.' : 'Connect the wallet you began with.'}</p>
      {isBack ? (
        <Button quiet onClick={goBack}>
          Go on as a guest
        </Button>
      ) : (
        <WalletButton quiet />
      )}
    </Fold>
  );
  if (!round) return <Cannot why="no-round" more={back} />;
  return (
    <Start
      {...guest}
      {...{ round, now }}
      isPaid={isBack}
      isBusy={isPending}
      problem={error ? 'The guest wallet did not load. Check your internet connection, then try again.' : undefined}
      onBuy={() => {
        guest.setPress({ part: 1, round: round.id, amount: guest.amount, at: Date.now() });
        goBack();
      }}
      more={isBack && back}
    />
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// The run

/** What only the guest sees, beside what everyone else does. */
function Seen({ amount, round, isSent }: { amount: string | null; round: Round; isSent: boolean }) {
  const price = amount === null ? null : priceOf(amount, round);
  const everyone = isSent ? <Sealed /> : 'Nothing yet';
  const own = (value?: string) => value ?? 'Sealed until the end';
  return (
    <Compare
      caption="Who sees what you bought"
      rows={[
        { label: 'Protection', you: own(price?.amount), everyone },
        { label: 'Price paid', you: own(price?.cost), everyone },
      ]}
    />
  );
}

interface WorkingProps {
  line: string | null;
  /** The page counts down to the end of it, so it is not late before that. */
  isCounted?: boolean;
  children?: ReactNode;
}

/** What is being done right now, in one line. Screen readers hear each new one. */
function Working({ line, isCounted = false, children }: WorkingProps) {
  const [slow, setSlow] = useState<string | null>(null);
  useEffect(() => {
    if (line === null || isCounted) return;
    const timer = setTimeout(() => {
      setSlow(line);
    }, 45_000);
    return () => {
      clearTimeout(timer);
    };
  }, [line, isCounted]);
  return (
    <>
      <div role="status" className="progress-note">
        {line === null ? (
          <p className="hidden">You can press the button now.</p>
        ) : (
          <p className="guide__line">
            {line}
            {slow === line && !isCounted && '. This takes longer than usual, and goes on by itself'}
          </p>
        )}
        {children}
      </div>
      {line !== null && <div className="opening-bar" aria-hidden="true" />}
    </>
  );
}

/** Whether the guest wallet, if there is one, is still there after a reload. */
function useKept() {
  const [isKept, setKept] = useState(true);
  useEffect(() => {
    void import('../lib/guestSigner').then(
      (signer) => {
        setKept(signer.isKept());
      },
      // Then there is no guest wallet either, and the page says that.
      () => undefined,
    );
  }, []);
  return isKept;
}

/** Said while there is a guest wallet that a reload would lose. */
function NotKept() {
  return useKept() ? null : (
    <p className="fine">
      This browser does not let the page remember anything. Your guest wallet is gone when you close or reload the page.
    </p>
  );
}

interface RunProps extends Guest {
  account: Address;
  snapshot: Snapshot;
}

export function GuestDemo({ account, snapshot, ...guest }: RunProps) {
  const { query, positions, demo, next, ...rest } = useDemo(account, snapshot);
  const heading = useHeading(guest.isFresh, 'reading');
  if (!positions) {
    return isFailing(query) ? (
      <Stopped {...{ heading }} busy={query.isFetching} again={() => void query.refetch()} />
    ) : (
      <Guide
        {...START}
        heading={heading}
        title={guest.press?.part === 1 ? 'Buying your protection' : 'Welcome back'}
        status={<Working line={guest.press?.part === 1 ? 'Making your guest wallet' : 'Looking where you were'} />}
      >
        <NotKept />
      </Guide>
    );
  }
  if (!demo) return <Cannot why="no-round" heading={heading} />;
  const { round, position } = demo;
  return position?.collected ? (
    <Result key={round.id} {...guest} {...{ round, position, next }} now={rest.now} />
  ) : (
    <Run key={round.id} {...guest} {...rest} {...{ account, demo, next }} isNew={positions.length === 0} />
  );
}

interface StoppedProps {
  heading: RefObject<HTMLHeadingElement | null>;
  again: () => void;
  busy?: boolean;
  /** What is known about it, for those who want to know. */
  details?: string;
  title?: string;
  children?: ReactNode;
  where?: ReturnType<typeof at>;
  story?: Story;
}

/** It was tried a few times by itself. Now it takes a press. */
function Stopped({ heading, again, busy, details, title, children, where = START, story = UP }: StoppedProps) {
  return (
    <Guide
      {...where}
      story={story}
      heading={heading}
      title={title ?? 'That did not go through'}
      act={
        <Acts>
          <Button busy={busy} onClick={again}>
            {busy ? 'Trying again' : 'Try again'}
          </Button>
          <Tour quiet />
        </Acts>
      }
      status={<p className="hidden">You can press the button now.</p>}
      more={
        <>
          {details && (
            <Fold title="What went wrong">
              <p>{details}</p>
            </Fold>
          )}
          <NotKept />
        </>
      }
    >
      <p className="guide__lead" role="alert">
        {children ?? 'The test network may be busy, or your internet connection. What is done already stays done.'}
      </p>
    </Guide>
  );
}

/** One call of a step never came back. Only loading the page again is sure to end it. */
function TooLong({ where, ...rest }: Pick<StoppedProps, 'heading'> & { where: ReturnType<typeof at>; story: Story }) {
  const isKept = useKept();
  const reload = (
    <Button
      quiet={!isKept}
      onClick={() => {
        location.reload();
      }}
    >
      {isKept ? 'Load the page again' : 'Begin again'}
    </Button>
  );
  return (
    <Guide
      {...where}
      {...rest}
      title="This takes far too long"
      act={
        <Acts>
          {isKept && reload}
          <Tour quiet={isKept} />
          {!isKept && reload}
        </Acts>
      }
      status={<p className="hidden">You can press the button now.</p>}
    >
      <p className="guide__lead" role="alert">
        {isKept
          ? 'Something did not answer. What is done already stays done, and it goes on from there.'
          : 'Something did not answer. You can keep waiting. If you begin again you lose this guest wallet, as this browser does not let the page remember it.'}
      </p>
    </Guide>
  );
}

/** Whether a transaction of this kind is one of step `number`. Steps 5 to 7 share theirs. */
const isStepOf = (kind: Kind, number: number) =>
  ADVANCE_KINDS.some((one) => one === kind)
    ? number >= 5 && number <= 7
    : DEMO_KINDS.findIndex((one) => one === kind) === number - 1;

/** How often a guest wallet that cannot be paid any more was replaced without asking, since the page was opened. */
let renewals = 0;
const MOST_RENEWALS = 2;

interface SpentProps extends Pick<StoppedProps, 'heading'> {
  where: ReturnType<typeof at>;
  story: Story;
  isNew: boolean;
  startOver: () => Promise<void>;
  startProblem: ReturnType<typeof useStartOver>['problem'];
}

function Spent({ where, heading, story, isNew, startOver, startProblem }: SpentProps) {
  const { isKnown, limit } = useLimit();
  return (
    <Guide
      {...where}
      {...{ heading, story }}
      title="This guest wallet is used up"
      act={
        <Acts>
          {limit ? (
            <>
              <Tour />
              <OwnWallet />
            </>
          ) : (
            <>
              <Button busy={!isKnown} onClick={() => void startOver()}>
                Start again with a new one
              </Button>
              <Tour quiet />
            </>
          )}
        </Acts>
      }
      status={startProblem ? startProblem : <p className="hidden">You can press the button now.</p>}
    >
      <p className="guide__lead" role="alert">
        It has too little left to pay the network fees.{' '}
        {isNew ? 'Nothing was bought with it.' : 'What it bought stays behind in this round. It was only test money.'}
      </p>
      {limit && (
        <p>
          <Limit why={limit} />
        </p>
      )}
    </Guide>
  );
}

/** For a run that only has to wait for its end. It is given up only for a new one that is sure to be paid for. */
function GiveUp({ startOver, startProblem }: Pick<SpentProps, 'startOver' | 'startProblem'>) {
  const { isOpen, limit } = useLimit();
  if (!isOpen) {
    return (
      <p className="fine">
        {limit && <Limit why={limit} />} <Link to="/tour">See a real run meanwhile</Link>
      </p>
    );
  }
  return (
    <>
      <p className="fine">
        If you begin a new run, this browser forgets this guest wallet and the test money in it, and you cannot open how
        this run ended.
      </p>
      <Button quiet onClick={() => void startOver()}>
        Give this run up and begin a new one
      </Button>
      {startProblem}
    </>
  );
}

interface OneRunProps extends Guest {
  account: Address;
  tx: Transactions;
  now: number;
  demo: Demo;
  gone: Gone | null;
  next: Round | undefined;
  /** It is in no round yet. */
  isNew: boolean;
}

function Run({ account, tx, now, demo, gone, next, isNew, ...guest }: OneRunProps) {
  const { press, setPress, isFresh } = guest;
  const { round } = demo;
  const { status } = useConnection();
  // Until the money for the fees is there, it is looked for more often.
  const query = useWalletState(account, round.id, 1n);
  const wallet = useSteady(query.state, tx.pending !== null);
  const isKnown = useKnownMoney(account, tx, query.state?.balance, ['money']);
  const enough = useFrozen(query.state && isKnown, tx.pending !== null) ?? false;
  const { stage, problem, join } = useJoin(account, round, tx);
  const { working, note, act } = useDemoAct(round.id, tx);
  const { startOver, problem: startProblem } = useStartOver(guest);

  const step = stepFor(demo, wallet, enough, now);
  const number = step?.number ?? 0;
  const part = partOf(number);
  const made = madeChoice({ side: 'buy', amount: press?.amount ?? '' }, round);
  const isOn = step !== undefined && goesOn(press, number, round.id) && (number > 3 || made !== null);
  const pause = number === 3 && !stage ? joinPause(round, now) : null;
  const isSending = tx.asking !== null || tx.pending !== null;
  const busy = isSending || stage !== null || working !== null || wallet?.busy === true;
  const isShort =
    wallet !== undefined && step !== undefined && !busy && wallet.tbnb < feesFor(costsFrom(step), wallet.gasPrice);
  // The guest wallet signs nothing that dear. What it is paid would not last, so it is not asked for.
  const isDear = isOn && !busy && !step.wait && wallet !== undefined && wallet.gasPrice > MOST_GAS_PRICE;
  const fees = useGuestFees(account, isOn && isShort && !isDear);

  // The guest wallet gives back the hash of whatever may have been sent, so this should not happen. If it does, the
  // page looks for it on the chain, and does not send it again by itself.
  const [accepted, setAccepted] = useState<object | null>(null);
  const isUnclear = tx.failed !== null && !tx.failed.certain && tx.failed !== accepted;
  const what = `${String(number)} ${String(round.lowSince)} ${String(round.lastReading)}`;
  // A transaction that was refused has cost its fee all the same. It is not sent again unless someone asks for it, or
  // the round has moved on.
  const [refusal, setRefusal] = useState<{ ended: object; what: string } | null>(null);
  const { ended, subject } = tx;
  const isOwnRefusal =
    ended?.how === 'reverted' &&
    !ended.overtaken &&
    isStepOf(ended.kind, number) &&
    (subject?.round ?? round.id) === round.id;
  if (isOwnRefusal && refusal?.ended !== ended) setRefusal({ ended, what });
  const isRefused = isOwnRefusal && refusal?.what === what && ended !== accepted;
  // Nobody can buy right now, so that is why the purchase was refused. It goes on once they can.
  if (isRefused && pause) setAccepted(ended);
  const isDue =
    isOn &&
    !busy &&
    !isShort &&
    !isDear &&
    wallet !== undefined &&
    !step.wait &&
    !pause &&
    !isUnclear &&
    !isRefused &&
    status === 'connected';
  const isTooLong = useTooLong(what, isOn && busy);
  const auto = useAuto(what, isDue, async () => {
    if (number === 1) {
      const call = moneyCall(round);
      if (call) await tx.send('money', call);
    } else if (number === 2) {
      await tx.send('operator', operatorCall(now));
    } else if (number === 3) {
      if (!made || !press) return;
      // From here on, what was pressed is known to belong to this round.
      setPress({ ...press, round: round.id });
      await join(made.side, made.amount);
    } else {
      await act(number);
    }
  });

  // No node has known it for a minute. The guest wallet gives the next one the same number, so only one can count.
  const { stopWaiting } = tx;
  useEffect(() => {
    stopWaiting?.();
  }, [stopWaiting]);

  // A wallet that gets no second payment, is in no round and holds nothing is replaced by a new one.
  const { trouble } = fees;
  const isEmpty = wallet?.tbnb === 0n && wallet.balance === null && wallet.ordinary === 0n;
  const [hasNoNew, setNoNew] = useState(false);
  const isRenewing = trouble === 'used' && isNew && isEmpty && !hasNoNew && renewals < MOST_RENEWALS;
  useEffect(() => {
    if (!isRenewing) return;
    renewals++;
    void import('../lib/guestSigner').then(
      ({ renewGuest }) => {
        renewGuest();
      },
      () => {
        setNoNew(true);
      },
    );
  }, [isRenewing]);

  const isRunning = round.phase === Phase.Active && round.lowSince !== 0 && (number === 6 || number === 7);
  useAwake(isOn);
  const hasRestarted = useRestarted(round.lowSince);

  const why = pause
    ? pauseWhy(pause)
    : isDear
      ? 'dear'
      : isOn && isShort && !isRenewing
        ? (whyOf(trouble) ?? (fees.isLate && wallet.tbnb === 0n ? 'late' : null))
        : null;
  // It was paid, and too little of it is left. At these fees it would have lasted, so it went into refused steps.
  const isUsed = why !== null && !pause && !isDear && trouble === 'used';
  const isSpent = isUsed || (isOn && isShort && !isDear && fees.isPaid && wallet.tbnb > 0n);
  const isStopped = isOn && (auto.isStuck || isUnclear || isRefused);
  const isUnread = (!step || !wallet) && isFailing(query);
  const kind =
    why ??
    (isSpent ? 'spent' : isUnread ? 'unread' : isTooLong ? 'long' : isStopped ? 'stopped' : isOn ? 'on' : 'ready');
  const heading = useHeading(isFresh || gone !== null, `${String(part)} ${kind} ${String(step?.wait?.why)}`);

  const story = storyOf(round, number, now);
  const where = at(part, Math.max(0, number - 1));
  const news =
    gone !== null && number <= 3
      ? `${gone.why === 'low' ? `The price in round ${String(gone.round)} was low` : `Someone else took the last place in round ${String(gone.round)}`}, so you go on with round ${String(round.id)}.${gone.refused ? ' The purchase was refused, and only the network fee was used. We paid that.' : ''}`
      : null;

  if (isUnread) {
    return <Stopped {...{ heading, story }} busy={query.isFetching} again={() => void query.refetch()} />;
  }
  if (!step || !wallet) {
    return (
      <Guide
        {...where}
        {...{ heading, story }}
        title={press?.part === 1 ? 'Buying your protection' : 'Welcome back'}
        status={<Working line={press?.part === 1 ? 'Making your guest wallet' : 'Looking where you were'} />}
      >
        <NotKept />
      </Guide>
    );
  }
  if (number <= 3 && !isOn) {
    return (
      <Start
        {...guest}
        {...{ round, now }}
        isPaid={!isShort}
        onBuy={() => {
          setPress({ part: 1, round: round.id, amount: guest.amount, at: Date.now() });
        }}
        more={
          <>
            {press?.part === 1 && (
              <p className="fine" role="alert">
                The page was reloaded, and it does not remember amounts. Choose again how much protection you want.
              </p>
            )}
            <NotKept />
          </>
        }
      />
    );
  }
  if (isSpent) return <Spent {...{ heading, where, story, isNew, startOver, startProblem }} />;
  if (why) {
    return <Cannot {...{ why, heading, where, story }} seconds={pause?.until != null ? pause.until - now : null} />;
  }
  if (isTooLong) return <TooLong {...{ heading, where, story }} />;

  if (isStopped) {
    return (
      <Stopped
        {...{ heading, where, story }}
        title={isUnclear ? 'We are not sure that it was sent' : isRefused ? 'The network refused it' : undefined}
        details={isRefused ? undefined : (problem?.text ?? note?.text ?? tx.failed?.text)}
        again={() => {
          setAccepted(isRefused ? ended : tx.failed);
          auto.again();
        }}
      >
        {isUnclear
          ? 'We are looking for it on the test network, and go on by ourselves if it is there.'
          : isRefused
            ? 'Only a small part of the network fees was lost, and we paid those. Each new try costs a little again.'
            : undefined}
      </Stopped>
    );
  }

  const [source] = round.sources;
  const price8 = source && priceAt(source, now);
  const low = formatDuration(round.lowFor);
  const isSent = number > 3 || (isSending && tx.subject?.kind === 'join');
  const words = wordsFor(number, round, now, step.wait?.why);
  const waiting = step.wait && waitFor(step.wait);
  const opensAt = isRunning ? round.lowSince + round.lowFor + CLOCK_ERROR : null;
  // The one thing to press, or what it waits for.
  const button = !isOn && !waiting && (
    <Button
      key={part}
      onClick={() => {
        setPress({ part, round: round.id, amount: press?.round === round.id ? press.amount : null, at: Date.now() });
      }}
    >
      {words.button}
    </Button>
  );
  const isHeld = waiting !== undefined && step.wait?.why !== 'timer';
  const line = button
    ? null
    : isHeld
      ? 'Waiting. This page goes on by itself'
      : auto.isRetry && !busy
        ? 'That did not work yet. Trying again'
        : lineFor({ number, stage, working, isShort, isSending, isOver: round.phase !== Phase.Active });

  return (
    <Guide
      {...where}
      {...{ heading, story }}
      title={isOn && !isHeld ? words.doing : words.title}
      // Sealing takes all the browser has.
      paused={stage === 'preparing' || stage === 'sealing'}
      price={
        price8 != null &&
        number >= 4 &&
        number <= 7 &&
        round.phase <= Phase.Active && (
          <span className={isLow(round, now) ? 'is-low' : undefined}>
            <Price price8={price8} demo={source?.demo ?? null} />
          </span>
        )
      }
      act={
        button ||
        (opensAt !== null && opensAt > now ? (
          <Countdown title="Payout opens in" seconds={opensAt - now}>
            <p className="fine">Stay on this page. It checks the price for you.</p>
          </Countdown>
        ) : isHeld ? (
          <Countdown title={waiting.title} seconds={waiting.until - now}>
            {step.wait?.why === 'late' && next ? (
              <GiveUp {...{ startOver, startProblem }} />
            ) : (
              <p className="fine">
                <Link to="/tour">See a real run meanwhile</Link>
              </p>
            )}
          </Countdown>
        ) : undefined)
      }
      status={
        <Working line={line} isCounted={isHeld || (opensAt !== null && opensAt > now)}>
          {hasRestarted && !isHeld && number >= 5 && number <= 7 && (
            <p>A price check came too late, so the time started again from zero. There is nothing you have to do.</p>
          )}
          {(number === 6 || number === 7) && press?.part !== 2 && !round.triggered && (
            <p>Someone else let the price fall for your round, so it goes on already.</p>
          )}
        </Working>
      }
      more={
        <>
          <Fold>
            {part === 1 ? (
              <p>
                Your guest wallet gets test money, pays for your protection, and takes the last place in the round. The
                amounts are sealed in your browser first, so others see that this wallet joined, but not how much it
                bought.
              </p>
            ) : part === 2 ? (
              <p>
                The price is a demo price that anyone can lower for 10 minutes. It is not the real one. Your protection
                pays once the price was low for {low}. This page checks that on the network, and each check is a real
                transaction.
              </p>
            ) : (
              <p>
                Your money moves to the sealed balance of your guest wallet. Then its key opens the amounts, for you
                alone. Everyone can see that you collected, but not how much.
              </p>
            )}
            <p className="fine">
              This is round {round.id}. <Link to={`/public/${String(round.id)}`}>See what is public about it</Link>
              {tx.pending && (
                <>
                  {' '}
                  or <a href={transactionUrl(tx.pending.hash)}>the transaction on its way</a>
                </>
              )}
            </p>
          </Fold>
          <NotKept />
        </>
      }
    >
      <p className="guide__lead">{words.text}</p>
      {news && (
        <p role="alert" className="guide__news">
          {news}
        </p>
      )}
      <Seen amount={press?.round === round.id || number <= 3 ? (press?.amount ?? null) : null} {...{ round, isSent }} />
    </Guide>
  );
}

/** Whether the time for which the price must stay low has started again since this was first shown. */
function useRestarted(lowSince: number) {
  const [seen, setSeen] = useState(lowSince);
  const [has, setHas] = useState(false);
  if (lowSince !== seen) {
    setSeen(lowSince);
    if (seen !== 0 && lowSince !== 0) setHas(true);
  }
  return has;
}

function waitFor({ why, until }: { why: 'places' | 'timer' | 'rest' | 'late'; until: number }) {
  const titles = {
    places: 'The round closes in',
    timer: 'Next price check in',
    rest: 'The price can fall again in',
    late: 'Your protection ends in',
  };
  return { title: titles[why], until };
}

interface Words {
  /** While it waits for a press, or for something else. */
  title: string;
  /** While it goes on by itself. */
  doing: string;
  text: string;
  button: string;
}

function wordsFor(number: number, round: Round, now: number, wait?: string): Words {
  const line = formatPrice(round.triggerPrice8);
  const low = formatDuration(round.lowFor);
  if (number <= 4) {
    return {
      title: 'Buying your protection',
      doing: 'Buying your protection',
      text: 'Your browser seals the amounts before they are sent. The network only ever gets them sealed.',
      button: 'Buy protection',
    };
  }
  if (number >= 8) {
    const isCancelled = round.phase === Phase.Cancelled;
    return {
      title: isCancelled ? 'You get your money back' : round.triggered ? 'Your payout is ready' : 'The round is over',
      doing: isCancelled ? 'Taking your money back' : 'Collecting your money',
      text: isCancelled
        ? 'The round was cancelled, so everyone gets back exactly what they paid.'
        : round.triggered
          ? 'The price stayed low, so your protection pays. Only you can open how much.'
          : 'There was no payout. Collect to see how it ended for you.',
      button: isCancelled ? 'Take it back' : 'Collect',
    };
  }
  if (wait === 'late') {
    return {
      title: 'No payout in this round',
      doing: 'No payout in this round',
      text: 'Too little time is left for the price to stay low. You can finish when your protection ends.',
      button: '',
    };
  }
  if (wait === 'rest' && isLow(round, now)) {
    return {
      title: 'The price is low, but not for long enough',
      doing: 'The price is low, but not for long enough',
      text: 'It goes back up before your protection could pay. After that it can fall again.',
      button: '',
    };
  }
  if (wait === 'rest') {
    return {
      title: 'The price is going back up',
      doing: 'The price is going back up',
      text: round.lowSince
        ? 'This time it was not low for long enough. It can fall once more in a moment.'
        : 'It was low until just now. In a moment it can fall again, for you.',
      button: '',
    };
  }
  if (number === 7 && round.phase === Phase.Active && round.readAt >= round.expiry) {
    return {
      title: 'Your protection has ended',
      doing: 'Your protection has ended',
      text: 'There was no payout in this round.',
      button: '',
    };
  }
  if (number >= 6) {
    return {
      title: 'The price has fallen',
      doing: 'The price has fallen',
      text: `It is at ${formatPrice(DROPPED_PRICE)}. Once it has stayed low for ${low}, your protection pays.`,
      button: '',
    };
  }
  const isAlready = isLow(round, now);
  return {
    title: isAlready ? 'The price is low already' : 'Now let the price fall',
    doing: hasLapsed(round, now) ? 'Starting the time again' : isAlready ? 'The price is low' : 'The price is falling',
    text: isAlready
      ? `Someone else has let it fall. Your protection pays once it has stayed low for ${low} from your press on.`
      : `Your protection is bought. It pays when the digital dollar stays at ${line} or lower for ${low}.`,
    button: isAlready ? 'Start the time' : 'Let the price fall',
  };
}

interface LineProps {
  number: number;
  stage: string | null;
  working: string | null;
  isShort: boolean;
  isSending: boolean;
  isOver: boolean;
}

function lineFor({ number, stage, working, isShort, isSending, isOver }: LineProps): string {
  if (isShort) return 'Paying the network fees for you';
  switch (number) {
    case 1:
      return 'Getting free test money';
    case 2:
      return 'Allowing the payment';
    case 3:
      return stage === 'sealing'
        ? 'Sealing what you buy. About 15 seconds'
        : stage === 'preparing' || !stage
          ? 'Checking the round'
          : 'Sending it, sealed';
    case 4:
      return 'You are in. Closing the round';
    case 5:
      return working === 'zama' || (working === 'checking' && isOver)
        ? 'Starting your protection. About 20 seconds'
        : 'Letting the price fall';
    case 6:
    case 7:
      return isOver || (number === 7 && isSending) ? 'Opening your payout' : 'Watching the price for you';
    default:
      return 'Moving it to your guest wallet';
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The result

interface ResultProps extends Guest {
  round: Round;
  position: Position;
  next: Round | undefined;
  now: number;
}

/** When a new run can start, if it cannot yet. The price may still be low from this one. */
function whenAgain(next: Round | undefined, now: number): ReactNode {
  if (!next) return 'You can do it again when the next demo round opens. New ones open a few times a day.';
  const pause = joinPause(next, now);
  if (!pause) return null;
  if (pause.until === null) return 'You can do it again once there is a fresh demo price.';
  return (
    <>
      You can do it again in <strong>{timeLeft(pause.until - now)}</strong>, when the price in an open round is back up.
    </>
  );
}

function Result({ round, position, next, now, ...guest }: ResultProps) {
  const { press, setPress, isFresh } = guest;
  const { opener, result, openAll } = useResult(position);
  const { opening, problem } = opener;
  const { status } = useConnection();
  const { startOver, problem: startProblem } = useStartOver(guest);
  const { limit } = useLimit();
  const later = limit ? <Limit why={limit} /> : whenAgain(next, now);
  const isTooLong = useTooLong('open', opening !== null);
  const isOn = goesOn(press, STEPS, round.id);
  const isDue = isOn && !result && opening === null && status === 'connected';
  const auto = useAuto('open', isDue, openAll);
  const heading = useHeading(isFresh, `${String(result !== undefined)} ${String(auto.isStuck)} ${String(isTooLong)}`);
  const where = { label: `Step ${String(PARTS)} of ${String(PARTS)}`, done: STEPS, of: STEPS };
  const record = `/public/${String(round.id)}`;

  if (!result) {
    if (isTooLong) return <TooLong {...{ heading, where }} story={BACK} />;
    if (auto.isStuck) {
      return (
        <Stopped
          {...{ heading, where }}
          title="It is still sealed"
          story={BACK}
          details={problem?.text}
          again={auto.again}
        >
          Your money has arrived. Only opening the amounts did not work, and you can try that again at any time.
        </Stopped>
      );
    }
    return (
      <Guide
        {...where}
        story={BACK}
        heading={heading}
        title={isOn ? 'Opening your result' : 'See what you received'}
        act={
          isOn ? undefined : (
            <Button
              onClick={() => {
                setPress({ part: 3, round: round.id, amount: press?.amount ?? null, at: Date.now() });
              }}
            >
              Show my result
            </Button>
          )
        }
        status={<Working line={isOn ? 'Opening it, for you alone. About 20 seconds' : null} />}
        more={<NotKept />}
      >
        <p className="guide__lead">Your money has arrived, sealed. Only your guest wallet can open the amounts.</p>
      </Guide>
    );
  }
  const { paid, cover, received } = result;
  const isCancelled = round.phase === Phase.Cancelled;
  return (
    <Guide
      {...where}
      label="Done"
      story={BACK}
      heading={heading}
      title={
        paid === 0n ? (
          'Nothing was charged, and you are not in this round.'
        ) : (
          <>
            You paid {formatAmount(paid)}.{' '}
            <span className="guide__received">You received {formatAmount(received)}.</span>
          </>
        )
      }
      act={
        <Acts>
          <Link className="button" to={record}>
            See what everyone else sees
          </Link>
          {later ? (
            <>
              <Tour quiet />
              {limit && <OwnWallet />}
            </>
          ) : (
            <Button quiet onClick={() => void startOver()}>
              Do it again
            </Button>
          )}
        </Acts>
      }
      status={startProblem || <p className="hidden">Your result is open.</p>}
      more={
        <Fold title="More about this result">
          <p>
            {isCancelled
              ? 'The round was cancelled, so you got back what you paid.'
              : round.triggered
                ? `The demo price stayed low for ${formatDuration(round.lowFor)}, so the round paid out. The money came from our other test wallets, which had put it up before your protection started.`
                : 'There was no payout in this round, so what you paid for the protection is spent.'}
          </p>
          <p>
            All amounts are test money, worth nothing. Everyone can see that we paid this wallet’s fees, so they can
            tell that it is a guest, and that it bought. How much stays sealed, though others may guess{' '}
            {formatAmount(1_000_000_000n)}. We can nearly work it out, as the six other wallets in this round are ours.
          </p>
          {!later && <p>Doing it again makes a new guest wallet, and this browser forgets this one.</p>}
        </Fold>
      }
    >
      <Compare
        caption={`Your record in round ${String(round.id)}`}
        rows={[
          { label: 'Protection', you: formatAmount(cover), everyone: <Sealed /> },
          { label: 'Price paid', you: formatAmount(paid), everyone: <Sealed /> },
          { label: 'Received', you: formatAmount(received), everyone: <Sealed /> },
        ]}
      />
      <p>
        Zama’s encryption sealed your amounts, and only you can open them. <Link to="/privacy">What is private</Link>
      </p>
      {later && <p>{later}</p>}
    </Guide>
  );
}
