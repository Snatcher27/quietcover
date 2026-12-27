// Takes the place of src/lib/zamaNetwork.ts in the build for the join tests. The SDK, its encryption
// call, its permits and its decryption are the real ones. Only the network behind them is Zama's mock.
import { cleartext } from '@zama-fhe/sdk/cleartext';
import { hardhat } from '@zama-fhe/sdk/chains';

import { RPC_URLS } from './network';

/** The gateway that this version of the mock signs for, which is newer than the SDK's own settings. */
export const FHE_CHAIN = {
  ...hardhat,
  network: RPC_URLS[0],
  gatewayChainId: 100_733_346_448_153,
  verifyingContractAddressDecryption: '0xEaaA2FC6BC259dF015Aa7Dc8e59e0B67df622721',
  verifyingContractAddressInputVerification: '0x6189F6c0c3E40B4a3c72ec86262295D78d845297',
} as const;

type Call = (...values: unknown[]) => Promise<unknown>;
type Relayer = Record<'encryptValues' | 'decryptValues' | 'decryptPublicValuesWithSignatures', Call>;
/** The SDK hides this part of the type. */
interface Mock {
  createRelayer: (...settings: unknown[]) => Relayer;
}

const mock = cleartext();
const { createRelayer } = mock as unknown as Mock;
/**
 * The mock answers at once. A test can make it wait: set `window.sealing` to a promise to hold back
 * encryption, `window.opening` for private values, or `window.publicAnswer` for the public yes/no.
 */
const HOLD = {
  encryptValues: 'sealing',
  decryptValues: 'opening',
  decryptPublicValuesWithSignatures: 'publicAnswer',
} as const;
export const relayer: typeof mock = Object.assign({}, mock, {
  createRelayer: (...settings: unknown[]) => {
    const made = createRelayer(...settings);
    for (const [name, hold] of Object.entries(HOLD) as [keyof typeof HOLD, string][]) {
      const call = made[name].bind(made);
      made[name] = async (...values) => {
        await (globalThis as unknown as Record<string, Promise<void> | undefined>)[hold];
        return call(...values);
      };
    }
    return made;
  },
});
