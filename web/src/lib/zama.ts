// Zama's SDK is large, so nothing the rounds list needs may import this file. Wrap a page that
// encrypts or decrypts in `ZamaRoot`, and load that page with `React.lazy`.
import { createConfig } from '@zama-fhe/react-sdk/wagmi';
import { MemoryStorage } from '@zama-fhe/sdk';

import { wagmiConfig } from './config';
import { FHE_CHAIN, relayer } from './zamaNetwork';

export const zamaConfig = createConfig({
  chains: [FHE_CHAIN],
  relayers: { [FHE_CHAIN.id]: relayer },
  wagmiConfig,
  // Whole days: the network refuses anything else.
  permitTTL: 1,
  // By default the SDK writes three things to the browser's disk as they are: the decryption key, the
  // signed permit, and every amount it opens. Whoever uses this browser within the permit's day could
  // then read the amounts without the wallet. In memory they are gone when the page closes or reloads,
  // and one signature still covers everything opened until then.
  storage: new MemoryStorage(),
});
