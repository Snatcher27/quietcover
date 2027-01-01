// Takes the place of src/lib/network.ts in the build for the join tests (`vite build --mode join`):
// a Hardhat node on this computer, with Zama's own mock of the encryption network. Constants only.
import { defineChain, getContractAddress } from 'viem';

export const RPC_URLS = ['http://127.0.0.1:8546'] as const;
export const LOGS_RPC_URL = RPC_URLS[0];
export const CHAIN = defineChain({
  id: 31337,
  name: 'Local test chain',
  nativeCurrency: { name: 'Test coin', symbol: 'tBNB', decimals: 18 },
  rpcUrls: { default: { http: RPC_URLS } },
  contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' } },
});

/** Hardhat's last account. It is used for nothing else, so its contracts land on known addresses. */
export const DEPLOYER = '0x8626f6940E2eb28930eFb4CeF49B2d1F2C9C1199';
const deployed = (nonce: bigint) => getContractAddress({ from: DEPLOYER, nonce });

/** In the order in which tests/local/chain.ts deploys them. */
export const DEPLOYMENT = {
  underlying: deployed(0n),
  token: deployed(1n),
  quietCover: deployed(2n),
  demoFeed: deployed(3n),
  publicDemoFeed: deployed(4n),
  demoHelper: deployed(5n),
  demoPairs: [{ feed: deployed(6n), helper: deployed(7n) }],
  chainlinkSource: '0x0000000000000000000000000000000000000001',
};

/** The mock counts more gas than the real network does. */
export const GAS = {
  mint: 200_000n,
  approve: 100_000n,
  wrap: 1_500_000n,
  operator: 100_000n,
  join: 6_000_000n,
  close: 15_000_000n,
  finish: 3_000_000n,
  observe: 300_000n,
  settle: 15_000_000n,
  cancel: 200_000n,
  reveal: 2_000_000n,
  collect: 5_000_000n,
  drop: 80_000n,
  money: 1_500_000n,
  start: 3_000_000n,
  check: 300_000n,
  payout: 15_000_000n,
} as const;
export const GAS_PRICE = 100_000_000n;
/** A new Hardhat chain asks for about 2 gwei. */
export const MOST_GAS_PRICE = 10_000_000_000n;

/** The accounts that tests/local/chain.ts takes first. */
export const OWN_WALLETS = [
  '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
  '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC',
] as const;

/** The first buyer of tests/local/chain.ts, in the fourth round of a test. */
export const OWN_EXAMPLE = {
  quietCover: DEPLOYMENT.quietCover,
  round: 3,
  who: OWN_WALLETS[0],
  cover: 500_000_000n,
  deposit: 0n,
  paid: 10_000_000n,
  received: 500_000_000n,
  sealed: {
    paid: `0x${'a1'.repeat(32)}`,
    cover: `0x${'b2'.repeat(32)}`,
    deposit: `0x${'c3'.repeat(32)}`,
    payout: `0x${'d4'.repeat(32)}`,
  },
  lowFor: 90,
  dropped8: 90_000_000n,
  checks: [0, 43, 86, 98],
} as const;
