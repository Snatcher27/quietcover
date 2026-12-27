// The only file that knows the FHEVM plugin's names. Tests import encryption, decryption,
// time travel and the network connection from here.
import type { ContractReturnType } from '@nomicfoundation/hardhat-viem/types';
import { network } from 'hardhat';
import assert from 'node:assert/strict';
import { getAddress, zeroHash, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { zamaFromClient } from '../scripts/zama.ts';

const connection = await network.create();
const { fhevm, networkHelpers } = connection;

export const { viem } = connection;

/** Encrypts a uint64 that only `contract` can use, and only when `user` sends it. */
export async function encrypt64(contract: Address, user: Address, value: bigint): Promise<{ handle: Hex; proof: Hex }> {
  const { externalEuint64, inputProof } = await fhevm.helpers.encryptUint64({
    value,
    contractAddress: contract,
    userAddress: user,
  });
  return { handle: externalEuint64, proof: inputProof };
}

/** Encrypts the two inputs of a join, side and amount, under one shared proof. */
export async function encryptJoin(
  contract: Address,
  user: Address,
  isBuyer: boolean,
  amount: bigint,
): Promise<{ side: Hex; amount: Hex; proof: Hex }> {
  const encrypted = await fhevm.client.encryptValues({
    values: [
      { type: 'bool', value: isBuyer },
      { type: 'uint64', value: amount },
    ],
    contractAddress: contract,
    userAddress: user,
  });
  const [side, encryptedAmount] = encrypted.encryptedValues as readonly Hex[];
  return { side, amount: encryptedAmount, proof: encrypted.inputProof };
}

/** Decrypts a euint64 as `user`, who must have been allowed to read it. */
export async function decrypt64(handle: Hex, contract: Address, user: Address): Promise<bigint> {
  return fhevm.helpers.decryptUint64({ euint64: handle, contractAddress: contract, userAddress: user });
}

/** Publicly decrypts a euint64, which works only if a contract made it publicly decryptable. */
export async function publicDecrypt64(handle: Hex): Promise<bigint> {
  return fhevm.helpers.decryptPublicUint64({ euint64: handle });
}

/** Publicly decrypts an ebool, with what `FHE.checkSignatures` needs to verify it on-chain. */
export async function publicDecryptBool(handle: Hex): Promise<{ value: boolean; cleartexts: Hex; proof: Hex }> {
  const { clearValue, checkSignaturesArgs } = await fhevm.helpers.decryptPublicBoolWithSignatures({ ebool: handle });
  return {
    value: clearValue,
    cleartexts: checkSignaturesArgs.abiEncodedCleartexts,
    proof: checkSignaturesArgs.decryptionProof,
  };
}

/** HCU used by a mined transaction: the total, and the longest dependent chain. */
export async function transactionHCU(hash: Hex): Promise<{ total: number; depth: number }> {
  const { globalHCU, maxHCUDepth } = await fhevm.computeTransactionHCU(hash);
  return { total: globalHCU, depth: maxHCUDepth };
}

export type Cover = ContractReturnType<'QuietCover'>;
export type Token = ContractReturnType<'TestConfidentialToken'>;
export type Harness = ContractReturnType<'QuietCoverHarness'>;
export type Feed = ContractReturnType<'DemoPriceFeed'>;

/** One token, or one dollar of cover, in the token's 6 decimals. */
export const UNIT = 1_000_000n;

/** The scripts' view of Zama, over the mock's client, which has the SDK's actions. */
export const zama = zamaFromClient(fhevm.client, 365);

/** A new account that only the test holds the key of, as the scripts use, with `balance` of the chain's coin. */
export async function newAccount(balance = 100n * 10n ** 18n) {
  const account = privateKeyToAccount(generatePrivateKey());
  await (await viem.getTestClient()).setBalance({ address: account.address, value: balance });
  return account;
}

/** Deploys the test token, QuietCover on top of it, and a demo price feed at $1.00. */
export async function deployCover() {
  const token = await viem.deployContract('TestConfidentialToken');
  const cover = await viem.deployContract('QuietCover', [token.address]);
  const feed = await viem.deployContract('DemoPriceFeed', ['Demo USDT/USD']);
  await feed.write.setPrice([100_000_000n]);
  return { token, cover, feed };
}

/** Terms of a round that closes in an hour and expires an hour later. */
export async function roundTerms(source: Address) {
  const now = await chainTime();
  return {
    coin: 'USDT',
    triggerPrice8: 97_000_000n,
    joinPrice8: 99_000_000n,
    rateBps: 200,
    minAmount: UNIT,
    maxAmount: 10_000n * UNIT,
    maxParticipants: 6,
    cutoff: now + 3600,
    expiry: now + 7200,
    lowFor: 600,
    maxGap: 300,
    closeWhenFull: false,
    sources: [source],
    maxAges: [300],
  };
}

/** Gives `user` test money and lets `cover` pull it, as a joiner does before joining. */
export async function fund(token: Token, cover: Cover, user: Address, amount: bigint): Promise<void> {
  await token.write.mint([user, amount]);
  await token.write.setOperator([cover.address, 2 ** 48 - 1], { account: user });
}

/** Encrypts side and amount as `user` and sends the join. Returns the transaction hash. */
export async function join(cover: Cover, id: bigint, user: Address, isBuyer: boolean, amount: bigint): Promise<Hex> {
  const input = await encryptJoin(cover.address, user, isBuyer, amount);
  return cover.write.join([id, input.side, input.amount, input.proof], { account: user });
}

/** `user`'s own position in a round, decrypted. */
export async function decryptPosition(cover: Cover, id: bigint, user: Address) {
  const [paid, covered, deposit] = await cover.read.getPosition([id, user]);
  return {
    paid: await decrypt64(paid, cover.address, user),
    cover: await decrypt64(covered, cover.address, user),
    deposit: await decrypt64(deposit, cover.address, user),
  };
}

/** Asserts that none of `users` can decrypt any of `handles`, and that none is public. */
export async function assertUnreadable(handles: readonly Hex[], contract: Address, users: Address[]): Promise<void> {
  for (const handle of handles) {
    assert.notEqual(handle, zeroHash);
    for (const user of users) await assert.rejects(decrypt64(handle, contract, user), /not authorized|not allowed/i);
    await assert.rejects(publicDecrypt64(handle), /not allowed for public decryption/i);
  }
}

/** `user`'s own token balance, decrypted. */
export async function tokenBalance(token: Token, user: Address): Promise<bigint> {
  return decrypt64(await token.read.confidentialBalanceOf([user]), token.address, user);
}

/** Every instruction a transaction ran, in all the contracts it reached. */
async function steps(hash: Hex) {
  const publicClient = await viem.getPublicClient();
  const trace = await publicClient.request<{
    Method: 'debug_traceTransaction';
    Parameters: [Hex];
    ReturnType: { structLogs: { pc: number; op: string; depth: number; gasCost: number; stack: string[] }[] };
  }>({ method: 'debug_traceTransaction', params: [hash] });
  return trace.structLogs;
}

/** A word of a trace's stack, with or without its 0x prefix. */
const word = (value: string): Hex => `0x${value.replace(/^0x/, '').padStart(64, '0')}`;

/**
 * For each instruction, the address whose storage it works on: the contract called, except under
 * DELEGATECALL and CALLCODE, which keep the caller's. Contract creation is not followed.
 */
function storageAddresses(to: Address, trace: Awaited<ReturnType<typeof steps>>): Address[] {
  const frames: Address[] = [to];
  return trace.map((step, i) => {
    frames.length = step.depth;
    const current = frames[step.depth - 1];
    const next = trace.at(i + 1);
    if (next && next.depth > step.depth) {
      assert.ok(!step.op.startsWith('CREATE'), 'contract creation is not followed');
      const keeps = step.op === 'DELEGATECALL' || step.op === 'CALLCODE';
      frames.push(keeps ? current : getAddress(`0x${word(step.stack[step.stack.length - 2]).slice(-40)}`));
    }
    return current;
  });
}

async function target(hash: Hex): Promise<Address> {
  const publicClient = await viem.getPublicClient();
  const { to } = await publicClient.getTransaction({ hash });
  assert.ok(to);
  return getAddress(to);
}

/** Every storage write of a transaction, with the contract whose storage it changed. */
export async function storageWrites(hash: Hex): Promise<{ address: Address; slot: Hex; value: Hex }[]> {
  const trace = await steps(hash);
  const addresses = storageAddresses(await target(hash), trace);
  return trace.flatMap((step, i) =>
    step.op === 'SSTORE'
      ? [
          {
            address: addresses[i],
            slot: word(step.stack[step.stack.length - 1]),
            value: word(step.stack[step.stack.length - 2]),
          },
        ]
      : [],
  );
}

/** The mock's contract that keeps every plaintext on-chain, as `contract` is configured to use it. */
export async function plaintextStore(contract: Address): Promise<Address> {
  const publicClient = await viem.getPublicClient();
  const read = async (address: Address, name: string): Promise<Address> => {
    const abi = [
      { type: 'function', name, inputs: [], outputs: [{ type: 'address' }], stateMutability: 'view' },
    ] as const;
    return getAddress(await publicClient.readContract({ address, abi, functionName: name }));
  };
  const { CoprocessorAddress } = await fhevm.getCoprocessorConfig(contract);
  const arithmetic = await read(getAddress(CoprocessorAddress), 'getCleartextArithmeticAddress');
  return read(arithmetic, 'getCleartextDBAddress');
}

/**
 * The instructions the called contract itself ran in a transaction, not those of contracts it
 * called, with the gas of each storage access. Two equal results took the same path.
 */
export async function ownExecution(hash: Hex): Promise<string[]> {
  return (await steps(hash))
    .filter((step) => step.depth === 1)
    .map(({ pc, op, gasCost }) =>
      op === 'SLOAD' || op === 'SSTORE' ? `${String(pc)} ${op} ${String(gasCost)}` : `${String(pc)} ${op}`,
    );
}

/**
 * The local mock stores every plaintext on-chain, and writing a zero there is cheaper than writing
 * anything else. A real chain stores no plaintext. This asserts that two calls of the same contract
 * ran the same instructions in every contract and that `token`'s storage writes cost the same in
 * both, and returns how much more gas the second spent writing the mock's plaintext store.
 */
export async function plaintextStorageGap(first: Hex, second: Hex, token: Address): Promise<number> {
  const [a, b] = [await steps(first), await steps(second)];
  const path = (trace: typeof a) => trace.map(({ pc, op, depth }) => `${String(depth)} ${String(pc)} ${op}`);
  assert.deepEqual(path(b), path(a));

  const to = await target(first);
  const addresses = storageAddresses(to, a);
  assert.deepEqual(storageAddresses(await target(second), b), addresses);
  const writes = (trace: typeof a, contract: Address) =>
    trace.flatMap((step, i) => (step.op === 'SSTORE' && addresses[i] === getAddress(contract) ? [step.gasCost] : []));

  const tokenWrites = writes(a, token);
  assert.ok(tokenWrites.length > 0);
  assert.deepEqual(writes(b, token), tokenWrites);

  const store = await plaintextStore(to);
  const [plainA, plainB] = [writes(a, store), writes(b, store)];
  assert.ok(plainA.length > 0);
  return plainA.reduce((gap, cost, i) => gap + plainB[i] - cost, 0);
}

/** Moves the chain clock forward and mines a block. */
export async function increaseTime(seconds: number): Promise<void> {
  await networkHelpers.time.increase(seconds);
}

/** `user`'s own filled cover, decrypted. `revealMyCover` must have run for them. */
export async function decryptFilledCover(cover: Cover, id: bigint, user: Address): Promise<bigint> {
  return decrypt64(await cover.read.filledCover([id, user]), cover.address, user);
}

/** Publicly decrypts whether a closing round has enough of both sides, with the proof of it. */
export async function decryptEnough(cover: Cover, id: bigint) {
  return publicDecryptBool(await cover.read.enoughHandle([id]));
}

/** Sends `finishClosing` with the decrypted yes/no. Returns the transaction hash. */
export async function finishClosing(cover: Cover, id: bigint): Promise<Hex> {
  const { cleartexts, proof } = await decryptEnough(cover, id);
  return cover.write.finishClosing([id, cleartexts, proof]);
}

/** Makes the next transaction's block carry exactly `timestamp`. */
export async function setNextBlockTime(timestamp: number): Promise<void> {
  await networkHelpers.time.setNextBlockTimestamp(timestamp);
}

/**
 * Mines every transaction that `send` sends into one block, so they share its time, and asserts
 * that each succeeded. `send` must give each its own gas limit.
 */
export async function inOneBlock(send: () => Promise<Hex[]>): Promise<void> {
  const testClient = await viem.getTestClient();
  const publicClient = await viem.getPublicClient();
  await testClient.setAutomine(false);
  try {
    const hashes = await send();
    await testClient.mine({ blocks: 1 });
    for (const hash of hashes) {
      assert.equal((await publicClient.getTransactionReceipt({ hash })).status, 'success');
    }
  } finally {
    await testClient.setAutomine(true);
  }
}

/** The latest block's time. */
export async function chainTime(): Promise<number> {
  const publicClient = await viem.getPublicClient();
  return Number((await publicClient.getBlock()).timestamp);
}

/** Moves one hour on, past the default cutoff, then ends joining in each round and applies the yes/no. */
export async function closeAndFinish(cover: Cover, ...ids: bigint[]): Promise<void> {
  await increaseTime(3600);
  for (const id of ids) {
    await cover.write.closeJoining([id]);
    await finishClosing(cover, id);
  }
}

/**
 * Triggers active rounds with the default timers: low readings of `feed` for `lowFor` seconds, no
 * more than `maxGap` apart.
 */
export async function triggerRounds(cover: Cover, feed: Feed, ids: readonly bigint[]): Promise<void> {
  for (let reading = 0; reading < 4; reading++) {
    if (reading > 0) await increaseTime(250);
    await feed.write.setPrice([90_000_000n]);
    for (const id of ids) await cover.write.observe([id]);
  }
}

/** Sends `collect` as `user` and returns the transaction hash and what `lastPayout` then holds. */
export async function collect(cover: Cover, id: bigint, user: Address): Promise<{ hash: Hex; payout: bigint }> {
  const hash = await cover.write.collect([id], { account: user });
  const payout = await decrypt64(await cover.read.lastPayout([id, user]), cover.address, user);
  return { hash, payout };
}

/** The tokens QuietCover really holds. `reader` must be the harness's owner. */
export async function contractBalance(harness: Harness, token: Token, reader: Address): Promise<bigint> {
  await harness.write.revealBalance();
  return decrypt64(await token.read.confidentialBalanceOf([harness.address]), token.address, reader);
}
