import { createConfig, fallback, http, injected } from 'wagmi';
import { bscTestnet } from 'wagmi/chains';
import type { Address } from 'viem';

import deployment from '../../../deployments/97.json';

export const CHAIN = bscTestnet;
export const RPC_URLS = ['https://bsc-testnet.bnbchain.org', 'https://bsc-testnet-rpc.publicnode.com'] as const;

export const ADDRESSES = {
  quietCover: deployment.quietCover as Address,
  token: deployment.token as Address,
  underlying: deployment.underlying as Address,
  chainlinkSource: deployment.chainlinkSource as Address,
  demoFeed: deployment.demoFeed as Address,
};

export const explorerUrl = (address: Address) => `https://testnet.bscscan.com/address/${address}`;
export const sourceUrl = (address: Address) => `https://sourcify.dev/server/repo-ui/97/${address}`;

export const wagmiConfig = createConfig({
  chains: [CHAIN],
  // Wallets that announce themselves (EIP-6963) are found on their own. This is for older ones.
  connectors: [injected()],
  // Each node gets one try: a visitor waits 12 seconds at most before the site says neither answers.
  transports: {
    [CHAIN.id]: fallback(
      RPC_URLS.map((url) => http(url, { timeout: 6_000, retryCount: 0 })),
      { retryCount: 0 },
    ),
  },
});
