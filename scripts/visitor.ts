// Demo rounds for a visitor who comes alone: each is joined beforehand by 3 buyers and 3 investors
// from our test wallets, so that the visitor is the seventh. Safe to run again after a failure.
// Their amounts are drawn from the signing key, so a second run finds the same ones, and are never
// written down here.
// Run: node scripts/visitor.ts visitor-round                 finish the unfinished round, or open one
//      node scripts/visitor.ts maintain [rounds to keep open, 1]   also do what the keeper would
// Both take --join <minutes> (60), --term <minutes> (120) and --daily <rounds a day> (8), and need
// REHEARSAL_KEYS_FILE, outside the repository. The exit code is 1 if anything could not be done, and
// 75 if another run holds the account's lock.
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
import { createRound, DEMO, deploymentPath, requireDeployment, UNIT, type Deployment } from './deploy.ts';
import { finishedRounds, keepOnce, PHASE, readRound, roundCount, sleep } from './keeper.ts';
import { loadParticipants, testWallets, type Participant } from './rehearsal.ts';
import { bscTestnetZama, type Zama } from './zama.ts';

/** How long a visitor round is open for joining, and then runs, in seconds. */
const JOIN = 60 * 60;
const TERM = 2 * 60 * 60;
/**
 * Filling a round takes a few minutes, and longer when an encryption or decryption has to be asked
 * again: with less time to join than this it could close first.
 */
const MIN_JOIN = 15 * 60;
/** A round with less time than this left to join is no longer one a visitor can count on. */
const TIME_TO_VISIT = 300;
/** QuietCover's CLOSING_TIME: a term must leave this on top of the time the price must stay low. */
const CLOSING_TIME = 300;
const PLACES = 12;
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
const DAY = 24 * 60 * 60;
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
  const { quietCover: cover, token, underlying, publicDemoFeed } = deployment;
  if (!publicDemoFeed) throw new Error('The deployment has no public demo feed: run node scripts/deploy.ts first');
  /** As the contract returns addresses, however the file writes it. */
  const source = getAddress(publicDemoFeed);
  const join = options.join ?? JOIN;
  const term = options.term ?? TERM;
  const daily = options.daily ?? DAILY;
  if (join < MIN_JOIN) throw new Error(`joining must last at least ${String(MIN_JOIN)} s`);
  const shortest = DEMO.lowFor + CLOSING_TIME;
  if (term < shortest) throw new Error(`the term must be at least ${String(shortest)} s`);
  const wallets = testWallets({ ...options, cover, token, underlying, sleep });
  const context = { ...options, cover };

  /** The number of the round being made, and under which its id is noted. */
  const nextKey = `next visitor round of ${cover}`;
  const current = () => Number(sender.note(nextKey) ?? 0);
  const idKey = (n: number) => `visitor round ${String(n)} of ${cover}`;
  /** When the rounds of the last day were opened. */
  const openedKey = `visitor rounds opened of ${cover}`;

  const seats = () => loadParticipants(keysFile).slice(0, SEATS);
  /** The seats with the most each may take, which is what their money is seen to by. */
  const atMost = (who: readonly Participant[]) =>
    who.map((seat) => {
      const i = seats().findIndex(({ account }) => account.address === seat.account.address);
      return { ...seat, amount: RANGES[i].most * UNIT };
    });
  const fund = (who: readonly Participant[]) => wallets.prepare(atMost(who), TOP_UP_ROUNDS);

  async function fill(n: number, id: bigint): Promise<number> {
    const amounts = visitorAmounts(secret, await publicClient.getChainId(), cover, id);
    const participants = seats().map((who, i) => ({ ...who, amount: amounts[i] }));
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

  /**
   * Stops unless one more round may be opened: within the day's limit, and with enough left, both
   * under the cap and in the wallet, to open it and to see it and every unfinished round through.
   */
  async function checkMayOpen(now: number): Promise<number[]> {
    const opened = (JSON.parse(sender.note(openedKey) ?? '[]') as number[]).filter((time) => time > now - DAY);
    if (opened.length >= daily) {
      throw new Error(`${String(opened.length)} visitor rounds in the last 24 hours: no new visitor round`);
    }
    const readings = (from: number, until: number, maxGap: number) =>
      BigInt(Math.ceil(Math.max(0, until - from) / Math.floor(maxGap / 2 || 1))) * READING_GAS;
    let gas = OPEN_GAS + END_GAS + readings(0, term, DEMO.maxGap);
    for (const round of await unfinishedRounds()) {
      if (round.phase === PHASE.cancelled || round.phase === PHASE.settled) continue;
      gas += END_GAS + readings(Math.max(now, round.cutoff), round.expiry, round.maxGap);
    }
    // A quarter more, as transactions are sent with.
    const needed = ((gas * 5n) / 4n) * (await publicClient.getGasPrice());
    const balance = await sender.read((at) => publicClient.getBalance({ address: account.address, ...at }));
    for (const [left, where] of [
      [sender.remaining(), 'MAX_SPEND_BNB leaves'],
      [balance, 'the wallet holds'],
    ] as const) {
      if (left < needed) {
        throw new Error(
          `${where} ${formatEther(left)} BNB, and a new round with those unfinished may need ` +
            `${formatEther(needed)}: no new visitor round`,
        );
      }
    }
    return opened;
  }

  async function createAndFill(): Promise<number> {
    const n = current();
    const now = await chainNow(context);
    const opened = await checkMayOpen(now);
    // Money and approvals first: joining has a deadline once the round exists.
    await fund(seats());
    const plan = { ...DEMO, join, term, maxParticipants: PLACES };
    const id = await createRound(context, cover, source, plan, `create ${idKey(n)}`);
    sender.note(openedKey, JSON.stringify([...opened, now]));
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

  /** How many filled rounds a visitor can still join. */
  async function openRounds(): Promise<number> {
    const now = await chainNow(context);
    return (await unfinishedRounds()).filter(
      (round) =>
        round.phase === PHASE.joining &&
        round.sources[0] === source &&
        round.cutoff - now >= TIME_TO_VISIT &&
        round.participants >= SEATS &&
        round.participants < round.maxParticipants,
    ).length;
  }

  return { context, finishPending, createAndFill, openRounds };
}

/** Finishes the visitor round left unfinished, or else opens a new one. Returns its id. */
export async function visitorRound(options: VisitorOptions): Promise<number> {
  const { finishPending, createAndFill } = setUp(options);
  return (await finishPending()) ?? createAndFill();
}

/**
 * Does what is due in every round, and opens one more visitor round if fewer than `wanted` are
 * open. A round that cannot be served does not stop the new one, but is reported at the end.
 */
export async function maintain(options: VisitorOptions & { wanted: number }): Promise<void> {
  const { context, finishPending, createAndFill, openRounds } = setUp(options);
  let failure: unknown;
  await keepOnce(context).catch((error: unknown) => {
    if (error instanceof SpendCapError) throw error;
    failure = error;
  });
  await finishPending();
  if ((await openRounds()) < options.wanted) await createAndFill();
  if (failure !== undefined) throw new Error(describe(failure));
}

if (import.meta.main) {
  cli(async () => {
    const usage =
      'usage: node scripts/visitor.ts visitor-round | maintain [rounds] ' +
      '[--join <min>] [--term <min>] [--daily <rounds>]';
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: { join: { type: 'string' }, term: { type: 'string' }, daily: { type: 'string' } },
    });
    const [command, wanted = '1', ...rest] = positionals;
    const whole = (value: string | undefined, unit = 1) => {
      if (value === undefined) return undefined;
      if (!/^\d+$/.test(value)) throw new Error(usage);
      return Number(value) * unit;
    };
    const limits = { join: whole(values.join, 60), term: whole(values.term, 60), daily: whole(values.daily) };
    const known = command === 'maintain' || (command === 'visitor-round' && positionals.length === 1);
    if (!known || !/^\d+$/.test(wanted) || rest.length > 0) throw new Error(usage);

    const keysFile = requireEnv('REHEARSAL_KEYS_FILE');
    // Beside the keys, outside the repository, and apart from the rehearsal's.
    const context = liveContext(`${resolve(keysFile)}.visitor-journal.json`);
    const deployment = requireDeployment(deploymentPath());
    const zama = bscTestnetZama(context.publicClient);
    const secret = derivedSecret('quietcover visitor amounts v1');
    const options = { ...context, ...limits, secret, zama, deployment, keysFile };
    if (command === 'maintain') await maintain({ ...options, wanted: Number(wanted) });
    else await visitorRound(options);
    context.log(`spent so far: ${String(context.sender.spent())} wei`);
  });
}
