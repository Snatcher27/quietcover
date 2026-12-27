// What the script tests run against: the local chain, with stand-ins for what the scripts find on
// BSC testnet.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEther } from 'viem';

import { createSender } from '../scripts/chain.ts';
import { chainTime, newAccount, viem } from './helpers.js';

export const CHAIN = 31337;

/** Stand-ins for cUSDCMock and the Chainlink feed, a main wallet, and an empty folder. */
export async function localChain() {
  const publicClient = await viem.getPublicClient();
  const underlying = await viem.deployContract('TestUnderlying');
  const token = await viem.deployContract('TestWrapper', [underlying.address]);
  const chainlink = await viem.deployContract('TestChainlinkFeed', [8]);
  await chainlink.write.set([99_920_000n, BigInt(await chainTime())]);
  const folder = mkdtempSync(join(tmpdir(), 'quietcover-'));
  const account = await newAccount();
  const lines: string[] = [];
  const context = (journal: string, cap = parseEther('5'), client = publicClient) => {
    const log = (line: string) => void lines.push(line);
    const sender = createSender({
      publicClient: client,
      chainId: CHAIN,
      cap,
      journalPath: join(folder, journal),
      log,
    });
    return { account, publicClient: client, sender, log };
  };
  const options = {
    path: join(folder, 'deployment.json'),
    token: token.address,
    underlying: underlying.address,
    chainlinkFeed: chainlink.address,
  };
  return { token, underlying, chainlink, folder, account, lines, context, options };
}
