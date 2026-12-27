import { ZamaProvider } from '@zama-fhe/react-sdk';
import type { ReactNode } from 'react';

import { zamaConfig } from '../lib/zama';

export function ZamaRoot({ children }: { children: ReactNode }) {
  return <ZamaProvider config={zamaConfig}>{children}</ZamaProvider>;
}
