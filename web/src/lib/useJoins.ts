import { useQuery } from '@tanstack/react-query';

import { ADDRESSES, logsClient } from './config';
import { isVisitorRound } from './drop';
import { findJoins } from './findJoins';
import { NOT_RECORDED_FROM, recordedJoins } from './recordedJoins';
import type { Round } from './roundStatus';

/** In seconds, as in scripts/visitor.ts: how long before its cutoff a visitor round was created. */
const VISITOR_JOINING = 5 * 86_400;

/**
 * Who joined a round, and when. A search that did not find everyone is not repeated by itself: `refetch`
 * goes on from where it ended.
 */
export function useJoins(round: Round) {
  const { id, participants, cutoff, readAt } = round;
  return useQuery({
    // A finished search needs no repeating until someone else joins.
    queryKey: ['joins', id, participants],
    queryFn: () =>
      findJoins(logsClient, ADDRESSES.quietCover, {
        id,
        count: participants,
        until: Math.min(cutoff, readAt),
        known: recordedJoins(id),
        from: NOT_RECORDED_FROM,
        began: isVisitorRound(round) ? cutoff - VISITOR_JOINING : undefined,
      }),
    placeholderData: (before, query) => (query?.queryKey[1] === id ? before : undefined),
    staleTime: Infinity,
    retry: false,
  });
}
