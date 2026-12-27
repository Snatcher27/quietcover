// Zama's SDK is large, so nothing the rounds list needs may import this file. Wrap a page that
// encrypts or decrypts in `ZamaRoot`, and load that page with `React.lazy`.
import { createConfig } from '@zama-fhe/react-sdk/wagmi';
import { IndexedDBStorage, MemoryStorage } from '@zama-fhe/sdk';

import { wagmiConfig } from './config';
import { FHE_CHAIN, relayer } from './zamaNetwork';

/** The SDK's entries that hold a decryption key or a signed permit. */
const KEPT = /^(keypair:|permits:|permits-index:)/;
const disk = new IndexedDBStorage('CredentialStore');
const memory = new MemoryStorage();
const place = (key: string) => (KEPT.test(key) ? disk : memory);

export const zamaConfig = createConfig({
  chains: [FHE_CHAIN],
  relayers: { [FHE_CHAIN.id]: relayer },
  wagmiConfig,
  // Whole days: the network refuses anything else.
  permitTTL: 1,
  // By default the SDK also writes every amount it opens to the browser's disk, readable by anyone
  // who uses this browser. Here those stay in memory, and are gone when the page closes.
  storage: {
    get: (key) => place(key).get(key),
    set: (key, value) => place(key).set(key, value),
    delete: (key) => place(key).delete(key),
  },
});
