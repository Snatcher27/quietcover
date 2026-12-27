// The one value of a round that anyone may open: whether enough people joined on both sides. Brings
// Zama's SDK, so it is loaded only when someone finishes closing a round.
import { ZamaSDK } from '@zama-fhe/sdk';
import type { Hex } from 'viem';

import { zamaConfig } from './zama';

/** The answer in the form in which the contract checks it, with the network's proof. */
export async function openPublicAnswer(handle: Hex): Promise<readonly [answer: Hex, proof: Hex]> {
  const sdk = new ZamaSDK(zamaConfig);
  try {
    const { abiEncodedClearValues, decryptionProof } = await sdk.decryption.decryptPublicValues([handle], {
      timeout: 30_000,
    });
    return [abiEncodedClearValues, decryptionProof];
  } finally {
    sdk.dispose();
  }
}
