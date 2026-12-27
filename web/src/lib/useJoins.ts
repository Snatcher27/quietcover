import { useQuery } from '@tanstack/react-query';

import { ADDRESSES, logsClient } from './config';
import { findJoins, type Join } from './findJoins';
import { recordedJoins } from './recordedJoins';
import type { Round } from './roundStatus';

/** How long, in milliseconds, the node may take when there is a copy to show instead. */
const PATIENCE = 6_000;

interface Joins {
  joins: readonly Join[];
  complete: boolean;
  /** Whether this is the site's own copy, because the node did not give the list. */
  recorded?: boolean;
}

/** Who joined a round, and when. While the node leaves some out, this asks again. */
export function useJoins({ id, participants, cutoff, readAt }: Round) {
  return useQuery({
    // A finished search needs no repeating until someone else joins.
    queryKey: ['joins', id, participants],
    queryFn: async (): Promise<Joins> => {
      const until = Math.min(cutoff, readAt);
      const search = findJoins(logsClient, ADDRESSES.quietCover, { id, count: participants, until });
      const copy = recordedJoins(id, participants);
      if (!copy) return search;
      const tooLate = new Promise<null>((resolve) => setTimeout(resolve, PATIENCE, null));
      const found = await Promise.race([search, tooLate]).catch(() => null);
      return found?.complete ? found : { joins: copy, complete: true, recorded: true };
    },
    placeholderData: (before, query) => (query?.queryKey[1] === id ? before : undefined),
    staleTime: ({ state }) => (state.data?.complete ? Infinity : 0),
    refetchInterval: ({ state }) => (state.data && !state.data.complete ? 15_000 : false),
    retry: false,
  });
}
