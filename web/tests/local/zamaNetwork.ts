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

interface Relayer {
  encryptValues: (...values: unknown[]) => Promise<unknown>;
}
/** The SDK hides this part of the type. */
interface Mock {
  createRelayer: (...settings: unknown[]) => Relayer;
}

const mock = cleartext();
const { createRelayer } = mock as unknown as Mock;
/** The mock encrypts at once. A test can set `window.sealing` to a promise to wait for first. */
export const relayer: typeof mock = Object.assign({}, mock, {
  createRelayer: (...settings: unknown[]) => {
    const made = createRelayer(...settings);
    const encrypt = made.encryptValues.bind(made);
    made.encryptValues = async (...values) => {
      await (window as { sealing?: Promise<void> }).sealing;
      return encrypt(...values);
    };
    return made;
  },
});
