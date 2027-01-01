// Deploys the contracts and creates rounds, recording them in the deployment file.
// Run: node scripts/deploy.ts                      deploy what is new, and one live round
//      node scripts/deploy.ts demo-helper          deploy the helper of demo rounds, and nothing else
//      node scripts/deploy.ts demo-pairs           deploy further demo prices with a helper each, up to six in all
//      node scripts/deploy.ts demo-round           another short demo round
//      node scripts/deploy.ts chainlink-round <joining days> <term days>
//                                                  another round on the Chainlink price only
//      node scripts/deploy.ts demo-price <price>   set the price of the owner's demo feed, such as 0.95
import { fileURLToPath } from 'node:url';
import {
  type ContractFunctionArgs,
  encodeDeployData,
  encodeFunctionData,
  formatEther,
  getAddress,
  parseAbi,
  parseEventLogs,
  parseUnits,
  toFunctionSelector,
  type AbiFunction,
  type Address,
  type Hex,
} from 'viem';

import {
  artifact,
  BSC_TESTNET,
  chainNow,
  describe,
  cli,
  liveContext,
  readJson,
  sourceAbi,
  writeCommittedJson,
  type Context,
} from './chain.ts';

export interface Deployment {
  quietCover: Address;
  demoFeed: Address;
  chainlinkSource: Address;
  /** Absent from a file written before there was one. */
  publicDemoFeed?: Address;
  /** Joins steps of a demo round. Absent until `demo-helper` deploys it. */
  demoHelper?: Address;
  /** Further demo prices, so that not all demo rounds share the first one. Absent until `demo-pairs` deploys them. */
  demoPairs?: DemoPair[];
  token: Address;
  underlying: Address;
  demoRounds: number[];
  liveRound: number;
  /** Further rounds on the Chainlink price, opened after the live one. */
  chainlinkRounds?: number[];
  /** The QuietCover replaced, with its rounds. Nothing reads it: a record only. */
  previous?: Previous;
}

/** A demo price that anyone can lower, and the helper of the rounds on it. */
export interface DemoPair {
  feed: Address;
  helper: Address;
}

/** How many demo prices there are in all, the first included: one for each round that scripts/runner.ts keeps open. */
const DEMO_PAIRS = 6;

/** Every demo price that anyone can lower, the first one first, as the contract returns addresses. */
export const demoFeeds = ({ publicDemoFeed, demoPairs = [] }: Partial<Deployment>): Address[] =>
  publicDemoFeed ? [publicDemoFeed, ...demoPairs.map(({ feed }) => feed)].map((feed) => getAddress(feed)) : [];

/** A replaced QuietCover and whichever of its rounds were recorded. */
export interface Previous {
  quietCover: Address;
  liveRound?: number;
  demoRounds?: number[];
  chainlinkRounds?: number[];
  previous?: Previous;
}

/** How long joining and the rest of a round last, in seconds, and its limits. */
export interface RoundPlan {
  join: number;
  term: number;
  lowFor: number;
  maxGap: number;
  maxAge: number;
  maxParticipants: number;
  /** Whether joining may be closed, and cover start, before the cutoff once every place is taken. */
  closeWhenFull: boolean;
}

/**
 * The Chainlink USDT/USD feed on BSC testnet publishes at least daily: over its last 200 rounds
 * (19 July to 26 December 2026) the longest wait was 86,487 seconds and the median 86,402, read
 * with getRoundData on 27 December 2026. 26 hours leaves about 2 hours of margin.
 */
const LIVE_MAX_AGE = 26 * 3600;

export const LIVE: RoundPlan = {
  join: 72 * 3600,
  term: 96 * 3600,
  lowFor: 6 * 3600,
  maxGap: 2 * 3600,
  maxAge: LIVE_MAX_AGE,
  maxParticipants: 20,
  closeWhenFull: false,
};
/**
 * The demo price is set by hand, so it stays usable for a day. QuietCover wants the gap below the
 * time, so a payout takes at least three readings: this is the widest gap in which three are enough.
 */
export const DEMO: RoundPlan = {
  join: 600,
  term: 1800,
  lowFor: 90,
  maxGap: 89,
  maxAge: 86_400,
  maxParticipants: 12,
  closeWhenFull: true,
};

/** What the public demo feed calls itself, to tell it from any other contract. */
const PUBLIC_FEED_LABEL = 'Demo USDT/USD, anyone can lower it';

export const UNIT = 1_000_000n;
export const PEG = 100_000_000n;
const TRIGGER = 97_000_000n;
/** Nobody can join at or below this price. */
export const JOIN_PRICE = 99_000_000n;
export const RATE_BPS = 200;

export function deploymentPath(env = process.env): string {
  return env.DEPLOYMENT_FILE ?? fileURLToPath(new URL('../deployments/97.json', import.meta.url));
}

export function readDeployment(path: string): Partial<Deployment> {
  return (readJson(path) as Deployment | undefined) ?? {};
}

/** The deployment, which must be complete. */
export function requireDeployment(path: string): Deployment {
  const found = readDeployment(path);
  const { quietCover, demoFeed, chainlinkSource, token, underlying, demoRounds, liveRound } = found;
  if (!quietCover || !demoFeed || !chainlinkSource || !token || !underlying || !demoRounds || liveRound === undefined) {
    throw new Error(`${path} is missing or incomplete: run node scripts/deploy.ts first`);
  }
  return found as Deployment;
}

type ContractKey = 'demoFeed' | 'publicDemoFeed' | 'chainlinkSource' | 'quietCover' | 'demoHelper';

/** A getter that a recorded contract must answer with the right value. */
type Identity = { getter: 'token' | 'feed' | 'quietCover'; value: Address } | { getter: 'label'; value: string };

/** Stops if the deployment file points at a contract other than the one it should. */
async function checkRecorded(
  { sender, publicClient }: Context,
  key: string,
  address: Address,
  { getter, value }: Identity,
): Promise<void> {
  const type = getter === 'label' ? 'string' : 'address';
  const abi = parseAbi([`function ${getter}() view returns (${type})`]);
  const wrong = (why: string) =>
    new Error(`${key} ${address} in the deployment file is not the contract expected: ${why}`);
  const found = await sender
    .read((at) => publicClient.readContract({ address, abi, functionName: getter, ...at }))
    .catch((error: unknown) => {
      throw wrong(describe(error));
    });
  // An address may be written in either case.
  const same = type === 'address' ? getAddress(found) === getAddress(value) : found === value;
  if (!same) throw wrong(`${getter}() is ${found}, not ${value}`);
}

/** Deploys a contract under the step called `name`, or finds the one that this step has deployed already. */
async function deployStep({ sender, account, publicClient }: Context, name: string, data: Hex): Promise<Address> {
  const { contractAddress } = await sender.send(name, account, { data });
  const code =
    contractAddress && (await sender.read((at) => publicClient.getCode({ address: contractAddress, ...at })));
  if (!contractAddress || !code) throw new Error(`${name} left no contract`);
  return getAddress(contractAddress);
}

/** Whether `code` answers the current `createRound`, which an older version's terms do not fit. */
function isCurrentCover(code: Hex): boolean {
  const { abi } = artifact('QuietCover');
  const create = (abi as readonly AbiFunction[]).find(({ name }) => name === 'createRound');
  return create !== undefined && code.includes(toFunctionSelector(create).slice(2));
}

/**
 * Deploys the contract called `key`, unless the file already has one with code on the chain that
 * `current` accepts. `replaced` is the one it did not accept.
 */
async function ensureContract(
  context: Context,
  file: Partial<Deployment>,
  key: ContractKey,
  data: Hex,
  holds: readonly Identity[] = [],
  current: (code: Hex) => boolean = () => true,
): Promise<{ address: Address; deployed: boolean; replaced?: Address }> {
  const { sender, publicClient } = context;
  const codeAt = (address: Address) => sender.read((at) => publicClient.getCode({ address, ...at }));
  const recorded = file[key];
  const code = recorded && (await codeAt(recorded));
  let replaced: Address | undefined;
  if (recorded && code) {
    for (const identity of holds) await checkRecorded(context, key, recorded, identity);
    if (current(code)) return { address: recorded, deployed: false };
    replaced = recorded;
  }

  // Named after what it replaces, so that a run that stops before recording it finds the same step.
  const name = replaced ? `deploy ${key} replacing ${replaced}` : `deploy ${key}`;
  // A step confirmed earlier counts only if its contract is on this chain.
  if (recorded && !replaced) sender.forget(name);
  return { address: await deployStep(context, name, data), deployed: true, replaced };
}

/** Sets the demo price, unless it already is `price8` and fresh. */
export async function setDemoPrice(context: Context, feed: Address, price8: bigint, fresh = 3600): Promise<void> {
  const [current, updatedAt] = await context.sender.read((at) =>
    context.publicClient.readContract({ address: feed, abi: sourceAbi, functionName: 'read', ...at }),
  );
  if (current === price8 && (await chainNow(context)) - Number(updatedAt) <= fresh) return;
  const data = encodeFunctionData({ abi: artifact('DemoPriceFeed').abi, functionName: 'setPrice', args: [price8] });
  const name = `set demo price to ${String(price8)}`;
  await context.sender.send(name, context.account, { to: feed, data }, { repeat: true });
}

/** Refuses to build a round on a source that gives no believable price. */
async function checkSource(context: Context, source: Address, maxAge: number, label: string): Promise<void> {
  const [price8, updatedAt] = await context.sender.read((at) =>
    context.publicClient.readContract({ address: source, abi: sourceAbi, functionName: 'read', ...at }),
  );
  const age = (await chainNow(context)) - Number(updatedAt);
  // Within a tenth of the peg, published, not from the future and not older than the round allows.
  if (price8 < (PEG * 9n) / 10n || price8 > (PEG * 11n) / 10n || updatedAt === 0n || age < -60 || age > maxAge) {
    throw new Error(`${label} is not usable: price ${String(price8)} with 8 decimals, ${String(age)} s old`);
  }
}

/** Creates a round on `source` under the step called `name`, and returns its id. */
export async function createRound(
  context: Context,
  cover: Address,
  source: Address,
  plan: RoundPlan,
  name: string,
): Promise<number> {
  const cutoff = (await chainNow(context)) + plan.join;
  const terms = {
    coin: 'USDT',
    triggerPrice8: TRIGGER,
    joinPrice8: JOIN_PRICE,
    rateBps: RATE_BPS,
    minAmount: UNIT,
    maxAmount: parseUnits('10000', 6),
    maxParticipants: plan.maxParticipants,
    cutoff,
    expiry: cutoff + plan.term,
    lowFor: plan.lowFor,
    maxGap: plan.maxGap,
    closeWhenFull: plan.closeWhenFull,
    sources: [source],
    maxAges: [plan.maxAge],
  };
  return sendRound(context, cover, terms, name);
}

type Terms = ContractFunctionArgs<ReturnType<typeof artifact<'QuietCover'>>['abi'], 'nonpayable', 'createRound'>[0];

async function sendRound(context: Context, cover: Address, terms: Terms, name: string): Promise<number> {
  const { abi } = artifact('QuietCover');
  const data = encodeFunctionData({ abi, functionName: 'createRound', args: [terms] });
  const receipt = await context.sender.send(name, context.account, { to: cover, data });
  const [created] = parseEventLogs({ abi, logs: receipt.logs, eventName: 'RoundCreated' });
  return Number(created.args.id);
}

export interface DeployOptions {
  path: string;
  token: Address;
  underlying: Address;
  chainlinkFeed: Address;
  live?: RoundPlan;
  /** `null` for no demo round: visitor rounds are opened by scripts/visitor.ts. */
  demo?: RoundPlan | null;
}

/**
 * Deploys what is not yet deployed, or is an older QuietCover, and creates the live round and, unless
 * told not to, the first demo round. Every address is saved as soon as it exists, so a run that stops
 * can be started again.
 */
export async function deploy(context: Context, options: DeployOptions): Promise<Deployment> {
  const { path, token, underlying, chainlinkFeed, live = LIVE, demo = DEMO } = options;
  await context.sender.recover();
  const file = readDeployment(path);
  const save = async (change: Partial<Deployment>) => {
    Object.assign(file, change);
    await writeCommittedJson(path, file);
  };
  await save({ token, underlying, demoRounds: file.demoRounds ?? [] });

  const feed = artifact('DemoPriceFeed');
  const demoFeed = await ensureContract(
    context,
    file,
    'demoFeed',
    encodeDeployData({ abi: feed.abi, bytecode: feed.bytecode, args: ['Demo USDT/USD'] }),
  );
  await save({ demoFeed: demoFeed.address });
  const open = artifact('PublicDemoFeed');
  const publicDemoFeed = await ensureContract(
    context,
    file,
    'publicDemoFeed',
    encodeDeployData({ abi: open.abi, bytecode: open.bytecode }),
    [{ getter: 'label', value: PUBLIC_FEED_LABEL }],
  );
  await save({ publicDemoFeed: publicDemoFeed.address });
  const chainlink = artifact('ChainlinkSource');
  const chainlinkSource = await ensureContract(
    context,
    file,
    'chainlinkSource',
    encodeDeployData({ abi: chainlink.abi, bytecode: chainlink.bytecode, args: [chainlinkFeed] }),
    [{ getter: 'feed', value: chainlinkFeed }],
  );
  await save({ chainlinkSource: chainlinkSource.address });
  const cover = artifact('QuietCover');
  const quietCover = await ensureContract(
    context,
    file,
    'quietCover',
    encodeDeployData({ abi: cover.abi, bytecode: cover.bytecode, args: [token] }),
    [{ getter: 'token', value: token }],
    isCurrentCover,
  );
  if (quietCover.deployed) {
    const { liveRound, demoRounds = [], chainlinkRounds, previous } = file;
    // Rounds recorded for an earlier contract do not exist in this one.
    delete file.liveRound;
    delete file.chainlinkRounds;
    // Nor do the helpers made for the earlier contract serve this one: `demo-helper` and `demo-pairs` deploy others.
    delete file.demoHelper;
    delete file.demoPairs;
    context.sender.forget('deploy demoHelper');
    // In one write: the old rounds are never recorded as the new contract's, nor lost.
    await save({
      quietCover: quietCover.address,
      demoRounds: [],
      ...(quietCover.replaced && {
        previous: { quietCover: quietCover.replaced, liveRound, demoRounds, chainlinkRounds, previous },
      }),
    });
  }

  await checkSource(context, chainlinkSource.address, live.maxAge, 'The Chainlink price');
  if (demo) await checkSource(context, publicDemoFeed.address, demo.maxAge, 'The demo price');

  if (file.liveRound === undefined) {
    const name = `create live round of ${quietCover.address}`;
    await save({ liveRound: await createRound(context, quietCover.address, chainlinkSource.address, live, name) });
  }
  if (demo && !file.demoRounds?.length) await createDemoRound(context, path, demo);
  return requireDeployment(path);
}

/** Adds the helper of demo rounds to a deployment, unless it has one. */
export async function deployDemoHelper(context: Context, path: string): Promise<Address> {
  await context.sender.recover();
  const file = requireDeployment(path);
  const { quietCover, publicDemoFeed, token } = file;
  if (!publicDemoFeed) throw new Error(`${path} has no public demo feed: run node scripts/deploy.ts first`);
  const { abi, bytecode } = artifact('DemoHelper');
  const { address, deployed } = await ensureContract(
    context,
    file,
    'demoHelper',
    encodeDeployData({ abi, bytecode, args: [quietCover, publicDemoFeed, token] }),
    [
      { getter: 'quietCover', value: quietCover },
      { getter: 'feed', value: publicDemoFeed },
      { getter: 'token', value: token },
    ],
  );
  if (deployed) await writeCommittedJson(path, { ...file, demoHelper: address });
  return address;
}

/**
 * Adds demo prices with a helper each to a deployment, until there are `count` with the first one. Each pair is recorded
 * as soon as it is there. What a stopped run has deployed of the next one is found again by the name of its step.
 */
export async function deployDemoPairs(context: Context, path: string, count = DEMO_PAIRS): Promise<DemoPair[]> {
  const { sender, log } = context;
  await sender.recover();
  const file = requireDeployment(path);
  const { quietCover, publicDemoFeed, demoHelper, token } = file;
  if (!publicDemoFeed || !demoHelper) {
    throw new Error(`${path} has no first demo price with its helper: run node scripts/deploy.ts demo-helper first`);
  }
  const [price, join] = [artifact('PublicDemoFeed'), artifact('DemoHelper')];
  const check = async (number: number, { feed, helper }: DemoPair) => {
    await checkRecorded(context, `feed of demo pair ${String(number)}`, feed, {
      getter: 'label',
      value: PUBLIC_FEED_LABEL,
    });
    for (const identity of [
      { getter: 'quietCover', value: quietCover },
      { getter: 'feed', value: feed },
      { getter: 'token', value: token },
    ] as const) {
      await checkRecorded(context, `helper of demo pair ${String(number)}`, helper, identity);
    }
  };
  const pairs = [...(file.demoPairs ?? [])];
  for (const [i, pair] of [{ feed: publicDemoFeed, helper: demoHelper }, ...pairs].entries()) await check(i + 1, pair);
  const isTwice = () => new Set(demoFeeds({ publicDemoFeed, demoPairs: pairs })).size <= pairs.length;
  if (isTwice()) throw new Error(`${path} names a demo price twice`);

  for (let number = pairs.length + 2; number <= count; number++) {
    const step = (what: string) => `deploy demo pair ${String(number)} ${what} of ${quietCover}`;
    const feed = await deployStep(
      context,
      step('feed'),
      encodeDeployData({ abi: price.abi, bytecode: price.bytecode }),
    );
    const data = encodeDeployData({ abi: join.abi, bytecode: join.bytecode, args: [quietCover, feed, token] });
    const pair = { feed, helper: await deployStep(context, step('helper'), data) };
    await check(number, pair);
    pairs.push(pair);
    if (isTwice()) throw new Error(`${step('feed')} is in ${path} under another number already`);
    await writeCommittedJson(path, { ...file, demoPairs: pairs });
    log(`demo pair ${String(number)}: feed ${feed}, helper ${pair.helper}`);
  }
  const cost = sender
    .entries()
    .filter(({ name }) => name.startsWith('deploy demo pair ') && name.endsWith(` of ${quietCover}`))
    .reduce((sum, { costWei = '0' }) => sum + BigInt(costWei), 0n);
  log(`${String(pairs.length)} further demo pairs, ${formatEther(cost)} BNB by this journal`);
  return pairs;
}

/** The most days of joining, or of cover, that a further round may have. Money is locked that long. */
const MOST_DAYS = 365;

/**
 * Creates another round on the Chainlink price only, with the live round's terms except for how long
 * joining and the cover after it last.
 */
export async function createChainlinkRound(
  context: Context,
  path: string,
  joinDays: number,
  termDays: number,
): Promise<number> {
  for (const days of [joinDays, termDays]) {
    if (!Number.isInteger(days) || days < 1 || days > MOST_DAYS) {
      throw new Error(`joining and the term are given in whole days, 1 to ${String(MOST_DAYS)}`);
    }
  }
  const file = requireDeployment(path);
  const { quietCover, chainlinkSource, liveRound, chainlinkRounds = [] } = file;
  /** A round's terms and phase, as of no earlier than the last receipt. */
  const round = (id: number) =>
    context.sender.read((at) =>
      context.publicClient.readContract({
        address: quietCover,
        abi: artifact('QuietCover').abi,
        functionName: 'getRound',
        args: [BigInt(id)],
        ...at,
      }),
    );
  const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

  // Run again, as after an error, this must not open the same round twice.
  const last = chainlinkRounds.at(-1);
  if (last !== undefined) {
    const [terms, phase] = await round(last);
    if (phase === 0 && (await chainNow(context)) < terms.cutoff && terms.expiry - terms.cutoff === termDays * 86_400) {
      throw new Error(
        `round ${String(last)}, with the same term, is still open to join until ${iso(terms.cutoff)}: ` +
          'no second one is opened (give another term to open one anyway)',
      );
    }
  }
  const [live] = await round(liveRound);
  const [maxAge] = live.maxAges;
  await checkSource(context, chainlinkSource, maxAge, 'The Chainlink price');
  const cutoff = (await chainNow(context)) + joinDays * 86_400;
  const expiry = cutoff + termDays * 86_400;
  const terms = { ...live, cutoff, expiry, sources: [chainlinkSource], maxAges: [maxAge] };
  const name = `create chainlink round ${String(chainlinkRounds.length)} of ${quietCover}`;
  const id = await sendRound(context, quietCover, terms, name);
  await writeCommittedJson(path, { ...file, chainlinkRounds: [...chainlinkRounds, id] });
  // The round is open and recorded, so failing to read it back must not fail the run.
  try {
    // A run that finishes what a stopped one began gets that one's times, not those just asked for.
    const [made] = await round(id);
    context.log(`round ${String(id)}: joining until ${iso(made.cutoff)}, cover until ${iso(made.expiry)}`);
  } catch (error) {
    context.log(`round ${String(id)} is open and recorded, but could not be read back: ${describe(error)}`);
  }
  return id;
}

/** Creates a short round on the public demo feed. */
export async function createDemoRound(context: Context, path: string, plan: RoundPlan = DEMO): Promise<number> {
  const file = readDeployment(path);
  const { quietCover, publicDemoFeed, demoRounds = [] } = file;
  if (!quietCover || !publicDemoFeed) {
    throw new Error(`${path} has no contracts: run node scripts/deploy.ts first`);
  }
  const name = `create demo round ${String(demoRounds.length)} of ${quietCover}`;
  const id = await createRound(context, quietCover, publicDemoFeed, plan, name);
  await writeCommittedJson(path, { ...file, demoRounds: [...demoRounds, id] });
  return id;
}

if (import.meta.main) {
  cli(async () => {
    const [command, value, days] = process.argv.slice(2);
    const path = deploymentPath();
    const context = liveContext(`${path}.deploy-journal.json`);
    if (command === 'demo-round') {
      await context.sender.recover();
      context.log(`demo round ${String(await createDemoRound(context, path))}`);
    } else if (command === 'demo-helper') {
      context.log(`demo helper ${await deployDemoHelper(context, path)}`);
    } else if (command === 'demo-pairs') {
      await deployDemoPairs(context, path);
    } else if (command === 'chainlink-round') {
      if (!/^\d+$/.test(value) || !/^\d+$/.test(days)) {
        throw new Error('usage: node scripts/deploy.ts chainlink-round <joining days> <term days>');
      }
      await context.sender.recover();
      await createChainlinkRound(context, path, Number(value), Number(days));
    } else if (command === 'demo-price') {
      if (!/^\d+(\.\d{1,8})?$/.test(value)) throw new Error('usage: node scripts/deploy.ts demo-price <price>');
      await context.sender.recover();
      await setDemoPrice(context, requireDeployment(path).demoFeed, parseUnits(value, 8));
    } else if (command) {
      throw new Error(`unknown command ${command}`);
    } else {
      const { token, underlying, chainlinkFeed } = BSC_TESTNET;
      const deployment = await deploy(context, { path, token, underlying, chainlinkFeed, demo: null });
      context.log(JSON.stringify(deployment));
    }
    context.log(`spent so far: ${String(context.sender.spent())} wei`);
  });
}
