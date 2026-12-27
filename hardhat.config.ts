import fhevmPlugin from '@fhevm/hardhat-plugin-v3';
import hardhatToolboxViemPlugin from '@nomicfoundation/hardhat-toolbox-viem';
import { defineConfig } from 'hardhat/config';
import { fileURLToPath } from 'node:url';

// solc comes from npm so that compiling needs no download from binaries.soliditylang.org.
const solcPath = fileURLToPath(import.meta.resolve('solc/soljson.js'));

// Tests use the same optimiser as deployment: without it QuietCover is over the contract size limit.
const compiler = {
  version: '0.8.27',
  path: solcPath,
  settings: {
    optimizer: {
      enabled: true,
      runs: 200,
    },
  },
};

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin, fhevmPlugin],
  solidity: {
    profiles: {
      default: compiler,
      production: compiler,
    },
  },
  networks: {
    hardhatMainnet: {
      type: 'edr-simulated',
      chainType: 'l1',
    },
    localhost: {
      type: 'http',
      chainType: 'l1',
      chainId: 31337,
      url: 'http://127.0.0.1:8545',
    },
    // For source verification only: it holds no accounts, and the scripts do not use it.
    bscTestnet: {
      type: 'http',
      chainType: 'l1',
      chainId: 97,
      url: 'https://bsc-testnet.bnbchain.org',
    },
  },
});
