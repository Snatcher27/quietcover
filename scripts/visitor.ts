// Demo rounds for a visitor who comes alone, at any hour: each has 7 places, 6 of them taken
// beforehand by 3 buyers and 3 investors from our test wallets, and may be closed as soon as the
// visitor takes the last one. The same six can join any other open round that fits them. Safe to run
// again after a failure.
// Their amounts are drawn from the signing key, so a second run finds the same ones, and are never
// written down here.
// Run: node scripts/visitor.ts visitor-round                 finish the unfinished round, or open one
//      node scripts/visitor.ts maintain [rounds to keep open, 1]   also serve every round
//      node scripts/visitor.ts join <round> [--investor-first]     join an open round with our six
// The first two take --join <minutes> (7200: 5 days), --term <minutes> (1440: a day) and
// --daily <rounds a day> (8).
// All need REHEARSAL_KEYS_FILE, outside the repository. The exit code is 1 if anything could not be
// done, and 75 if another run holds the account's lock.
import { createHmac } from 'node:crypto';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { formatEther, getAddress, type Address, type Hex } from 'viem';

import {
  chainNow,
  cli,
  derivedSecret,
  describe,
  liveContext,
  requireEnv,
  SpendCapError,
  type Context,
} from './chain.ts';
import {
  createRound,
  DEMO,
  demoFeeds,
  deploymentPath,
  JOIN_PRICE,
  RATE_BPS,
  requireDeployment,
  UNIT,
  type Deployment,
} from './deploy.ts';
import {
  checkJoinPrice,
  finishedRounds,
  JoinPriceError,
  keepOnce,
  NoPriceError,
  PHASE,
  readRound,
  roundCount,
  sleep,
} from './keeper.ts';
import { loadParticipants, testWallets, type Participant } from './rehearsal.ts';
import { bscTestnetZama, type Zama } from './zama.ts';

type Round = Awaited<ReturnType<typeof readRound>>;

const DAY = 24 * 60 * 60;
/** How long a visitor has for each step of their full round before maintain takes it, in seconds. */
const VISITORS_OWN = 10 * 60;
/**
 * How long a visitor round is open for joining, and how long after that its cover ends, in seconds.
 * A full one may be closed at once, so a visitor's cover runs from when they close it until a day
 * after the cutoff: at least a day to lower the price and check it. Longer would only keep our own
 * money, and an unvisited round, waiting.
 */
const JOIN = 5 * DAY;
const TERM = DAY;
/**
 * A visitor round with less than this left to join is replaced. Joining must last at least twice as
 * long, or every run would replace every round.
 */
const TIME_LEFT = DAY;
const SHORTEST_JOIN = 2 * TIME_LEFT;
/**
 * Filling a round takes a few minutes, and longer when an encryption or decryption has to be asked
 * again: with less time to join than this it could close first.
 */
const MIN_JOIN = 15 * 60;
/** QuietCover's CLOSING_TIME: a term must leave this on top of the time the price must stay low. */
const CLOSING_TIME = 300;
const PLACES = 7;
/**
 * The wallets that take part, the first 3 buyers and the next 3 investors, and the least and most
 * each may ask or give, in whole tokens. The investors' least, 24,000 together, covers the buyers'
 * most, 13,800, and a visitor asking the 10,000 that one entry may: so a lone visitor is covered in
 * full. The buyers' range is wide and the investors' narrow, so that what a visitor asks is harder to
 * tell from the share of cover to capital, which anyone who joins can read off their own return.
 */
const BUYER = { least: 100n, most: 4_600n };
const INVESTOR = { least: 8_000n, most: 10_000n };
const RANGES = [BUYER, BUYER, BUYER, INVESTOR, INVESTOR, INVESTOR];
const SEATS = RANGES.length;
/** A wallet short of private money is given enough for this many rounds, to send fewer transactions. */
const TOP_UP_ROUNDS = 10n;
/** How many visitor rounds may be opened in any 24 hours, unless told otherwise. */
const DAILY = 8;

/**
 * Gas to open and fill a round: creating it 0.4M, six joins and the fees they need 9M, and now and
 * then money and permission for the wallets 2.9M. Measured on BSC testnet, docs/measurements.md.
 */
const OPEN_GAS = 12_500_000n;
/** Gas to close, finish and settle a round, and for each reading of its price. */
const END_GAS = 5_000_000n;
const READING_GAS = 55_000n;

/** No more visitor rounds may be opened today. */
export class DailyLimitError extends Error {
  override name = 'DailyLimitError';
}

export interface VisitorOptions extends Context {
  zama: Zama;
  deployment: Deployment;
  keysFile: string;
  /** What the amounts are drawn from: `derivedSecret`. Never printed or written down. */
  secret: Hex;
  join?: number;
  term?: number;
  daily?: number;
  encryptSeconds?: number;
}

/**
 * What each seat asks or gives in one round, in the token's smallest units: drawn evenly from its
 * range by HMAC-SHA256, so that it takes the secret to know or to guess it.
 */
export function visitorAmounts(secret: Hex, chainId: number, cover: Address, id: bigint): bigint[] {
  return RANGES.map(({ least, most }, seat) => {
    const label = [chainId, getAddress(cover), id, seat].join(' ');
    const drawn = createHmac('sha256', Buffer.from(secret.slice(2), 'hex'))
      .update(label)
      .digest('hex');
    return least * UNIT + (BigInt(`0x${drawn}`) % ((most - least) * UNIT + 1n));
  });
}

function setUp(options: VisitorOptions) {
  const { sender, publicClient, account, deployment, log, keysFile, secret } = options;
  const { quietCover: cover, token, underlying } = deployment;
  /** The prices that visitor rounds are on. Joining any other round does without. */
  const prices = demoFeeds(deployment);
  /** Those found to be unreadable, each of which is told once. */
  const unread = new Set<Address>();
  const needPrice = () => {
    if (prices.length === 0) {
      throw new Error('The deployment has no public demo feed: run node scripts/deploy.ts first');
    }
  };
  const isVisitors = ({ sources: [price], closeWhenFull }: Round) => prices.includes(price) && closeWhenFull;
  const join = options.join ?? JOIN;
  const term = options.term ?? TERM;
  const daily = options.daily ?? DAILY;
  if (join < SHORTEST_JOIN) throw new Error(`joining must last at least ${String(SHORTEST_JOIN)} s`);
  const shortest = DEMO.lowFor + CLOSING_TIME;
  if (term < shortest) throw new Error(`the term must be at least ${String(shortest)} s`);
  const wallets = testWallets({ ...options, cover, token, underlying, sleep });
  // Nothing hangs on a reading while the price is up, and each one costs.
  const context = { ...options, cover, idleReadings: false };

  /** The number of the round being made, and under which its id is noted. */
  const nextKey = `next visitor round of ${cover}`;
  const current = () => Number(sender.note(nextKey) ?? 0);
  const idKey = (n: number) => `visitor round ${String(n)} of ${cover}`;

  const seats = () => loadParticipants(keysFile).slice(0, SEATS);
  /** The seats with the most each may take, which is what their money is seen to by. */
  const atMost = (who: readonly Participant[]) =>
    who.map((seat) => {
      const i = seats().findIndex(({ account }) => account.address === seat.account.address);
      return { ...seat, amount: RANGES[i].most * UNIT };
    });
  const fund = (who: readonly Participant[]) => wallets.prepare(atMost(who), TOP_UP_ROUNDS);

  /** Our six, each with what it asks or gives in this round. */
  async function seated(id: bigint): Promise<Participant[]> {
    const amounts = visitorAmounts(secret, await publicClient.getChainId(), cover, id);
    return seats().map((who, i) => ({ ...who, amount: amounts[i] }));
  }

  async function fill(n: number, id: bigint): Promise<number> {
    const participants = await seated(id);
    await wallets.joinRound(id, participants, { fund });
    if ((await wallets.missing(id, participants)).length > 0) {
      throw new Error(`visitor round ${String(id)} closed before it was filled`);
    }
    sender.note(nextKey, String(n + 1));
    log(`visitor round ${String(id)} is open with ${String(SEATS)} of ${String(PLACES)} places taken`);
    return Number(id);
  }

  /** Finishes the round an earlier run left unfinished, if there is one and it can still be. */
  async function finishPending(): Promise<number | undefined> {
    await sender.recover();
    const n = current();
    const noted = sender.note(idKey(n));
    if (noted === undefined) return undefined;
    const id = BigInt(noted);
    const round = await readRound(context, id);
    // A round that strangers have filled can take no more of ours.
    const open =
      round.phase === PHASE.joining &&
      (await chainNow(context)) < round.cutoff &&
      round.participants < round.maxParticipants;
    if (open || (await wallets.missing(id, seats())).length === 0) return fill(n, id);
    log(`visitor round ${noted} closed or filled up before ours had joined, so it is left as it is`);
    sender.note(nextKey, String(n + 1));
    return undefined;
  }

  /** Stops, saying `refusal`, unless the cap and the wallet both cover `gas` and a quarter more. */
  async function checkAfford(gas: bigint, what: string, refusal: string): Promise<void> {
    // A quarter more, as transactions are sent with.
    const needed = ((gas * 5n) / 4n) * (await publicClient.getGasPrice());
    const balance = await sender.read((at) => publicClient.getBalance({ address: account.address, ...at }));
    for (const [left, where] of [
      [sender.remaining(), 'MAX_SPEND_BNB leaves'],
      [balance, 'the wallet holds'],
    ] as const) {
      if (left < needed) {
        throw new Error(`${where} ${formatEther(left)} BNB, and ${what} may need ${formatEther(needed)}: ${refusal}`);
      }
    }
  }

  /**
   * How many visitor rounds were opened in the last 24 hours. The chain tells this whether or not
   * the journal is there: joining closes `join` after a round is opened. Newest first, so that only
   * the last day's rounds are read.
   */
  async function openedSince(now: number): Promise<number> {
    let opened = 0;
    for (let id = (await roundCount(context)) - 1n; id >= 0n; id--) {
      const round = await readRound(context, id);
      if (!isVisitors(round)) continue;
      if (round.cutoff - join <= now - DAY) break;
      opened++;
    }
    return opened;
  }

  /**
   * Stops unless one more round may be opened: within the day's limit, and with enough left, both
   * under the cap and in the wallet, to open it and to see it and every unfinished round through.
   */
  async function checkMayOpen(now: number): Promise<void> {
    const opened = await openedSince(now);
    if (opened >= daily) {
      throw new DailyLimitError(`${String(opened)} visitor rounds in the last 24 hours: no new visitor round`);
    }
    // Readings are taken only while the price is low: enough to trigger once, and two to spare.
    const readings = (lowFor: number, maxGap: number) =>
      BigInt(Math.ceil(lowFor / Math.floor(maxGap / 2 || 1)) + 2) * READING_GAS;
    let gas = OPEN_GAS + END_GAS + readings(DEMO.lowFor, DEMO.maxGap);
    for (const round of await unfinishedRounds()) {
      if (round.phase === PHASE.cancelled || round.phase === PHASE.settled) continue;
      gas += END_GAS + readings(round.lowFor, round.maxGap);
    }
    await checkAfford(gas, 'a new round with those unfinished', 'no new visitor round');
  }

  /**
   * The price for a new round: the one with the fewest rounds that can still be joined, so that a visitor who lowers
   * one leaves as many open rounds as possible alone. Of several, one that fewer running rounds are on, and that is up.
   * One that cannot be read is left out: it would never have an open round, and so be waited for for ever.
   */
  async function pickPrice(): Promise<Address> {
    const now = await chainNow(context);
    const rounds = await unfinishedRounds();
    /** Why nobody could join on a price now: filling a round on it would have to wait. */
    const problems = new Map<Address, JoinPriceError>();
    for (const price of prices) {
      const priced = { sources: [price], maxAges: [DEMO.maxAge], joinPrice8: JOIN_PRICE };
      await checkJoinPrice(context, priced, 'a new visitor round').catch((error: unknown) => {
        if (!(error instanceof JoinPriceError)) throw error;
        problems.set(price, error);
        if (!(error instanceof NoPriceError) || unread.has(price)) return;
        unread.add(price);
        log(`${error.message}: left out`);
      });
    }
    const usable = prices.filter((price) => !(problems.get(price) instanceof NoPriceError));
    if (usable.length === 0) throw new Error('no demo price can be read: no new visitor round');
    const counted = usable.map((price) => {
      const on = rounds.filter(({ sources }) => sources[0] === price);
      const open = on.filter(
        (round) => round.phase === PHASE.joining && now < round.cutoff && round.participants < round.maxParticipants,
      );
      return { price, open: open.length, running: on.length, problem: problems.get(price) };
    });
    const fewest = Math.min(...counted.map(({ open }) => open));
    const best = counted.filter(({ open }) => open === fewest).sort((a, b) => a.running - b.running);
    const { price, problem } = best.find((one) => !one.problem) ?? best[0];
    if (problem) throw problem;
    return price;
  }

  async function createAndFill(): Promise<number> {
    const n = current();
    const price = await pickPrice();
    await checkMayOpen(await chainNow(context));
    // Money and approvals first: joining has a deadline once the round exists.
    await fund(seats());
    const plan = { ...DEMO, join, term, maxParticipants: PLACES };
    const id = await createRound(context, cover, price, plan, `create ${idKey(n)}`);
    sender.note(idKey(n), String(id));
    // An earlier run may have created it and stopped, long enough ago that joining has closed.
    return (await finishPending()) ?? createAndFill();
  }

  /** Every round that may still change. */
  async function unfinishedRounds() {
    const finished = finishedRounds(context);
    const count = await roundCount(context);
    const rounds = [];
    for (let id = 0n; id < count; id++) {
      if (!finished.has(id)) rounds.push(await readRound(context, id));
    }
    return rounds;
  }

  /**
   * The rounds maintain leaves alone for now. A visitor round that a stranger has filled is theirs
   * to close, finish, check and settle, so each step waits until it has been due for VISITORS_OWN,
   * counted from when a run first saw the round in that phase. One still waiting for its visitor has
   * nothing due, and is left alone too, so that filling it during this run changes nothing.
   */
  async function leftToVisitors(): Promise<Set<string>> {
    const finished = finishedRounds(context);
    const count = await roundCount(context);
    const now = await chainNow(context);
    const left = new Set<string>();
    for (let id = 0n; id < count; id++) {
      if (finished.has(id)) continue;
      const round = await readRound(context, id);
      if (!isVisitors(round)) continue;
      if (round.participants < round.maxParticipants) {
        if (round.phase === PHASE.joining && now < round.cutoff) left.add(String(id));
      } else if (round.participants > SEATS) {
        // More than our six, so somebody else is in it.
        const key = `round ${String(id)} of ${cover} seen in phase ${String(round.phase)}`;
        const since = Number(sender.note(key) ?? now);
        sender.note(key, String(since));
        if (now - since < VISITORS_OWN) left.add(String(id));
      }
    }
    return left;
  }

  /**
   * The keeper's pass over every round but those in `left`, which it is told are finished. They are
   * never recorded as finished, so a run that stops leaves nothing behind.
   */
  async function serveAllBut(left: ReadonlySet<string>): Promise<void> {
    const note = (key: string, value?: string) => {
      if (key !== `finished rounds of ${cover}`) return sender.note(key, value);
      const list = (text = '[]') => JSON.parse(text) as string[];
      if (value === undefined) return JSON.stringify([...list(sender.note(key)), ...left]);
      return sender.note(key, JSON.stringify(list(value).filter((id) => !left.has(id))));
    };
    await keepOnce({ ...context, sender: { ...sender, note } });
  }

  /** How many filled rounds a visitor can still join. */
  async function openRounds(): Promise<number> {
    const now = await chainNow(context);
    return (await unfinishedRounds()).filter(
      (round) =>
        round.phase === PHASE.joining &&
        isVisitors(round) &&
        round.cutoff - now >= TIME_LEFT &&
        round.participants >= SEATS &&
        round.participants < round.maxParticipants,
    ).length;
  }

  /** Joins an open round that was made for others, or finishes doing so. */
  async function joinExisting(id: bigint, investorFirst: boolean): Promise<void> {
    await sender.recover();
    const name = `round ${String(id)}`;
    if (id >= (await roundCount(context))) throw new Error(`there is no ${name}`);
    let participants = await seated(id);
    const waiting = (await wallets.missing(id, participants)).length;
    if (waiting === 0) {
      log(`our wallets are all in ${name} already`);
      return;
    }

    const round = await readRound(context, id);
    const now = await chainNow(context);
    if (round.phase !== PHASE.joining || now >= round.cutoff) throw new Error(`${name} is not open to join`);
    const tokens = (value: bigint) => String(value / UNIT);
    // Each wallet is given money for the premium at this rate, and a join that lacks it counts for nothing.
    if (round.rateBps > RATE_BPS) {
      throw new Error(`${name} has a rate of ${String(round.rateBps)} bps, above the ${String(RATE_BPS)} paid for`);
    }
    // Judged by the ranges, so that a refusal says nothing about what was drawn.
    if (round.minAmount > BUYER.least * UNIT) {
      const least = `takes at least ${tokens(round.minAmount)} tokens`;
      throw new Error(`${name} ${least}, and our buyers ask as little as ${tokens(BUYER.least * UNIT)}`);
    }
    if (round.maxAmount < INVESTOR.most * UNIT) {
      const most = `takes at most ${tokens(round.maxAmount)} tokens`;
      throw new Error(`${name} ${most}, and our investors give up to ${tokens(INVESTOR.most * UNIT)}`);
    }
    const free = round.maxParticipants - round.participants;
    if (free < waiting) {
      throw new Error(`${name} has ${String(free)} places left and ${String(waiting)} of our wallets need one`);
    }
    // Once some of ours are in, the rest join for as long as they can.
    if (waiting === SEATS) {
      if (round.cutoff - now < MIN_JOIN) {
        throw new Error(`${name} has less than ${String(MIN_JOIN)} s left to join`);
      }
      if (investorFirst && round.participants > 0) {
        const others = `${String(round.participants)} participant${round.participants > 1 ? 's' : ''}`;
        throw new Error(`${name} already has ${others}, so an investor cannot join first`);
      }
      await checkAfford(OPEN_GAS + END_GAS, `joining ${name} and seeing it through`, 'not joining');
    }

    if (investorFirst) {
      const first = participants.findIndex(({ role }) => role === 'investor');
      participants = [participants[first], ...participants.filter((_, i) => i !== first)];
    }
    // Money and encryption take a while, so whether our investor is first is looked at again after them.
    const [investor] = participants;
    const beforeSend =
      investorFirst && waiting === SEATS
        ? async (who: Participant) => {
            if (who === investor && (await readRound(context, id)).participants > 0) {
              log(`somebody joined ${name} first, so our investor's is not its first join; going on`);
            }
          }
        : undefined;
    await wallets.joinRound(id, participants, { fund, beforeSend });
    if ((await wallets.missing(id, participants)).length > 0) {
      throw new Error(`${name} closed before all of our wallets had joined`);
    }
    const after = await readRound(context, id);
    log(`${name} now has ${String(after.participants)} of ${String(after.maxParticipants)} places taken`);
  }

  return { context, needPrice, finishPending, createAndFill, leftToVisitors, serveAllBut, openRounds, joinExisting };
}

/** Finishes the visitor round left unfinished, or else opens a new one. Returns its id. */
export async function visitorRound(options: VisitorOptions): Promise<number> {
  const { needPrice, finishPending, createAndFill } = setUp(options);
  needPrice();
  return (await finishPending()) ?? createAndFill();
}

/** Joins an open round with our six wallets, an investor first if asked. */
export async function joinOpenRound(options: VisitorOptions & { id: bigint; investorFirst?: boolean }): Promise<void> {
  await setUp(options).joinExisting(options.id, options.investorFirst ?? false);
}

/**
 * Does what is due in every round, once a visitor has had their time for it, and opens visitor rounds until `wanted` have a free place and at
 * least a day left to join. A round that cannot be served does not stop the new ones, but is reported
 * at the end. A new one is put on a demo price of its own as far as there are enough, and waits for a later run while the
 * price it would get is dropped.
 */
export async function maintain(options: VisitorOptions & { wanted: number }): Promise<void> {
  const { needPrice, finishPending, createAndFill, leftToVisitors, serveAllBut, openRounds } = setUp(options);
  needPrice();
  let failure: unknown;
  await serveAllBut(await leftToVisitors()).catch((error: unknown) => {
    if (error instanceof SpendCapError) throw error;
    failure = error;
  });
  try {
    await finishPending();
    for (let open = await openRounds(); open < options.wanted; open++) await createAndFill();
  } catch (error) {
    if (error instanceof JoinPriceError) options.log(`${error.message}: no new visitor round for now`);
    // A round that could not be served is what must be reported, if there is one.
    else if (failure === undefined) throw error;
    else options.log(describe(error));
  }
  if (failure !== undefined) throw new Error(describe(failure));
}

if (import.meta.main) {
  cli(async () => {
    const usage =
      'usage: node scripts/visitor.ts visitor-round | maintain [rounds] ' +
      '[--join <min>] [--term <min>] [--daily <rounds>], or join <round> [--investor-first]';
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: {
        join: { type: 'string' },
        term: { type: 'string' },
        daily: { type: 'string' },
        'investor-first': { type: 'boolean' },
      },
    });
    const [command, wanted = '1', ...rest] = positionals;
    /** Whether the command was given its number: rounds to keep open, or the round to join. */
    const numbered = positionals.length > 1;
    const whole = (value: string | undefined, unit = 1) => {
      if (value === undefined) return undefined;
      if (!/^\d+$/.test(value)) throw new Error(usage);
      return Number(value) * unit;
    };
    const limits = { join: whole(values.join, 60), term: whole(values.term, 60), daily: whole(values.daily) };
    const investorFirst = values['investor-first'];
    const known =
      command === 'join'
        ? numbered && Object.values(limits).every((limit) => limit === undefined)
        : investorFirst === undefined && (command === 'maintain' || (command === 'visitor-round' && !numbered));
    if (!known || !/^\d+$/.test(wanted) || rest.length > 0) throw new Error(usage);

    const keysFile = requireEnv('REHEARSAL_KEYS_FILE');
    // Beside the keys, outside the repository, and apart from the rehearsal's.
    const context = liveContext(`${resolve(keysFile)}.visitor-journal.json`);
    const deployment = requireDeployment(deploymentPath());
    const zama = bscTestnetZama(context.publicClient);
    const secret = derivedSecret('quietcover visitor amounts v1');
    const options = { ...context, ...limits, secret, zama, deployment, keysFile };
    if (command === 'join') await joinOpenRound({ ...options, id: BigInt(wanted), investorFirst });
    else if (command === 'maintain') await maintain({ ...options, wanted: Number(wanted) });
    else await visitorRound(options);
    context.log(`spent so far: ${String(context.sender.spent())} wei`);
  });
}
