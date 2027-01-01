import { ADDRESSES } from './config';
import type { Position } from './positions';
import { useOpen } from './useOpen';

/** What a collected position was and brought, once its owner has opened it. */
export function useResult({ paid, cover, deposit, payout }: Position) {
  const opener = useOpen();
  const { opened, open } = opener;
  const [paidValue, coverValue, depositValue] = [opened[paid], opened[cover], opened[deposit]];
  const received = payout ? opened[payout] : undefined;
  const isOpen =
    paidValue !== undefined && coverValue !== undefined && depositValue !== undefined && received !== undefined;
  const handles = [paid, cover, deposit, payout].filter((handle) => handle !== null);
  return {
    opener,
    result: isOpen ? { paid: paidValue, cover: coverValue, deposit: depositValue, received } : undefined,
    openAll: () => open(handles.map((handle) => ({ handle, contract: ADDRESSES.quietCover }))),
  };
}
