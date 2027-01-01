import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
  type ReactNode,
} from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { Address, Hex } from 'viem';

import { GetAccount, useAccount } from '../components/NetworkNotice';
import { NotAnswering } from '../components/NotAnswering';
import { OpeningStatus } from '../components/OpeningStatus';
import { Drawing } from '../components/Scene';
import { Button, DemoBadge, Loading, Notice, Sealed } from '../components/ui';
import { ZamaRoot } from '../components/ZamaRoot';
import { ADDRESSES, explorerUrl, OWN_EXAMPLE, OWN_WALLETS, transactionUrl } from '../lib/config';
import { useChainNow, useRounds, type Snapshot } from '../lib/contract';
import { finishedRound, ownExample } from '../lib/example';
import type { Join } from '../lib/findJoins';
import { formatAmount, formatTime } from '../lib/format';
import { isFailing } from '../lib/isFailing';
import { useRoundPositions, type Position } from '../lib/positions';
import { NOT_CHARGED } from '../lib/result';
import { isDemo, MIN_PER_SIDE, statusOf, type Round } from '../lib/roundStatus';
import { useFocusWhen } from '../lib/useFocusWhen';
import { recordedJoins } from '../lib/recordedJoins';
import { useJoins } from '../lib/useJoins';
import { useOpen } from '../lib/useOpen';
import { shortAddress } from '../lib/wallet';

export default function PublicView() {
  return (
    <ZamaRoot>
      <PublicViewPage />
    </ZamaRoot>
  );
}

/** A finished round that people joined tells the most. */
function example(rounds: readonly Round[], now: number): Round | undefined {
  const newest = [...rounds].sort((a, b) => b.id - a.id);
  return finishedRound(rounds, now) ?? newest.find(({ participants }) => participants > 0) ?? newest[0];
}

function PublicViewPage() {
  const query = useRounds();
  return (
    <div className="page join public">
      <header className="head">
        <div>
          <h1>What the world sees, and what you see</h1>
          <p>One round, one wallet, one record. Everyone can read one side of it. Only its owner can open the other.</p>
        </div>
        <Drawing />
      </header>
      <NotAnswering query={query} />
      {query.data ? <Rounds snapshot={query.data} /> : isFailing(query) ? <OurCopy /> : <Loading what="the round" />}
      <Limits />
    </div>
  );
}

function Rounds({ snapshot }: { snapshot: Snapshot }) {
  const { id } = useParams();
  const now = useChainNow(snapshot.offset);
  // Chosen once, so that the page does not change by itself when another round finishes.
  const [first] = useState(() => example(snapshot.rounds, now)?.id);
  const wanted = id === undefined ? first : /^\d{1,9}$/.test(id) ? Number(id) : -1;
  const round = snapshot.rounds.find((one) => one.id === wanted);
  const better = example(snapshot.rounds, now);
  if (!round) {
    return (
      <div className="empty panel">
        <h2>{snapshot.rounds.length === 0 ? 'There are no rounds yet' : `Round ${id ?? ''} could not be found`}</h2>
        {better && <Link to={`/public/${String(better.id)}`}>See round {better.id} instead</Link>}
      </div>
    );
  }
  return (
    <OneRound
      {...{ round, now }}
      rounds={snapshot.rounds}
      better={better && better.id !== round.id && better.participants > 0 ? better : undefined}
    />
  );
}

/** What we have written down about one of our own wallets, for when the chain cannot be read. */
function OurCopy() {
  const account = useAccount();
  if (!OWN_EXAMPLE || !ownExample(OWN_EXAMPLE.round)) return null;
  const { round, who, sealed } = OWN_EXAMPLE;
  return (
    <section className="copy" aria-labelledby="copy">
      <h2 id="copy">Until then, a record of our own</h2>
      <p>This is round {round} as one of our test wallets left it. We wrote it down, so it needs no network.</p>
      <Letter
        id={round}
        position={{ round, who, ...sealed, filled: null, collected: true }}
        join={recordedJoins(round).find((join) => join.who === who)}
        source="copy"
        isSearching={false}
        account={account === who ? undefined : account}
        hasMine={false}
      />
    </section>
  );
}

const wallets = (count: number) => `${String(count)} ${count === 1 ? 'wallet' : 'wallets'}`;

function OneRound({
  round,
  rounds,
  now,
  better,
}: {
  round: Round;
  rounds: readonly Round[];
  now: number;
  better: Round | undefined;
}) {
  const account = useAccount();
  const joins = useJoins(round);
  const found = joins.data?.joins ?? [];
  // The connected wallet is asked about too, so that it is found even if the node has no history.
  // Our own test wallets are asked about until the log has told of everyone, as that may take long or fail.
  const candidates = new Set([...found.map(({ who }) => who), ...(joins.data?.complete ? [] : OWN_WALLETS)]);
  const others = [...candidates].filter((who) => who !== account);
  const positions = useRoundPositions(round.id, account ? [account, ...others] : others);
  const all = positions.data?.positions ?? [];
  const mine = all.find(({ who }) => who === account);

  const [picked, setPicked] = useState<{ round: number; who: Address; below: boolean } | null>(null);
  const record = useRef<HTMLElement>(null);
  // A pick from the table below the record moves up to it, once it shows the wallet picked.
  useEffect(() => {
    if (!picked?.below) return;
    window.scrollTo({ top: 0 });
    record.current?.focus({ preventScroll: true });
  }, [picked]);
  const shown =
    all.find(({ who }) => picked?.round === round.id && who === picked.who) ??
    mine ??
    all.find(({ who }) => who === ownExample(round.id)?.who) ??
    all[0];
  const join = found.find(({ who }) => who === shown?.who);
  const isLoading = joins.isPending || (positions.isPending && positions.fetchStatus !== 'idle');
  const [noJoins, noPositions] = [isFailing(joins), isFailing(positions)];
  const failed = noJoins || noPositions;

  return (
    <>
      <Picker
        {...{ round, rounds, now, shown, account }}
        joined={all}
        pick={(who) => {
          setPicked({ round: round.id, who, below: false });
        }}
      />
      {round.participants === 0 ? (
        <Nobody round={round} better={better} />
      ) : shown ? (
        <Letter
          key={`${String(round.id)} ${account ?? ''}`}
          ref={record}
          position={shown}
          join={join}
          source={recordedJoins(round.id).some(({ who }) => who === shown.who) ? 'chain and copy' : 'chain'}
          isSearching={joins.isFetching}
          account={account}
          hasMine={mine !== undefined}
          id={round.id}
          pickMine={() => {
            setPicked(null);
          }}
        />
      ) : failed ? null : isLoading ? (
        <Loading what="who joined" />
      ) : null}
      {failed && (
        <Notice
          title={noJoins ? 'The list of wallets could not be loaded' : 'The sealed values could not be loaded'}
          action={
            <Button
              busy={joins.isFetching || positions.isFetching}
              onClick={() => {
                if (noJoins) void joins.refetch();
                if (noPositions) void positions.refetch();
              }}
            >
              {joins.isFetching || positions.isFetching ? 'Trying again' : 'Try again'}
            </Button>
          }
        >
          The public node did not answer. {noJoins && all.length > 0 && 'Some wallets and all times are missing here. '}
          The same list is on <a href={`${explorerUrl(ADDRESSES.quietCover)}#events`}>BscScan</a>.
        </Notice>
      )}
      {failed && !shown && round.participants > 0 && <OurCopy />}
      {joins.data?.complete === false && !noJoins && (
        <Notice
          title="Not everyone who joined was found"
          action={
            <Button busy={joins.isFetching} onClick={() => void joins.refetch()}>
              {joins.isFetching ? 'Searching' : 'Search further'}
            </Button>
          }
        >
          The contract counts {wallets(round.participants)}. The public log had {found.length} of them in the part
          searched so far. It is long, so the search stops after a while. The whole log is on{' '}
          <a href={`${explorerUrl(ADDRESSES.quietCover)}#events`}>BscScan</a>.
        </Notice>
      )}
      {all.length > 0 && (
        <Everyone
          isSearching={joins.isFetching}
          round={round}
          joins={found}
          positions={all}
          shown={shown}
          pick={(who) => {
            setPicked({ round: round.id, who, below: true });
          }}
        />
      )}
    </>
  );
}

function Picker({
  round,
  rounds,
  now,
  joined,
  shown,
  account,
  pick,
}: {
  round: Round;
  rounds: readonly Round[];
  now: number;
  joined: readonly Position[];
  shown: Position | undefined;
  account: Address | undefined;
  pick: (who: Address) => void;
}) {
  const navigate = useNavigate();
  const [roundField, walletField] = [useId(), useId()];
  const sorted = [...rounds].sort((a, b) => b.id - a.id);
  return (
    <div className="picker">
      <div>
        <label htmlFor={roundField}>Round</label>
        <select
          id={roundField}
          value={round.id}
          onChange={(event) => void navigate(`/public/${event.target.value}`, { replace: true })}
        >
          {sorted.map((one) => (
            <option key={one.id} value={one.id}>
              {`${String(one.id)}: ${wallets(one.participants)}, ${statusOf(one, now).label.toLowerCase()}`}
            </option>
          ))}
        </select>
      </div>
      {shown && (
        <div>
          <label htmlFor={walletField}>Wallet</label>
          <select
            id={walletField}
            value={shown.who}
            onChange={(event) => {
              pick(event.target.value as Address);
            }}
          >
            {joined.map(({ who }) => (
              <option key={who} value={who}>
                {shortAddress(who)}
                {who === account && ' (yours)'}
              </option>
            ))}
          </select>
        </div>
      )}
      {isDemo(round) && <DemoBadge />}
    </div>
  );
}

/** A reference as the contract stores it: all 32 bytes. Read aloud, only its ends. */
function Reference({ handle }: { handle: Hex }) {
  return (
    <span className="reference">
      <span className="hidden">{`A reference, ${handle.slice(0, 6)} to ${handle.slice(-4)}`}</span>
      <code aria-hidden="true">
        {handle
          .slice(2)
          .match(/.{8}/g)
          ?.map((part, i) => (
            <span key={i}>{part}</span>
          ))}
      </code>
    </span>
  );
}

interface Line {
  label: string;
  /** What the chain holds. A string is a reference to a sealed number, anything else is public. */
  world: Hex | { text: ReactNode };
  you: ReactNode;
}

interface LetterProps {
  ref?: RefObject<HTMLElement | null>;
  /** Of the round. */
  id: number;
  position: Position;
  join: Join | undefined;
  /** Where the public side is from: the chain, the chain with the time from the site's own copy, or only that copy. */
  source: 'chain' | 'chain and copy' | 'copy';
  isSearching: boolean;
  account: Address | undefined;
  hasMine: boolean;
  pickMine?: () => void;
}

const SOURCES = {
  chain: 'Read from BNB testnet just now',
  'chain and copy': 'Read from BNB testnet just now; join time from the site’s copy',
  copy: 'Our copy: BNB testnet has not answered',
};

/** The heart of this page: two cards, one with what is on the chain for all to read, one with what only its owner can open. */
function Letter({ ref, id, position, join, source, isSearching, account, hasMine, pickMine }: LetterProps) {
  const { who, paid, cover, deposit, filled, payout, collected } = position;
  const opener = useOpen();
  const { opened, opening, open } = opener;
  const isMine = who === account;
  const handles = [paid, cover, deposit, filled, payout].filter((handle) => handle !== null);
  const isOpen = isMine && handles.every((handle) => opened[handle] !== undefined);
  const heading = useFocusWhen<HTMLSpanElement>(isOpen);
  // Read from what we recorded, as only our own wallet could open it here.
  const example = isMine ? null : ownExample(id);
  const ours = example?.who === who ? example : null;
  const [paidValue, coverValue, depositValue] = isMine
    ? [opened[paid], opened[cover], opened[deposit]]
    : [ours?.paid, ours?.cover, ours?.deposit];

  const inside = (value: ReactNode) => (value === undefined ? <Sealed /> : <span className="unsealed">{value}</span>);
  const amount = (handle: Hex, recorded?: bigint, isPayout = false) => {
    const value = isMine ? opened[handle] : recorded;
    return inside(
      value === undefined ? undefined : (
        <>
          <span className={isPayout ? 'is-paid' : undefined}>{formatAmount(value)}</span> <small>test USDC</small>
        </>
      ),
    );
  };
  const side =
    paidValue === undefined || coverValue === undefined || depositValue === undefined
      ? undefined
      : coverValue > 0n
        ? 'Buyer'
        : depositValue > 0n
          ? 'Investor'
          : 'Neither';

  const lines: Line[] = [
    {
      label: 'Wallet',
      world: { text: <a href={explorerUrl(who)}>{who}</a> },
      you: isMine ? 'You' : shortAddress(who),
    },
    {
      label: 'Joined',
      world: {
        text: join ? (
          <>
            {formatTime(join.time)}, in <a href={transactionUrl(join.hash)}>this transaction</a>
          </>
        ) : (
          `Yes. ${isSearching ? 'Looking up when.' : 'The time was not found.'}`
        ),
      },
      you: join ? formatTime(join.time) : 'Yes',
    },
    {
      label: 'Side',
      world: {
        text: 'Cannot be told from the next two values',
      },
      you: inside(side),
    },
    { label: 'Protection asked for', world: cover, you: amount(cover, ours?.cover) },
    { label: 'Money invested', world: deposit, you: amount(deposit, ours?.deposit) },
    { label: 'Paid', world: paid, you: amount(paid, ours?.paid) },
    ...(filled ? [{ label: 'Protection they got', world: filled, you: amount(filled) }] : []),
    payout
      ? { label: 'Received', world: payout, you: amount(payout, ours?.received, true) }
      : { label: 'Received', world: { text: collected ? 'Collected' : 'Not collected yet' }, you: 'Not collected yet' },
  ];

  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-label={`Both sides of the record of ${shortAddress(who)}`}
      className={`letter${isMine || ours ? ' letter--mine' : ''}${ours ? ' letter--ours' : ''}`}
    >
      {/* The roles are written out because a grid takes them away from a table. */}
      <table role="table" className="letter__table" style={{ '--rows': lines.length } as CSSProperties}>
        <thead role="rowgroup">
          <tr role="row">
            <td role="cell" />
            <th role="columnheader" scope="col">
              <span className="letter__head">Everyone sees</span>
              <span className="fine">{SOURCES[source]}</span>
            </th>
            <th role="columnheader" scope="col" aria-label={isMine ? 'You see' : undefined}>
              <span className="letter__head" ref={heading} tabIndex={-1}>
                {isMine ? 'You see' : 'Its owner sees'}
              </span>
              <span className="fine">
                {isMine
                  ? isOpen
                    ? 'Opened for you alone, on this page'
                    : 'Sealed until you open it'
                  : ours
                    ? 'We own this wallet: here is what its owner sees. We opened these for you and wrote them down. For everyone else they are sealed.'
                    : `Only ${shortAddress(who)} can open it. For everyone else it is sealed.`}
              </span>
              {isMine && !isOpen && (
                <Button
                  busy={opening !== null}
                  onClick={() => void open(handles.map((handle) => ({ handle, contract: ADDRESSES.quietCover })))}
                >
                  {opening ? 'Opening' : 'Open my side'}
                </Button>
              )}
              {isMine && <OpeningStatus opener={opener} />}
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {lines.map(({ label, world, you }, i) => (
            <tr role="row" key={label} style={{ '--row': i + 1 } as CSSProperties}>
              <th role="rowheader" scope="row">
                {label}
              </th>
              <td role="cell" data-label={label}>
                {typeof world === 'string' ? (
                  <Reference handle={world} />
                ) : (
                  <span className="letter__window">{world.text}</span>
                )}
              </td>
              <td role="cell" data-label={label}>
                {you}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="letter__foot">
        <div className="letter__notes">
          <p className="fine">
            <strong>Why the side stays hidden.</strong> Every record has a place for protection and one for an
            investment. At least one of them holds zero, and it does not show which.
          </p>
          <p className="fine">
            <strong>What the letters and numbers are.</strong> For each amount, the contract stores only this reference
            to an encrypted number. The encrypted number itself is kept by Zama’s network. The reference says nothing
            about the amount, not even whether it is zero. The ending is the same everywhere: it only names the network
            and the kind of number.
          </p>
        </div>
        <div className="letter__action">
          {isMine ? (
            isOpen ? (
              <p>
                {paidValue === 0n
                  ? NOT_CHARGED
                  : `You opened ${String(handles.length)} values. The contract allows nobody else to.`}
              </p>
            ) : (
              <p>
                Sign once in your wallet to open your side, on this page only. It is not a transaction and costs
                nothing.
              </p>
            )
          ) : hasMine ? (
            <>
              <p>This is someone else’s record, so it stays sealed for you.</p>
              <Button quiet onClick={pickMine}>
                Show mine
              </Button>
            </>
          ) : ours ? (
            <p>
              This page did not open these figures: they are our own record of what this wallet asked for, paid and
              received. Your side of a round is never shown like this.
            </p>
          ) : account ? (
            <p>Your wallet is not in round {id}, so everything here stays sealed for you, as for everyone else.</p>
          ) : (
            <>
              <p>In this round yourself? Connect your wallet to open your own side.</p>
              <GetAccount />
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function Nobody({ round, better }: { round: Round; better: Round | undefined }) {
  return (
    <div className="empty panel">
      <h2>Nobody has joined round {round.id}</h2>
      <p>
        So there is nothing to see yet but its public terms. When a wallet joins, its address and the time appear here
        for everyone. Its side and its amounts appear only as references that nobody else can open.
      </p>
      {better && (
        <Link className="button" to={`/public/${String(better.id)}`}>
          See round {better.id}, with {wallets(better.participants)}
        </Link>
      )}
    </div>
  );
}

function Everyone({
  isSearching,
  round,
  joins,
  positions,
  shown,
  pick,
}: {
  isSearching: boolean;
  round: Round;
  joins: readonly Join[];
  positions: readonly Position[];
  shown: Position | undefined;
  pick: (who: Address) => void;
}) {
  const joinOf = (who: Address) => joins.find((join) => join.who === who);
  // In the order of joining, and never with one wallet singled out by its place.
  const sorted = [...positions].sort(
    (a, b) => (joinOf(a.who)?.block ?? Infinity) - (joinOf(b.who)?.block ?? Infinity) || 0,
  );
  return (
    <section className="everyone" aria-labelledby="everyone">
      <h2 id="everyone">
        {round.participants === 1 ? 'The only wallet in the round' : 'From outside, every wallet looks the same'}
      </h2>
      <p>
        Buyers, investors, and any wallet whose payment did not go through: they send the same transaction and leave the
        same kind of record.
      </p>
      <div role="status" className="progress-note">
        {isSearching && <p>Looking through the public log for who else joined, and when.</p>}
      </div>
      <table className="everyone__table">
        <thead>
          <tr>
            <th scope="col">Wallet</th>
            <th scope="col">Joined</th>
            <th scope="col">Side and amounts</th>
            <th scope="col">Collected</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map(({ who, collected }) => {
            const join = joinOf(who);
            return (
              <tr key={who}>
                <td>
                  <button
                    type="button"
                    className="link"
                    aria-pressed={who === shown?.who}
                    aria-label={`Show the record of ${shortAddress(who)}`}
                    onClick={() => {
                      pick(who);
                    }}
                  >
                    {shortAddress(who)}
                  </button>
                </td>
                <td>
                  {/* In two lines where the column is narrow: the day, and the time. */}
                  {join ? (
                    <a href={transactionUrl(join.hash)}>
                      {formatTime(join.time)
                        .split(/(?<=,) /)
                        .map((part, i) => (
                          <Fragment key={part}>
                            {i > 0 && ' '}
                            <span>{part}</span>
                          </Fragment>
                        ))}
                    </a>
                  ) : (
                    'Not known'
                  )}
                </td>
                <td>
                  <Sealed />
                </td>
                <td>{collected ? 'Yes' : 'No'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function Limits() {
  return (
    <section className="section" aria-labelledby="limits">
      <h2 id="limits">What the outside can still learn</h2>
      <div className="limits">
        <div>
          <h3>From the yes or no</h3>
          <p>
            Once joining closes, the contract makes one thing about the two sides public: whether at least{' '}
            {MIN_PER_SIDE} buyers and {MIN_PER_SIDE} investors paid. In a small round that says a lot. If six wallets
            joined, a yes means exactly three of each, and that everyone paid. If seven joined, only a few splits are
            left.
          </p>
        </div>
        <div>
          <h3>From the outcome</h3>
          <p>
            Whether a round paid out, did not, or was cancelled is public, and so are its price checks. When a round
            finishes, that tells which side did well, but not who was on it. A cancelled round gives everyone back
            exactly what they paid.
          </p>
        </div>
        <div>
          <h3>From the transactions</h3>
          <p>
            Which wallets joined and collected, and when. If a wallet makes money private just before it joins, that
            amount is public and may be a hint. So is asking for how much protection one got, which buyers have more
            reason to do.
          </p>
        </div>
        <div>
          <h3>From the network fee</h3>
          <p>
            Very little. In our test rounds, joining as a buyer or an investor differed by at most 60 units of gas out
            of 1.4 million. The first wallet to join pays a little more, whichever side it takes.
          </p>
        </div>
        <div>
          <h3>From being few</h3>
          <p>
            In a small round, a stranger who also joins and reads their own return can often tell that someone who came
            alone bought protection, and roughly how much. The larger the amount, the surer they can be. The encryption
            is not broken: with few people in a round, there is little to hide among. The more people join, the harder
            it gets.
          </p>
        </div>
        <div>
          <h3>From your own result</h3>
          <p>
            An investor’s own return shows quite exactly how the buyers’ payments, or the payouts, compare with all the
            money invested. With round amounts, that alone can be enough to estimate the totals. Someone who controlled
            every other wallet in a round could estimate yours.
          </p>
        </div>
      </div>
    </section>
  );
}
