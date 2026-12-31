import type { UseQueryResult } from '@tanstack/react-query';

type Query = Pick<UseQueryResult, 'data' | 'error' | 'errorUpdateCount' | 'isPlaceholderData'>;

/** Whether an answer is missing. Trying again clears the error, but its message must stay until there is an answer. */
export const isFailing = ({ data, error, errorUpdateCount, isPlaceholderData }: Query) =>
  error !== null || (errorUpdateCount > 0 && (data === undefined || isPlaceholderData));
