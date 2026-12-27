// The one network the site runs on. The browser tests build the site with tests/local/network.ts in
// place of this file, so nothing but constants belongs here.
import { bscTestnet } from 'wagmi/chains';

import deployment from '../../../deployments/97.json';

export const CHAIN = bscTestnet;
export const RPC_URLS = ['https://bsc-testnet.bnbchain.org', 'https://bsc-testnet-rpc.publicnode.com'] as const;
/** The one of them that answers questions about past events. */
export const LOGS_RPC_URL = RPC_URLS[1];
export const DEPLOYMENT = deployment;

/**
 * The most gas each transaction may use: at least 1.35 times what was measured on BNB testnet, except for
 * `reveal`, where a node estimated 188,724, and `cancel`, which has not run there yet. The first
 * `drop`, which costs the most, took 45,028. Set here so that a wallet does not estimate it on a node that has
 * not seen the step before, and so that it is the same for a buyer and an investor.
 */
export const GAS = {
  mint: 100_000n,
  approve: 80_000n,
  wrap: 550_000n,
  operator: 80_000n,
  join: 2_000_000n,
  close: 3_100_000n,
  finish: 850_000n,
  observe: 200_000n,
  settle: 2_900_000n,
  cancel: 100_000n,
  reveal: 300_000n,
  collect: 900_000n,
  drop: 80_000n,
} as const;
/** In wei for each unit of gas: 0.1 gwei. The network's own price is used if it is higher. */
export const GAS_PRICE = 100_000_000n;
