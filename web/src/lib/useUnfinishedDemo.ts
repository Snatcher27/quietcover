import { useAccount } from '../components/NetworkNotice';
import { DEMO_HELPER } from './config';
import { useRounds } from './contract';
import { unfinishedDemo } from './demo';
import { usePositions } from './positions';
import type { Round } from './roundStatus';

/** The round in which the connected wallet is in the middle of the demo, if any. */
export function useUnfinishedDemo(): Round | undefined {
  const { positions } = usePositions(useAccount());
  const { data } = useRounds();
  return DEMO_HELPER && positions && data ? unfinishedDemo(data.rounds, positions) : undefined;
}
