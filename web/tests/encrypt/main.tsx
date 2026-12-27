// A page only for tests/live.spec.ts, never part of the site. It encrypts one join, a side
// and an amount, for the live contract and an address made up on the spot. It sends no transaction.
import { useEncrypt } from '@zama-fhe/react-sdk';
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';

import { ZamaRoot } from '../../src/components/ZamaRoot';
import { Providers } from '../../src/components/Providers';
import { ADDRESSES } from '../../src/lib/config';

const user = privateKeyToAddress(generatePrivateKey());

function Check() {
  const encrypt = useEncrypt();
  const run = async () => {
    const started = performance.now();
    const result = await encrypt.mutateAsync({
      values: [
        { type: 'ebool', value: true },
        { type: 'euint64', value: 1_000_000_000n },
      ],
      contractAddress: ADDRESSES.quietCover,
      userAddress: user,
    });
    return { ...result, seconds: (performance.now() - started) / 1000, isolated: crossOriginIsolated };
  };
  useEffect(() => {
    Object.assign(window, { encryptJoin: run });
  });
  return <p>Ready</p>;
}

createRoot(document.getElementById('root')!).render(
  <Providers>
    <ZamaRoot>
      <Check />
    </ZamaRoot>
  </Providers>,
);
