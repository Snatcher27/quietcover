// Demo rounds for a visitor who comes alone: each is joined beforehand by 3 buyers and 3 investors
// from our test wallets, so that the visitor is the seventh. Safe to run again after a failure.
// Run: node scripts/visitor.ts visitor-round                 finish the unfinished round, or open one
//      node scripts/visitor.ts maintain [rounds to keep open, 1]   also do what the keeper would
// Both take --join <minutes> (60) and --term <minutes> (120), and need REHEARSAL_KEYS_FILE, outside
// the repository. The exit code is 1 if anything could not be done.
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { getAddress } from 'viem';

import { chainNow, cli, describe, liveContext, requireEnv, SpendCapError, type Context } from './chain.ts';
import { createRound, DEMO, deploymentPath, requireDeployment, UNIT, type Deployment } from './deploy.ts';
import { keepOnce, PHASE, readRound, roundCount, sleep } from './keeper.ts';
import { loadParticipants, testWallets, type Participant } from './rehearsal.ts';
import { bscTestnetZama, type Zama } from './zama.ts';

/** How long a visitor round is open for joining, and then runs, in seconds. */
const JOIN = 60 * 60;
const TERM = 2 * 60 * 60;
/** Filling a round takes a few minutes: with less time to join than this it could close first. */
const MIN_JOIN = 300;
/** A round with less time than this left to join is no longer one a visitor can count on. */
const TIME_TO_VISIT = 300;
/** QuietCover's CLOSING_TIME: a term must leave this on top of the time the price must stay low. */
const CLOSING_TIME = 300;
const PLACES = 12;
/** The wallets that take part: the first 3 are buyers, the next 3 investors. */
const SEATS = 6;
/** A wallet short of private money is given enough for this many rounds, to send fewer transactions. */
const TOP_UP_ROUNDS = 10n;

export interface VisitorOptions extends Context {
  zama: Zama;
  deployment: Deployment;
  keysFile: string;
  join?: number;
  term?: number;
}

/** The test wallets of visitor round number `n`, each with up to a tenth more or less than usual. */
function seats(keysFile: string, n: number): Participant[] {
  return loadParticipants(keysFile)
    .slice(0, SEATS)
    .map((who, i) => ({ ...who, amount: ((who.amount / UNIT) * BigInt(90 + ((n * 7 + i * 5) % 21)) * UNIT) / 100n }));
}

function setUp(options: VisitorOptions) {
  const { sender, deployment, log, keysFile } = options;
  const { quietCover: cover, token, underlying, publicDemoFeed } = deployment;
  if (!publicDemoFeed) throw new Error('The deployment has no public demo feed: run node scripts/deploy.ts first');
  /** As the contract returns addresses, however the file writes it. */
  const source = getAddress(publicDemoFeed);
  const join = options.join ?? JOIN;
  const term = options.term ?? TERM;
  if (join < MIN_JOIN) throw new Error(`joining must last at least ${String(MIN_JOIN)} s`);
  const shortest = DEMO.lowFor + CLOSING_TIME;
  if (term < shortest) throw new Error(`the term must be at least ${String(shortest)} s`);
  const wallets = testWallets({ ...options, cover, token, underlying, sleep });
  const context = { ...options, cover };

  /** The number of the round being made, and under which its id is noted. */
  const nextKey = `next visitor round of ${cover}`;
  const current = () => Number(sender.note(nextKey) ?? 0);
  const idKey = (n: number) => `visitor round ${String(n)} of ${cover}`;

  async function fill(n: number, id: bigint): Promise<number> {
    const participants = seats(keysFile, n);
    await wallets.joinRound(id, participants, TOP_UP_ROUNDS);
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
    const open = round.phase === PHASE.joining && (await chainNow(context)) < round.cutoff;
    if (open || (await wallets.missing(id, seats(keysFile, n))).length === 0) return fill(n, id);
    log(`visitor round ${noted} closed before it was filled, so it is left as it is`);
    sender.note(nextKey, String(n + 1));
    return undefined;
  }

  async function createAndFill(): Promise<number> {
    const n = current();
    // Money and approvals first: joining has a deadline once the round exists.
    await wallets.prepare(seats(keysFile, n), TOP_UP_ROUNDS);
    const plan = { ...DEMO, join, term, maxParticipants: PLACES };
    const id = await createRound(context, cover, source, plan, `create ${idKey(n)}`);
    sender.note(idKey(n), String(id));
    return fill(n, BigInt(id));
  }

  /** How many filled rounds a visitor can still join. */
  async function openRounds(): Promise<number> {
    const now = await chainNow(context);
    const count = await roundCount(context);
    let open = 0;
    for (let id = 0n; id < count; id++) {
      const round = await readRound(context, id);
      if (
        round.phase === PHASE.joining &&
        round.sources[0] === source &&
        round.cutoff - now >= TIME_TO_VISIT &&
        round.participants >= SEATS &&
        round.participants < round.maxParticipants
      ) {
        open++;
      }
    }
    return open;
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
    const usage = 'usage: node scripts/visitor.ts visitor-round | maintain [rounds] [--join <min>] [--term <min>]';
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: { join: { type: 'string' }, term: { type: 'string' } },
    });
    const [command, wanted = '1', ...rest] = positionals;
    const seconds = (value: string | undefined) => {
      if (value === undefined) return undefined;
      if (!/^\d+$/.test(value)) throw new Error(usage);
      return Number(value) * 60;
    };
    const times = { join: seconds(values.join), term: seconds(values.term) };
    const known = command === 'maintain' || (command === 'visitor-round' && positionals.length === 1);
    if (!known || !/^\d+$/.test(wanted) || rest.length > 0) throw new Error(usage);

    const keysFile = requireEnv('REHEARSAL_KEYS_FILE');
    // Beside the keys, outside the repository, and apart from the rehearsal's.
    const context = liveContext(`${resolve(keysFile)}.visitor-journal.json`);
    const deployment = requireDeployment(deploymentPath());
    const options = { ...context, ...times, zama: bscTestnetZama(context.publicClient), deployment, keysFile };
    if (command === 'maintain') await maintain({ ...options, wanted: Number(wanted) });
    else await visitorRound(options);
    context.log(`spent so far: ${String(context.sender.spent())} wei`);
  });
}
