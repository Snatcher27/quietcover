import { createPublicClient, getAddress, type Address, type PublicClient } from 'viem';
import { createConfig, fallback, http, injected } from 'wagmi';

import { CHAIN, DEPLOYMENT, LOGS_RPC_URL, RPC_URLS } from './network';

export { CHAIN, GAS, GAS_PRICE, OWN_EXAMPLE, OWN_WALLETS, RPC_URLS } from './network';

export const ADDRESSES = {
  quietCover: DEPLOYMENT.quietCover as Address,
  token: DEPLOYMENT.token as Address,
  underlying: DEPLOYMENT.underlying as Address,
  chainlinkSource: DEPLOYMENT.chainlinkSource as Address,
  demoFeed: DEPLOYMENT.demoFeed as Address,
};

const { publicDemoFeed, demoHelper } = DEPLOYMENT as { publicDemoFeed?: string; demoHelper?: string };
/** The demo price that anyone can lower, written as the contract returns addresses. Not every deployment has it. */
export const PUBLIC_DEMO_FEED = publicDemoFeed === undefined ? undefined : getAddress(publicDemoFeed);

/** Joins several steps of a demo round in one transaction. Not every deployment has it. */
export const DEMO_HELPER = demoHelper === undefined ? undefined : getAddress(demoHelper);

/** Names the Telegram bot that gives tBNB. */
export const FAUCET_BOT = '@bnbchain_official_bot';
export const FAUCET_BOT_URL = 'https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/';
export const FAUCET_URL = 'https://www.bnbchain.org/en/testnet-faucet';

export const explorerUrl = (address: Address) => `https://testnet.bscscan.com/address/${address}`;
export const transactionUrl = (hash: string) => `https://testnet.bscscan.com/tx/${hash}`;
export const sourceUrl = (address: Address) => `https://sourcify.dev/server/repo-ui/97/${address}`;

export const wagmiConfig = createConfig({
  chains: [CHAIN],
  // Wallets that announce themselves (EIP-6963) are found on their own. This is for older ones.
  connectors: [injected()],
  // Each node gets one try. The first load takes three reads in a row, so a first node that hangs must be given up
  // on soon. The last one has more time, for a slow connection.
  transports: {
    [CHAIN.id]: fallback(
      RPC_URLS.map((url, i) => http(url, { timeout: i < RPC_URLS.length - 1 ? 2_500 : 6_000, retryCount: 0 })),
      { retryCount: 0 },
    ),
  },
});

/** For past events only. */
export const logsClient: PublicClient = createPublicClient({
  chain: CHAIN,
  transport: http(LOGS_RPC_URL, { timeout: 10_000, retryCount: 1 }),
});
