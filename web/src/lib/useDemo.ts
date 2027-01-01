import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { Address } from 'viem';

import { useChainNow, type Snapshot } from './contract';
import { pickDemo } from './demo';
import { visitorRound } from './drop';
import { usePositions } from './positions';
import { useTransactions } from './transactions';
import { useSteady } from './useSteady';

/** The round in which `account` does the demo, by the page's address and the chain, and what it is doing there. */
export function useDemo(account: Address, snapshot: Snapshot) {
  const now = useChainNow(snapshot.offset);
  const navigate = useNavigate();
  const { id = '' } = useParams();
  const wanted = /^\d{1,9}$/.test(id) ? Number(id) : undefined;
  const tx = useTransactions(account);
  const query = usePositions(account);
  // Also while it is not clear whether something was sent: the step counts what went wrong, and must stay.
  const positions = useSteady(query.positions, tx.pending !== null || tx.asking !== null || tx.failed !== null);

  const isJoining = tx.subject?.kind === 'join' && !tx.failed && (tx.ended?.how ?? 'success') === 'success';
  const joining = isJoining ? tx.subject?.round : undefined;
  const demo = positions && pickDemo(snapshot.rounds, positions, now, { wanted, joining });
  const current = demo?.round.id;

  // Which round was on offer before, to say so if it went to someone else.
  const [seen, setSeen] = useState<{ id: number; joined: boolean } | null>(null);
  const [gone, setGone] = useState<number | null>(null);
  const joined = demo?.position !== undefined;
  if (current !== undefined && (seen?.id !== current || seen.joined !== joined)) {
    setSeen({ id: current, joined });
    setGone(seen && !seen.joined && seen.id !== current ? seen.id : null);
  }
  useEffect(() => {
    if (wanted !== undefined && current !== undefined && wanted !== current) {
      void navigate(`/try/${String(current)}`, { replace: true });
    }
  }, [wanted, current, navigate]);

  const others = snapshot.rounds.filter((round) => round.id !== current);
  return {
    now,
    tx,
    query,
    positions,
    demo,
    /** The round that was on offer until someone else took its last place. */
    gone,
    /** Another round to do it again with. */
    next: visitorRound(others, now),
  };
}
