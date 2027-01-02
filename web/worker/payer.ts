// The one object that pays guest wallets. All payments go through it, so that they are numbered in order and counted.
// It keeps, for a day, what it sent and a keyed hash of each visitor's IP address.
import { DurableObject } from 'cloudflare:workers';
import { createPublicClient, http, keccak256, toHex, type Address, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';

import { RPC_URLS } from '../src/lib/network';
import {
  AMOUNT,
  cannotBePaid,
  DAY,
  GAS,
  GIVE_UP,
  isAnswer,
  isKnown,
  isPast,
  isRefusal,
  lacksMoney,
  limitReached,
  LONGEST_LINE,
  MINUTE,
  MOST_ON_THE_WAY,
  nextLook,
  PER_MINUTE,
  priceAbove,
  priceAgain,
  priceFor,
  STATE_LASTS,
  STUCK,
  usableSeed,
  visitorOf,
  type Answer,
  type Code,
  type Status,
} from './rules';

export interface Env {
  ASSETS: Fetcher;
  GUEST_PAYER: DurableObjectNamespace<GuestPayer>;
  GUEST_SEED?: string;
  /** For the tests only: other nodes, with commas between them. */
  RPC_URLS?: string;
}

const CHAIN_ID = 97;
/** For one answer of one node, in ms. */
const PATIENCE = 3_000;

/** Fixed: another label is another wallet. scripts/runner.ts makes its keys in another way, so they differ even if the
 * two seeds are the same. */
const KEY_LABEL = 'quietcover guest fees v1';
const VISITOR_LABEL = 'quietcover guest visitors v1';

/** Of our own wallet, and the gas price of the network. */
type State = { count: number; balance: bigint; network: bigint };
type Keys = { account: PrivateKeyAccount; visitors: Uint8Array };
/** A payment. Signing it again gives the same transaction. */
type Payment = {
  nonce: number;
  address: Address;
  price: number;
  /** When it was first sent, and when at this price. */
  since: number;
  at: number;
  /** By the last count of the chain. A block can also lose it again. */
  mined: number;
  /** No node took it the last time. */
  failed: number;
  /** Given up: a transaction of nothing to ourselves goes out in its place. */
  replaced: number;
};
/** `refused` is surely not sent. `rejected`: every node there is answered with an error, but not one we know. */
type Outcome = 'sent' | 'no-money' | 'refused' | 'rejected' | 'unclear';

async function hmac(key: Uint8Array, text: string): Promise<Uint8Array> {
  const made = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', made, new TextEncoder().encode(text)));
}

export class GuestPayer extends DurableObject<Env> {
  #keys: Keys | undefined;
  /** The nodes that said, since this object started, that they are on chain 97. */
  readonly #checked = new Map<string, PublicClient>();
  #last: Promise<unknown> = Promise.resolve();
  #waiting = 0;
  /** What the nodes said last, for those who only ask how things are. */
  #recent: { at: number; state: Promise<State | undefined> } | undefined;
  /** How often each visitor had the nodes asked in this minute, whatever came of it. */
  #minute = { since: 0, by: new Map<string, number>() };
  readonly #sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#sql = ctx.storage.sql;
    this.#sql.exec(`
      CREATE TABLE IF NOT EXISTS counts (id INTEGER PRIMARY KEY, visitor TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS payments (
        payer TEXT NOT NULL, nonce INTEGER NOT NULL, address TEXT NOT NULL, price INTEGER NOT NULL,
        since INTEGER NOT NULL, at INTEGER NOT NULL, mined INTEGER NOT NULL DEFAULT 0,
        failed INTEGER NOT NULL DEFAULT 0, replaced INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (payer, nonce)
      );
    `);
  }

  /** Pays a new address, or says why not. It does not wait for a block: the site watches the balance. */
  async pay(address: Address, ip: string): Promise<Answer> {
    const keys = await this.#getKeys();
    if (!keys) return { code: 'not-ready' };
    if (cannotBePaid(address)) return { code: 'bad-request' };
    const payer = keys.account.address;
    const visitor = await this.#visitor(keys, ip);
    // An address that was paid is answered again without counting.
    const limit = () => (this.#paymentTo(payer, address) ? undefined : this.#limit(visitor));
    const reached = limit();
    if (reached) return { code: reached };
    if (this.#asksTooOften(visitor)) return { code: 'chain-silent' };

    const held = await this.#ask((node) =>
      Promise.all([node.getBalance({ address }), node.getTransactionCount({ address })]),
    );
    if (held.length === 0) return { code: 'chain-silent' };
    if (held.some(([balance]) => balance > 0n)) return { code: 'funded' };
    if (held.some(([, count]) => count > 0)) return { code: 'used' };
    if (this.#waiting >= LONGEST_LINE) return { code: 'chain-silent' };
    return this.#inTurn(async () => {
      // Others may have been paid while this one waited.
      const late = limit();
      return late ? { code: late } : this.#send(keys.account, address, visitor);
    });
  }

  /** The address that pays, and whether a guest who asks now would be paid. */
  async status(ip: string): Promise<Status> {
    const keys = await this.#getKeys();
    if (!keys) {
      return { address: null, ready: false, code: 'not-ready', why: this.env.GUEST_SEED ? 'short-seed' : 'no-seed' };
    }
    const { address } = keys.account;
    let code: Code = this.#limit(await this.#visitor(keys, ip)) ?? 'ready';
    if (code === 'ready') {
      const state = await this.#recentState(address);
      if (!state) code = 'chain-silent';
      else if (!this.#canPay(address, state)) code = 'no-money';
      else if (this.#isStuck(address)) code = 'chain-silent';
    }
    return { address, ready: code === 'ready', code };
  }

  /** Sends again what is stuck, and forgets what is a day old. */
  override async alarm(): Promise<void> {
    const before = Date.now() - DAY;
    this.#sql.exec('DELETE FROM counts WHERE at <= ?', before);
    const keys = await this.#getKeys();
    // One that is on its way stays, unless it is of an earlier seed.
    const forget = 'DELETE FROM payments WHERE at <= ? AND (mined = 1 OR payer <> ?)';
    this.#sql.exec(forget, before, keys?.account.address ?? '');
    if (keys && this.#onTheWay(keys.account.address).length > 0) {
      await this.#inTurn(() => this.#settle(keys.account));
    }
    await this.#lookLater(keys?.account.address);
  }

  async #getKeys(): Promise<Keys | undefined> {
    const seed = usableSeed(this.env.GUEST_SEED);
    if (seed === undefined) return undefined;
    const bytes = new TextEncoder().encode(seed);
    return (this.#keys ??= {
      account: privateKeyToAccount(toHex(await hmac(bytes, KEY_LABEL))),
      visitors: await hmac(bytes, VISITOR_LABEL),
    });
  }

  async #visitor({ visitors }: Keys, ip: string): Promise<string> {
    return toHex(await hmac(visitors, visitorOf(ip)));
  }

  /** Runs one thing after the other: waiting for a node would otherwise let a second payment in between. */
  #inTurn<T>(body: () => Promise<T>): Promise<T> {
    this.#waiting++;
    const turn = this.#last.then(body).finally(() => this.#waiting--);
    this.#last = turn.catch(() => undefined);
    return turn;
  }

  #limit(visitor: string): Code | undefined {
    const { mine, every } = this.#sql
      .exec<{
        mine: number;
        every: number;
      }>(
        'SELECT count(*) AS every, count(CASE WHEN visitor = ? THEN 1 END) AS mine FROM counts WHERE at > ?',
        visitor,
        Date.now() - DAY,
      )
      .one();
    return limitReached(mine, every);
  }

  #asksTooOften(visitor: string): boolean {
    const now = Date.now();
    if (now - this.#minute.since >= MINUTE) this.#minute = { since: now, by: new Map() };
    const { by } = this.#minute;
    const asked = by.get(visitor) ?? 0;
    if (asked >= PER_MINUTE) return true;
    by.set(visitor, asked + 1);
    return false;
  }

  #paymentTo(payer: Address, address: Address): Payment | undefined {
    const query = 'SELECT * FROM payments WHERE payer = ? AND address = ?';
    return this.#sql.exec<Payment>(query, payer, address.toLowerCase()).toArray()[0];
  }

  #onTheWay(payer: Address): Payment[] {
    const query = 'SELECT * FROM payments WHERE payer = ? AND mined = 0 ORDER BY nonce';
    return this.#sql.exec<Payment>(query, payer).toArray();
  }

  /** Whether a new payment would have to wait for the ones before it. */
  #isStuck(payer: Address): boolean {
    const all = this.#onTheWay(payer);
    return all.length >= MOST_ON_THE_WAY || all.some(({ failed, since }) => failed || Date.now() - since >= STUCK);
  }

  #change(payer: Address, payment: Payment, change: Partial<Payment>): void {
    const { nonce, price, at, failed, replaced } = Object.assign(payment, change);
    const query = 'UPDATE payments SET price = ?, at = ?, failed = ?, replaced = ? WHERE payer = ? AND nonce = ?';
    this.#sql.exec(query, price, at, failed, replaced, payer, nonce);
  }

  async #lookLater(payer?: Address): Promise<void> {
    const { oldest } = this.#sql
      .exec<{ oldest: number | null }>(
        'SELECT min(at) AS oldest FROM (SELECT at FROM counts UNION ALL SELECT at FROM payments WHERE mined = 1)',
      )
      .one();
    const at = nextLook(Date.now(), payer !== undefined && this.#onTheWay(payer).length > 0, oldest);
    if (at !== undefined) await this.ctx.storage.setAlarm(at);
  }

  #urls(): readonly string[] {
    return this.env.RPC_URLS?.split(',') ?? RPC_URLS;
  }

  /** The nodes that are on chain 97. One that does not say so is asked again the next time, and not used until then. */
  async #nodes(): Promise<PublicClient[]> {
    const urls = this.#urls();
    await Promise.all(
      urls.map(async (url) => {
        if (this.#checked.has(url)) return;
        const node = createPublicClient({ transport: http(url, { timeout: PATIENCE, retryCount: 0 }) });
        const id = await node.getChainId().catch(() => undefined);
        if (id === CHAIN_ID) this.#checked.set(url, node);
      }),
    );
    return urls.flatMap((url) => this.#checked.get(url) ?? []);
  }

  /** What each node answers, without those that do not. One may be behind the others. */
  async #ask<T>(query: (node: PublicClient) => Promise<T>): Promise<T[]> {
    const nodes = await this.#nodes();
    const answers = await Promise.allSettled(nodes.map((node) => query(node)));
    return answers.flatMap((answer) => (answer.status === 'fulfilled' ? [answer.value] : []));
  }

  async #state(payer: Address): Promise<State | undefined> {
    const states = await this.#ask((node) =>
      Promise.all([
        node.getTransactionCount({ address: payer }),
        node.getBalance({ address: payer }),
        node.getGasPrice(),
      ]),
    );
    // The node that knows of the most is the one to believe.
    const [state] = states.sort(([one], [other]) => other - one);
    if (!state) return undefined;
    const [count, balance, network] = state;
    // Both ways, as a block can be dropped with what was in it. If the only node to answer is behind, payments that are
    // in a block are offered once more, which does nothing: their numbers are used up.
    this.#sql.exec('UPDATE payments SET mined = (nonce < ?) WHERE payer = ?', count, payer);
    return { count, balance, network };
  }

  /** The same for anyone who asks within 10 seconds, unless something was sent since. */
  #recentState(payer: Address) {
    const now = Date.now();
    if (!this.#recent || now - this.#recent.at >= STATE_LASTS) this.#recent = { at: now, state: this.#state(payer) };
    return this.#recent.state;
  }

  #canPay(payer: Address, { balance, network }: { balance: bigint; network: bigint }): boolean {
    const onTheWay = this.#onTheWay(payer).map(({ price, replaced }) => (replaced ? 0n : AMOUNT) + GAS * BigInt(price));
    return balance >= onTheWay.reduce((sum, cost) => sum + cost, AMOUNT + GAS * priceFor(network));
  }

  #sign(account: PrivateKeyAccount, { nonce, address, price, replaced }: Payment): Promise<Hex> {
    return account.signTransaction({
      type: 'legacy',
      chainId: CHAIN_ID,
      nonce,
      to: replaced ? account.address : address,
      value: replaced ? 0n : AMOUNT,
      gas: GAS,
      gasPrice: BigInt(price),
    });
  }

  /** Gives a payment to the nodes, one after the other, until one takes it. */
  async #offer(account: PrivateKeyAccount, payment: Payment, again: boolean): Promise<Outcome> {
    const serializedTransaction = await this.#sign(account, payment);
    const nodes = await this.#nodes();
    this.#recent = undefined;
    // A node that is not there now may have it from before.
    let outcome: Outcome = again && nodes.length < this.#urls().length ? 'unclear' : 'refused';
    for (const node of nodes) {
      try {
        await node.sendRawTransaction({ serializedTransaction });
        return 'sent';
      } catch (error) {
        // Its number is used up: by itself, if it was offered before.
        if (isKnown(error) || ((again || outcome === 'unclear' || outcome === 'rejected') && isPast(error))) {
          return 'sent';
        }
        if (!isAnswer(error)) outcome = 'unclear';
        else if (!isRefusal(error)) outcome = outcome === 'unclear' ? outcome : 'rejected';
        else if (outcome === 'refused' && lacksMoney(error)) outcome = 'no-money';
      }
    }
    return outcome;
  }

  /**
   * Brings the records up to date and offers the oldest payments again that no block has taken, at a higher price once
   * they are stuck. Nothing new may be sent unless they are taken, so a code is returned if one is not.
   */
  async #settle(account: PrivateKeyAccount) {
    const state = await this.#state(account.address);
    if (!state) return 'chain-silent';
    // A payment that a block has lost is on its way again.
    await this.#lookLater(account.address);
    const change = (payment: Payment, to: Partial<Payment>) => {
      this.#change(account.address, payment, to);
    };
    for (const payment of this.#onTheWay(account.address).slice(0, MOST_ON_THE_WAY)) {
      const now = Date.now();
      const price = Number(priceAgain(BigInt(payment.price), state.network, now - payment.at));
      if (price !== payment.price) change(payment, { price, at: now });
      let outcome = await this.#offer(account, payment, true);
      const isHopeless = (outcome === 'refused' || outcome === 'rejected') && now - payment.since >= GIVE_UP;
      if (isHopeless && !payment.replaced) {
        // With the same number, so that a block can take only one of the two, whatever became of the payment.
        const above = Number(priceAbove(BigInt(payment.price), state.network));
        change(payment, { price: above, at: now, replaced: 1 });
        outcome = await this.#offer(account, payment, true);
      }
      change(payment, { failed: outcome === 'sent' ? 0 : 1 });
      if (outcome !== 'sent') return outcome === 'no-money' ? outcome : 'chain-silent';
    }
    return state;
  }

  async #send(account: PrivateKeyAccount, address: Address, visitor: string): Promise<Answer> {
    const payer = account.address;
    const state = await this.#settle(account);
    if (typeof state === 'string') return { code: state };
    const sent = async (payment: Payment): Promise<Answer> => ({
      code: 'sent',
      hash: keccak256(await this.#sign(account, payment)),
    });
    const earlier = this.#paymentTo(payer, address);
    // Of a payment that was replaced it may be open which one a block takes, so there is never another.
    if (earlier) return earlier.replaced ? { code: 'used' } : sent(earlier);
    if (this.#onTheWay(payer).length >= MOST_ON_THE_WAY) return { code: 'chain-silent' };
    if (!this.#canPay(payer, state)) return { code: 'no-money' };

    const { next } = this.#sql
      .exec<{ next: number }>('SELECT ifnull(max(nonce) + 1, 0) AS next FROM payments WHERE payer = ?', payer)
      .one();
    const at = Date.now();
    const payment: Payment = {
      nonce: Math.max(state.count, next),
      address: address.toLowerCase() as Address,
      price: Number(priceFor(state.network)),
      since: at,
      at,
      mined: 0,
      failed: 0,
      replaced: 0,
    };
    // Written down and counted first. Cloudflare holds back what is sent until this is stored.
    const count = this.ctx.storage.transactionSync(() => {
      const add = 'INSERT INTO payments (payer, nonce, address, price, since, at) VALUES (?, ?, ?, ?, ?, ?)';
      this.#sql.exec(add, payer, payment.nonce, payment.address, payment.price, at, at);
      return this.#sql
        .exec<{ id: number }>('INSERT INTO counts (visitor, at) VALUES (?, ?) RETURNING id', visitor, at)
        .one().id;
    });
    await this.#lookLater(payer);

    const outcome = await this.#offer(account, payment, false);
    if (outcome === 'sent') return sent(payment);
    // It may be on its way, so it stays, and is offered again until a block takes it.
    if (outcome === 'unclear' || outcome === 'rejected') {
      this.#change(payer, payment, { failed: 1 });
      return { code: 'chain-silent' };
    }
    // Every node refused it, so surely nothing was sent.
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec('DELETE FROM payments WHERE payer = ? AND nonce = ?', payer, payment.nonce);
      this.#sql.exec('DELETE FROM counts WHERE id = ?', count);
    });
    return { code: outcome === 'no-money' ? outcome : 'chain-silent' };
  }
}
