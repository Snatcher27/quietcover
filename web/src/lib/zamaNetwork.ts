// How Zama's SDK reaches this network. Replaced in the browser tests by tests/local/zamaNetwork.ts.
import { bscTestnet } from '@zama-fhe/sdk/chains';
import { web } from '@zama-fhe/sdk/web';

/** Encryption also reads Ethereum Sepolia, whose node is part of this chain's settings. */
export const FHE_CHAIN = bscTestnet;
export const relayer = web();
