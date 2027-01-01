// How the page reads the chain, and which wallets it knows. Apart from config.ts, as it needs a browser.
import { createConfig, fallback, http, injected } from 'wagmi';

import { GUEST, guestConnector, inUse } from './guest';
import { CHAIN, RPC_URLS } from './network';

/** Some browsers refuse even to look. wagmi's own storage would stop the whole page then. */
const canStore = () => {
  try {
    return Boolean(localStorage);
  } catch {
    return false;
  }
};

export const wagmiConfig = createConfig({
  chains: [CHAIN],
  ...(!canStore() && { storage: null }),
  // Wallets that announce themselves (EIP-6963) are found on their own. This is for older ones.
  connectors: [injected(), guestConnector],
  // Each node gets one try. The first load takes three reads in a row, so a first node that hangs must be given up
  // on soon. The last one has more time, for a slow connection.
  transports: {
    [CHAIN.id]: fallback(
      RPC_URLS.map((url, i) => http(url, { timeout: i < RPC_URLS.length - 1 ? 2_500 : 6_000, retryCount: 0 })),
      { retryCount: 0 },
    ),
  },
});

inUse.is = () => {
  const { connections, current } = wagmiConfig.state;
  return connections.get(current ?? '')?.connector.id === GUEST;
};
