import { useState } from 'react';
import type { Address } from 'viem';

import type { Choice } from './choice';

/** A choice made before connecting is kept, but one account's choice is never shown to another. */
export function useChoice(address: Address | undefined, first: Choice) {
  const [choice, setChoice] = useState(first);
  const [owner, setOwner] = useState(address);
  if (address && address !== owner) {
    setOwner(address);
    if (owner) setChoice(first);
  }
  return [choice, setChoice] as const;
}
