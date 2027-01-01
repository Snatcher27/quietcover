import { useState } from 'react';

/** While a transaction ends, the last state stays on show: everything is being read again. */
export function useSteady<T>(value: T | undefined, hold: boolean) {
  const [last, setLast] = useState(value);
  if (value !== undefined && value !== last) setLast(value);
  return value ?? (hold ? last : undefined);
}

/**
 * While a transaction is under way, the first answer stays, whatever is read in the meantime: its parts arrive one by one,
 * and mean something only together. Without one under way, it is always the current answer.
 */
export function useFrozen<T>(value: T | undefined, hold: boolean) {
  const [last, setLast] = useState(value);
  const current = hold ? (last ?? value) : value;
  if (current !== last) setLast(current);
  return current;
}
