import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { Address } from 'viem';

import { useChainNow, type Snapshot } from './contract';
import { pickDemo } from './demo';
import { visitorRound } from './drop';
import { usePositions } from './positions';
import { joinPause } from './roundStatus';
import { isRefusedJoin, useTransactions } from './transactions';
import { useSteady } from './useSteady';

/** A round that was on offer, and why it is not any more. */
export interface Gone {
  round: number;
  why: 'taken' | 'low';
  /** A join of it was sent and refused, which cost the network fee. */
  refused: boolean;
}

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
  // Which round was on offer before. It stays if it can, and if not, the page says why.
  const [seen, setSeen] = useState<{ id: number; joined: boolean } | null>(null);
  const [gone, setGone] = useState<Gone | null>(null);
  const shown = seen?.joined === false ? seen.id : undefined;
  const free = tx.failed === null || tx.failed.certain;
  const demo = positions && pickDemo(snapshot.rounds, positions, now, { wanted, joining, shown, free });
  const current = demo?.round.id;
  const joined = demo?.position !== undefined;
  if (current !== undefined && (seen?.id !== current || seen.joined !== joined)) {
    setSeen({ id: current, joined });
    const before = snapshot.rounds.find((round) => round.id === (seen ? shown : joined ? undefined : wanted));
    const isLow =
      before !== undefined && visitorRound([before], now) !== undefined && joinPause(before, now)?.reason === 'low';
    // Of a round that only the address names, and that took no joins from the start, there is nothing to tell.
    const hasGone = before && before.id !== current && (isLow || seen);
    setGone(hasGone ? { round: before.id, why: isLow ? 'low' : 'taken', refused: isRefusedJoin(tx, before.id) } : null);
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
    /** The round that was on offer until someone else took its last place, or lowered its price. */
    gone,
    /** Another round to do it again with. */
    next: visitorRound(others, now),
  };
}
