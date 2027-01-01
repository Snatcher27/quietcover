// The endpoint that pays a guest wallet's network fees: worker/index.ts. It may be missing, closed or silent.
import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';

import type { Code } from '../../worker/rules';

/** `silent`: no answer, or none that says anything. Something may have been sent all the same. */
export type FeeAnswer = Code | 'silent';

const CODES: Record<Code, true> = {
  sent: true,
  funded: true,
  used: true,
  'limit-visitor': true,
  'limit-today': true,
  'no-money': true,
  'not-ready': true,
  'bad-request': true,
  'chain-silent': true,
  ready: true,
};

async function ask(request: RequestInit): Promise<FeeAnswer> {
  let response: Response;
  let body: string;
  try {
    response = await fetch('/api/guest', { ...request, signal: AbortSignal.timeout(20_000) });
    body = await response.text();
  } catch {
    return 'silent';
  }
  try {
    const { code } = JSON.parse(body) as { code?: string };
    if (code !== undefined && Object.hasOwn(CODES, code)) return code as Code;
  } catch {
    if (response.status >= 500) return 'silent';
  }
  // A host that only has the files of this site.
  return 'not-ready';
}

export const askForFees = (address: Address) => ask({ method: 'POST', body: JSON.stringify({ address }) });
export const askStatus = () => ask({ method: 'GET' });

/** Whether it may be over in a moment, and is worth asking again. */
export const isPassing = (code: FeeAnswer) => code === 'silent' || code === 'chain-silent';

/** Whether a new guest would be paid, or why not. `undefined` until there is an answer. */
export function useGuestStatus(): FeeAnswer | undefined {
  const { data } = useQuery({
    queryKey: ['guest'],
    queryFn: askStatus,
    staleTime: 30_000,
    refetchInterval: ({ state }) => (state.data && isPassing(state.data) ? 10_000 : false),
  });
  return data;
}

/** So often in a row there may be no answer before the page says so. */
const PATIENCE = 3;

/**
 * Asks for the fees of `account` while it `isNeeded`. Asking again for the same address never pays twice, and a payment
 * may arrive after no or an unclear answer. So the page goes by the balance, and not by what this says.
 */
export function useGuestFees(account: Address, isNeeded: boolean) {
  const { data, isFetching, refetch } = useQuery({
    queryKey: ['guest', 'fees', account],
    queryFn: async ({ client, queryKey }) => {
      const code = await askForFees(account);
      const before = client.getQueryData<{ silences: number }>(queryKey)?.silences ?? 0;
      return { code, silences: isPassing(code) ? before + 1 : 0 };
    },
    enabled: isNeeded,
    staleTime: Infinity,
    refetchInterval: ({ state: { data } }) =>
      !data ? false : isPassing(data.code) ? 5_000 : data.code === 'sent' || data.code === 'funded' ? 20_000 : false,
    refetchIntervalInBackground: true,
  });
  const isStuck = data !== undefined && (!isPassing(data.code) || data.silences >= PATIENCE);
  return {
    /** Why no money comes, as far as anyone knows. */
    trouble: isStuck && data.code !== 'sent' && data.code !== 'funded' ? data.code : null,
    /** It has been paid, now or before. */
    isPaid: data?.code === 'sent' || data?.code === 'funded',
    isAsking: isFetching,
    ask: () => void refetch(),
  };
}
