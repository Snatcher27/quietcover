// The only file that knows the FHEVM plugin's names. Tests import encryption, decryption,
// time travel and the network connection from here.
import type { ContractReturnType } from '@nomicfoundation/hardhat-viem/types';
import { network } from 'hardhat';
import assert from 'node:assert/strict';
import { zeroHash, type Address, type Hex } from 'viem';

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

/** One token, or one dollar of cover, in the token's 6 decimals. */
export const UNIT = 1_000_000n;

/** Deploys the test token, QuietCover on top of it, and a demo price feed. */
export async function deployCover() {
  const token = await viem.deployContract('TestConfidentialToken');
  const cover = await viem.deployContract('QuietCover', [token.address]);
  const feed = await viem.deployContract('DemoPriceFeed', ['Demo USDT/USD']);
  return { token, cover, feed };
}

/** Terms of a round that closes in an hour and expires an hour later. */
export async function roundTerms(source: Address) {
  const now = await chainTime();
  return {
    coin: 'USDT',
    triggerPrice8: 97_000_000n,
    rateBps: 200,
    minAmount: UNIT,
    maxAmount: 10_000n * UNIT,
    maxParticipants: 6,
    cutoff: now + 3600,
    expiry: now + 7200,
    lowFor: 600,
    maxGap: 300,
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

/**
 * The instructions the called contract itself ran in a transaction, not those of contracts it
 * called, with the gas of each storage access. Two equal results took the same path.
 */
export async function ownExecution(hash: Hex): Promise<string[]> {
  const publicClient = await viem.getPublicClient();
  const trace = await publicClient.request<{
    Method: 'debug_traceTransaction';
    Parameters: [Hex];
    ReturnType: { structLogs: { pc: number; op: string; depth: number; gasCost: number }[] };
  }>({ method: 'debug_traceTransaction', params: [hash] });
  return trace.structLogs
    .filter((step) => step.depth === 1)
    .map(({ pc, op, gasCost }) =>
      op === 'SLOAD' || op === 'SSTORE' ? `${String(pc)} ${op} ${String(gasCost)}` : `${String(pc)} ${op}`,
    );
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

/** The latest block's time. */
export async function chainTime(): Promise<number> {
  const publicClient = await viem.getPublicClient();
  return Number((await publicClient.getBlock()).timestamp);
}
