// The one object that pays guest wallets. All payments go through it, so that they are numbered in order and counted.
// It keeps, for a day, what it sent and a keyed hash of each visitor's IP address.
import { DurableObject } from 'cloudflare:workers';
import { createPublicClient, http, keccak256, toHex, type Address, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';

import { RPC_URLS } from '../src/lib/network';
import {
  AMOUNT,
  DAY,
  GAS,
  isKnown,
  isPast,
  isRefusal,
  lacksMoney,
  limitReached,
  nextLook,
  priceAgain,
  priceFor,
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

type Keys = { account: PrivateKeyAccount; visitors: Uint8Array };
/** A payment. Signing it again gives the same transaction. */
type Payment = { nonce: number; address: Address; price: number; at: number; mined: number };
type Outcome = 'sent' | 'no-money' | 'refused' | 'unclear';

async function hmac(key: Uint8Array, text: string): Promise<Uint8Array> {
  const made = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', made, new TextEncoder().encode(text)));
}

export class GuestPayer extends DurableObject<Env> {
  #keys: Keys | undefined;
  /** The nodes that said, since this object started, that they are on chain 97. */
  readonly #checked = new Map<string, PublicClient>();
  #last: Promise<unknown> = Promise.resolve();
  readonly #sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#sql = ctx.storage.sql;
    this.#sql.exec(`
      CREATE TABLE IF NOT EXISTS counts (id INTEGER PRIMARY KEY, visitor TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS payments (
        payer TEXT NOT NULL, nonce INTEGER NOT NULL, address TEXT NOT NULL, price INTEGER NOT NULL,
        at INTEGER NOT NULL, mined INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (payer, nonce)
      );
    `);
  }

  /** Pays a new address, or says why not. It does not wait for a block: the site watches the balance. */
  async pay(address: Address, ip: string): Promise<Answer> {
    const keys = await this.#getKeys();
    if (!keys) return { code: 'not-ready' };
    const payer = keys.account.address;
    const visitor = await this.#visitor(keys, ip);
    // An address that was paid is answered again without counting.
    const limit = () => (this.#paymentTo(payer, address) ? undefined : this.#limit(visitor));
    const reached = limit();
    if (reached) return { code: reached };

    const held = await this.#read((node) =>
      Promise.all([node.getBalance({ address }), node.getTransactionCount({ address })]),
    );
    if (!held) return { code: 'chain-silent' };
    if (held[0] > 0n) return { code: 'funded' };
    if (held[1] > 0) return { code: 'used' };
    return this.#inTurn(async () => {
      // Others may have been paid while this one waited.
      const late = limit();
      return late ? { code: late } : this.#send(keys.account, address, visitor);
    });
  }

  /** The address that pays, and whether a guest who asks now would be paid. */
  async status(ip: string): Promise<Status> {
    const keys = await this.#getKeys();
    if (!keys) return { address: null, ready: false, code: 'not-ready' };
    const { address } = keys.account;
    let code: Code = this.#limit(await this.#visitor(keys, ip)) ?? 'ready';
    if (code === 'ready') {
      const state = await this.#state(address);
      if (!state) code = 'chain-silent';
      else if (!this.#canPay(address, state)) code = 'no-money';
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
    const turn = this.#last.then(body);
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

  #paymentTo(payer: Address, address: Address): Payment | undefined {
    const query = 'SELECT * FROM payments WHERE payer = ? AND address = ?';
    return this.#sql.exec<Payment>(query, payer, address.toLowerCase()).toArray()[0];
  }

  #onTheWay(payer: Address): Payment[] {
    const query = 'SELECT * FROM payments WHERE payer = ? AND mined = 0 ORDER BY nonce';
    return this.#sql.exec<Payment>(query, payer).toArray();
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

  /** The nodes that are on chain 97. One that does not say so is asked again the next time, and not used until then. */
  async #nodes(): Promise<PublicClient[]> {
    const urls = this.env.RPC_URLS?.split(',') ?? RPC_URLS;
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

  /** The answer of the first node that gives one. */
  async #read<T>(query: (node: PublicClient) => Promise<T>): Promise<T | undefined> {
    for (const node of await this.#nodes()) {
      try {
        return await query(node);
      } catch {
        // The next one may answer.
      }
    }
    return undefined;
  }

  async #state(payer: Address) {
    const state = await this.#read((node) =>
      Promise.all([
        node.getTransactionCount({ address: payer }),
        node.getBalance({ address: payer }),
        node.getGasPrice(),
      ]),
    );
    if (!state) return undefined;
    const [count, balance, network] = state;
    // Every number below the count is in a block. That stays so if a node that is behind says less later.
    this.#sql.exec('UPDATE payments SET mined = 1 WHERE payer = ? AND nonce < ?', payer, count);
    return { count, balance, network };
  }

  #canPay(payer: Address, { balance, network }: { balance: bigint; network: bigint }): boolean {
    const onTheWay = this.#onTheWay(payer).map(({ price }) => AMOUNT + GAS * BigInt(price));
    return balance >= onTheWay.reduce((sum, cost) => sum + cost, AMOUNT + GAS * priceFor(network));
  }

  #sign(account: PrivateKeyAccount, { nonce, address, price }: Payment): Promise<Hex> {
    return account.signTransaction({
      type: 'legacy',
      chainId: CHAIN_ID,
      nonce,
      to: address,
      value: AMOUNT,
      gas: GAS,
      gasPrice: BigInt(price),
    });
  }

  /** Gives a payment to the nodes, one after the other, until one takes it. */
  async #offer(account: PrivateKeyAccount, payment: Payment, again: boolean): Promise<Outcome> {
    const serializedTransaction = await this.#sign(account, payment);
    let outcome: Outcome = 'refused';
    for (const node of await this.#nodes()) {
      try {
        await node.sendRawTransaction({ serializedTransaction });
        return 'sent';
      } catch (error) {
        // Its number is used up: by itself, if it was offered before.
        if (isKnown(error) || ((again || outcome === 'unclear') && isPast(error))) return 'sent';
        if (!isRefusal(error)) outcome = 'unclear';
        else if (outcome === 'refused' && lacksMoney(error)) outcome = 'no-money';
      }
    }
    return outcome;
  }

  /**
   * Brings the records up to date and offers every payment again that no block has taken, at a higher price once it is
   * stuck. Nothing new may be sent unless all of them are taken, so a code is returned if one is not.
   */
  async #settle(account: PrivateKeyAccount) {
    const state = await this.#state(account.address);
    if (!state) return 'chain-silent';
    for (const payment of this.#onTheWay(account.address)) {
      const now = Date.now();
      const price = Number(priceAgain(BigInt(payment.price), state.network, now - payment.at));
      if (price !== payment.price) {
        Object.assign(payment, { price, at: now });
        const query = 'UPDATE payments SET price = ?, at = ? WHERE payer = ? AND nonce = ?';
        this.#sql.exec(query, price, now, account.address, payment.nonce);
      }
      const outcome = await this.#offer(account, payment, true);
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
    if (earlier) return sent(earlier);
    if (!this.#canPay(payer, state)) return { code: 'no-money' };

    const { next } = this.#sql
      .exec<{ next: number }>('SELECT ifnull(max(nonce) + 1, 0) AS next FROM payments WHERE payer = ?', payer)
      .one();
    const at = Date.now();
    const payment: Payment = {
      nonce: Math.max(state.count, next),
      address: address.toLowerCase() as Address,
      price: Number(priceFor(state.network)),
      at,
      mined: 0,
    };
    // Written down and counted first. Cloudflare holds back what is sent until this is stored.
    const count = this.ctx.storage.transactionSync(() => {
      const add = 'INSERT INTO payments (payer, nonce, address, price, at) VALUES (?, ?, ?, ?, ?)';
      this.#sql.exec(add, payer, payment.nonce, payment.address, payment.price, at);
      return this.#sql
        .exec<{ id: number }>('INSERT INTO counts (visitor, at) VALUES (?, ?) RETURNING id', visitor, at)
        .one().id;
    });
    await this.#lookLater(payer);

    const outcome = await this.#offer(account, payment, false);
    if (outcome === 'sent') return sent(payment);
    // It may be on its way, so it stays, and is offered again until a block takes it.
    if (outcome === 'unclear') return { code: 'chain-silent' };
    // Every node refused it, so surely nothing was sent.
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec('DELETE FROM payments WHERE payer = ? AND nonce = ?', payer, payment.nonce);
      this.#sql.exec('DELETE FROM counts WHERE id = ?', count);
    });
    return { code: outcome === 'no-money' ? outcome : 'chain-silent' };
  }
}
