// The only file that knows the FHEVM plugin's names. Tests import encryption, decryption,
// time travel and the network connection from here.
import { network } from 'hardhat';
import type { Address, Hex } from 'viem';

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

/** Moves the chain clock forward and mines a block. */
export async function increaseTime(seconds: number): Promise<void> {
  await networkHelpers.time.increase(seconds);
}
