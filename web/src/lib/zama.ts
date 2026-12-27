// Zama's SDK is large, so nothing the rounds list needs may import this file. Wrap a page that
// encrypts or decrypts in `ZamaRoot`, and load that page with `React.lazy`.
import { createConfig } from '@zama-fhe/react-sdk/wagmi';
import { bscTestnet } from '@zama-fhe/sdk/chains';
import { web } from '@zama-fhe/sdk/web';

import { wagmiConfig } from './config';

/**
 * Encryption also reads Ethereum Sepolia, where the SDK checks the public key it downloads. That
 * node is part of the SDK's `bscTestnet` chain.
 */
export const zamaConfig = createConfig({
  chains: [bscTestnet],
  relayers: { [bscTestnet.id]: web() },
  wagmiConfig,
  // Whole days: the network refuses anything else.
  permitTTL: 1,
});
