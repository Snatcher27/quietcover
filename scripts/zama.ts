// Encryption and decryption through Zama's SDK. Everything else only sees `Zama`, so the scripts
// run unchanged on the local chain, whose client has the same actions.
import { bscTestnet, sepolia } from '@fhevm/sdk/chains';
import type { FhevmDecryptClient, FhevmEncryptClient } from '@fhevm/sdk/types';
import { createFhevmClient, setFhevmRuntimeConfig } from '@fhevm/sdk/viem';
import {
  createPublicClient,
  http,
  zeroHash,
  type Address,
  type Hex,
  type PrivateKeyAccount,
  type PublicClient,
} from 'viem';
import { sepolia as ethereumSepolia } from 'viem/chains';

const SEPOLIA_RPC = 'https://ethereum-sepolia-rpc.publicnode.com';

export interface Zama {
  /** The two inputs of a join, side and amount, under one proof that only `user` can send. */
  encryptJoin(
    contract: Address,
    user: Address,
    isBuyer: boolean,
    amount: bigint,
  ): Promise<{ side: Hex; amount: Hex; proof: Hex }>;
  /** A value that `account` was allowed to read. An unset handle is zero. */
  decrypt64(handle: Hex, contract: Address, account: PrivateKeyAccount): Promise<bigint>;
  /** A yes/no that a contract made public, with what `FHE.checkSignatures` needs. */
  publicDecryptBool(handle: Hex): Promise<{ value: boolean; cleartexts: Hex; proof: Hex }>;
}

/** What both the live client and the local mock's client are. */
export type SdkClient = FhevmEncryptClient & FhevmDecryptClient;

/**
 * `permitDays` is how long each decryption permit is valid. A local test chain whose clock has run
 * ahead needs more than the one day a live run does.
 */
export function zamaFromClient(client: SdkClient, permitDays = 1): Zama {
  let keys: ReturnType<SdkClient['generateTransportKeyPair']> | undefined;
  return {
    async encryptJoin(contract, user, isBuyer, amount) {
      const { encryptedValues, inputProof } = await client.encryptValues({
        values: [
          { type: 'bool', value: isBuyer },
          { type: 'uint64', value: amount },
        ],
        contractAddress: contract,
        userAddress: user,
      });
      const [side, encryptedAmount] = encryptedValues as readonly Hex[];
      return { side, amount: encryptedAmount, proof: inputProof };
    },

    async decrypt64(handle, contract, account) {
      if (handle === zeroHash) return 0n;
      keys ??= client.generateTransportKeyPair();
      const transportKeyPair = await keys;
      const signedPermit = await client.signLegacyDecryptionPermit({
        transportKeyPair,
        contractAddresses: [contract],
        // The SDK checks this against the computer's clock. The margin allows for a slow one.
        startTimestamp: Math.floor(Date.now() / 1000) - 60,
        // The SDK takes whole days only.
        durationSeconds: permitDays * 86_400,
        signerAddress: account.address,
        signer: {
          signTypedData: (data: unknown) => account.signTypedData(data as Parameters<typeof account.signTypedData>[0]),
        },
      });
      const [result] = await client.decryptValues({
        encryptedValues: [handle],
        contractAddress: contract,
        transportKeyPair,
        signedPermit,
      });
      return result.value as bigint;
    },

    async publicDecryptBool(handle) {
      const { clearValues, checkSignaturesArgs } = await client.decryptPublicValuesWithSignatures({
        encryptedValues: [handle],
        // The SDK waits an hour by default.
        options: { timeout: 30_000 },
      });
      return {
        value: clearValues[0].value as boolean,
        cleartexts: checkSignaturesArgs.abiEncodedCleartexts,
        proof: checkSignaturesArgs.decryptionProof,
      };
    },
  };
}

/**
 * Zama on BSC testnet. Encrypting also reads Ethereum Sepolia, where the SDK checks the public
 * encryption key it downloads; `SEPOLIA_RPC` chooses the node.
 */
export function bscTestnetZama(publicClient: PublicClient, sepoliaRpc = process.env.SEPOLIA_RPC ?? SEPOLIA_RPC): Zama {
  setFhevmRuntimeConfig({});
  const client = createFhevmClient({
    chain: bscTestnet,
    publicClient,
    options: {
      keyVerification: {
        chain: sepolia,
        client: createPublicClient({ chain: ethereumSepolia, transport: http(sepoliaRpc) }),
      },
    },
  });
  return zamaFromClient(client);
}
