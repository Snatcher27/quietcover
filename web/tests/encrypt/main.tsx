// A page only for tests/live.spec.ts, never part of the site. Its wallet is a key made up on the spot
// and kept in memory. It encrypts one join, a side and an amount, for the live contract. It also signs
// a permit and asks Zama's network to open a balance that is not its own. It sends no transaction.
import { useZamaSDK } from '@zama-fhe/react-sdk';
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import type { PublicClient, TypedDataDefinition } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { getPublicClient } from 'wagmi/actions';
import { injected, useConnect, useConnection } from 'wagmi';

import { ZamaRoot } from '../../src/components/ZamaRoot';
import { Providers } from '../../src/components/Providers';
import { ADDRESSES, CHAIN } from '../../src/lib/config';
import { wagmiConfig } from '../../src/lib/wagmi';
import { readAtOrAfter } from '../../src/lib/contract';
import { tokenAbi } from '../../src/lib/tokenAbi';

const key = privateKeyToAccount(generatePrivateKey());

const provider = {
  on: () => undefined,
  removeListener: () => undefined,
  request: async ({ method, params }: { method: string; params?: unknown[] }) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [key.address];
    if (method === 'eth_chainId') return `0x${CHAIN.id.toString(16)}`;
    if (method === 'eth_signTypedData_v4') {
      return key.signTypedData(JSON.parse(params?.[1] as string) as TypedDataDefinition);
    }
    throw Object.assign(new Error(method), { code: 4200 });
  },
};
const connector = injected({ target: { id: 'check', name: 'Check', provider: provider as never } });

/** The names and messages of an error and of all that it wraps. */
function describe(error: unknown): string[] {
  const { name, message, cause } = error as Error;
  return [`${name}: ${message}`, ...(cause ? describe(cause) : [])];
}

function Check() {
  const sdk = useZamaSDK();
  const { address } = useConnection();
  const { mutate: connect } = useConnect();
  useEffect(() => {
    connect({ connector });
  }, [connect]);

  useEffect(() => {
    Object.assign(window, {
      encryptJoin: async () => {
        const started = performance.now();
        const result = await sdk.encrypt({
          values: [
            { type: 'ebool', value: true },
            { type: 'euint64', value: 1_000_000_000n },
          ],
          contractAddress: ADDRESSES.quietCover,
          userAddress: key.address,
        });
        return { ...result, seconds: (performance.now() - started) / 1000, isolated: crossOriginIsolated };
      },
      openAnothers: async () => {
        const client = getPublicClient(wagmiConfig, { chainId: CHAIN.id }) as PublicClient;
        const contract = { address: ADDRESSES.token, abi: tokenAbi } as const;
        const { results } = await readAtOrAfter(
          client,
          [{ ...contract, functionName: 'confidentialBalanceOf', args: [ADDRESSES.quietCover] }],
          0n,
        );
        const contracts = [ADDRESSES.token, ADDRESSES.quietCover];
        await sdk.permits.grantPermit(contracts);
        const signed = await sdk.permits.hasPermit(contracts);
        const input = { encryptedValue: results[0].result!, contractAddress: ADDRESSES.token };
        try {
          const opened = await sdk.decryption.decryptValues([input]);
          return { signed, opened: Object.values(opened).map(String), refusal: [] };
        } catch (error) {
          return { signed, opened: [], refusal: describe(error) };
        }
      },
    });
  });
  return address ? <p>Ready</p> : null;
}

createRoot(document.getElementById('root')!).render(
  <Providers>
    <ZamaRoot>
      <Check />
    </ZamaRoot>
  </Providers>,
);
