import { useQuery } from '@tanstack/react-query';

import { ADDRESSES, logsClient } from './config';
import { findJoins } from './findJoins';
import type { Round } from './roundStatus';

/** Who joined a round, and when. While the node leaves some out, this asks again. */
export function useJoins({ id, participants, cutoff, readAt }: Round) {
  return useQuery({
    // A finished search needs no repeating until someone else joins.
    queryKey: ['joins', id, participants],
    queryFn: () =>
      findJoins(logsClient, ADDRESSES.quietCover, { id, count: participants, until: Math.min(cutoff, readAt) }),
    placeholderData: (before, query) => (query?.queryKey[1] === id ? before : undefined),
    staleTime: ({ state }) => (state.data?.complete ? Infinity : 0),
    refetchInterval: ({ state }) => (state.data && !state.data.complete ? 15_000 : false),
    retry: false,
  });
}
