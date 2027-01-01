import type { Address } from 'viem';

import { explorerUrl, sourceUrl } from '../lib/config';

/** Contracts with their source and their page in the block explorer. */
export const Contracts = ({ label, list }: { label: string; list: { name: string; address: Address }[] }) => (
  <ul className="contracts" aria-label={label}>
    {list.map(({ name, address }) => (
      <li key={address}>
        <span>{name}</span>
        <a href={sourceUrl(address)} aria-label={`Verified source of ${name}`}>
          Verified source
        </a>
        <a href={explorerUrl(address)} aria-label={`${name} on BscScan`}>
          BscScan
        </a>
      </li>
    ))}
  </ul>
);
