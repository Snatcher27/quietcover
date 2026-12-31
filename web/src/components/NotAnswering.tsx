import type { UseQueryResult } from '@tanstack/react-query';

import type { Snapshot } from '../lib/contract';
import { formatTime } from '../lib/format';
import { isFailing } from '../lib/isFailing';
import { Button, Notice } from './ui';

type Query = Pick<
  UseQueryResult<Snapshot>,
  'data' | 'error' | 'errorUpdateCount' | 'isPlaceholderData' | 'isFetching' | 'refetch'
>;

/** Shown while the rounds cannot be read, with a way to try again. */
export function NotAnswering({ query }: { query: Query }) {
  const { data, isFetching, refetch } = query;
  if (!isFailing(query)) return null;
  return (
    <Notice
      title="BNB testnet is not answering"
      action={
        <Button busy={isFetching} onClick={() => void refetch()}>
          {isFetching ? 'Trying again' : 'Try again'}
        </Button>
      }
    >
      {data
        ? `What you see is from ${formatTime(data.time)} and may have changed.`
        : 'Check your internet connection, then try again.'}
    </Notice>
  );
}
