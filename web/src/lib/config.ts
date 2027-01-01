import { createPublicClient, getAddress, http, type Address, type PublicClient } from 'viem';

import { CHAIN, DEPLOYMENT, LOGS_RPC_URL } from './network';

export { CHAIN, GAS, GAS_PRICE, MOST_GAS_PRICE, OWN_EXAMPLE, OWN_WALLETS, RPC_URLS } from './network';

export const ADDRESSES = {
  quietCover: DEPLOYMENT.quietCover as Address,
  token: DEPLOYMENT.token as Address,
  underlying: DEPLOYMENT.underlying as Address,
  chainlinkSource: DEPLOYMENT.chainlinkSource as Address,
  demoFeed: DEPLOYMENT.demoFeed as Address,
};

/** A demo price that anyone can lower, and what joins several steps of a round on it in one transaction. */
export interface DemoPair {
  feed: Address;
  helper?: Address;
}

const { publicDemoFeed, demoHelper, demoPairs } = DEPLOYMENT as {
  publicDemoFeed?: string;
  demoHelper?: string;
  demoPairs?: { feed: string; helper: string }[];
};
/** The first demo price that anyone can lower, and its helper. Not every deployment has them. */
export const PUBLIC_DEMO_FEED = publicDemoFeed === undefined ? undefined : getAddress(publicDemoFeed);
export const DEMO_HELPER = demoHelper === undefined ? undefined : getAddress(demoHelper);

/** The others, so that not all demo rounds share one price. Not every deployment has any. */
export const MORE_PAIRS = (demoPairs ?? []).map(({ feed, helper }) => ({
  feed: getAddress(feed),
  helper: getAddress(helper),
}));
/** All of them. Addresses are written as the contract returns them. */
export const DEMO_PAIRS: readonly DemoPair[] = [
  ...(PUBLIC_DEMO_FEED ? [{ feed: PUBLIC_DEMO_FEED, helper: DEMO_HELPER }] : []),
  ...MORE_PAIRS,
];

/** The pair that a round is on, by its price source. */
export const pairOf = ({ sources: [source] }: { sources: readonly { address: Address }[] }) =>
  DEMO_PAIRS.find(({ feed }) => feed === source?.address);

/** Names the Telegram bot that gives tBNB. */
export const FAUCET_BOT = '@bnbchain_official_bot';
export const FAUCET_BOT_URL = 'https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/';
export const FAUCET_URL = 'https://www.bnbchain.org/en/testnet-faucet';

export const explorerUrl = (address: Address) => `https://testnet.bscscan.com/address/${address}`;
export const transactionUrl = (hash: string) => `https://testnet.bscscan.com/tx/${hash}`;
export const sourceUrl = (address: Address) => `https://sourcify.dev/server/repo-ui/97/${address}`;

/** For past events only. */
export const logsClient: PublicClient = createPublicClient({
  chain: CHAIN,
  transport: http(LOGS_RPC_URL, { timeout: 10_000, retryCount: 1 }),
});
