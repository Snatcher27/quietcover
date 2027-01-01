// The one network the site runs on. The browser tests build the site with tests/local/network.ts in
// place of this file, so nothing but constants belongs here.
import type { Address } from 'viem';
import { bscTestnet } from 'wagmi/chains';

import type { OwnExample } from './example';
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
  // Those of contracts/DemoHelper.sol, estimated by a node before it was deployed: all that a visitor gets test money
  // with, then what takes a round out of closing, one check of the price, and whatever may also settle.
  money: 600_000n,
  start: 900_000n,
  check: 150_000n,
  payout: 2_900_000n,
} as const;
/** In wei for each unit of gas: 0.1 gwei. The network's own price is used if it is higher. */
export const GAS_PRICE = 100_000_000n;
/** The most that a guest wallet signs: a tenth more. The whole demo at it still fits what worker/rules.ts pays. */
export const MOST_GAS_PRICE = 110_000_000n;

/**
 * What the owner of one of those wallets sees in one finished round, in the token's smallest units, as we opened it: docs/rehearsal.json.
 * The references are those the contract stores for it, and the checks are the times of the round's `Reading` events, in
 * seconds after the first. Shown on the public view and in the tour, and nowhere if this is `null`.
 */
export const OWN_EXAMPLE: OwnExample | null = {
  quietCover: '0x57456c29F64E28b628460F5bC9815Ba51b2ed102',
  round: 1,
  who: '0x91BCFe1BED3746ec9048b08d8D5A7a9AAe338bd1',
  cover: 500_000_000n,
  deposit: 0n,
  paid: 10_000_000n,
  received: 500_000_000n,
  sealed: {
    paid: '0x18c6c375fbf2b0eec7c01b8111c46cd48509cc5b48ff00000000000000610500',
    cover: '0x49c4f3926baf39a1e9b98a77fac31ceb67b92dc0d1ff00000000000000610500',
    deposit: '0xd725b65edef7f4eb1c49b9f2e9cfc0eae3b7b8712bff00000000000000610500',
    payout: '0xcceb997949313501408387db04071fd92e4175cbcdff00000000000000610500',
  },
  lowFor: 90,
  dropped8: 90_000_000n,
  checks: [0, 43, 86, 98],
};

/**
 * The test wallets that we join rounds with. The contract can be asked about them without searching its log.
 * Strangers are never listed here.
 */
export const OWN_WALLETS: readonly Address[] = [
  '0x4947d416aA1a3F3d1691334597CA19577D988258',
  '0x91BCFe1BED3746ec9048b08d8D5A7a9AAe338bd1',
  '0xb09086AA68b100a02A558600990F738a1C4D676b',
  '0xe2fD5783CF7e377b789D4cd69fA5A0071Ed45487',
  '0xf0249d3C244218CA85118531726ad84fe161C4CE',
  '0xF9f0Ec7f79B99F5a5DEfcC0896101d4F0273bd60',
  '0xFB03292237679725d96029eF48e5067d33c0a586',
  // The wallets that scripts/runner.ts joins with, from GitHub Actions.
  '0xbbDE531dE9a9B60a718375cCa8b3DF15f77eCeFF',
  '0x29E17F5086B4A48EA55bB75f13775e831bfE9b69',
  '0x24870c6808B863c0A6D2225888b053210Bb1D2aA',
  '0x6A693D6829281AC47cc60bCEa344795F06fC9990',
  '0xb7BA07593D8002F1c8efB745FC1905435C2df682',
  '0xe65C67eB63121ba1289546e48a8BD660F8207151',
];
