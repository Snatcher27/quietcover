import { useConnection, useSwitchChain } from 'wagmi';

import { CHAIN, RPC_URLS } from '../lib/config';
import { walletProblem } from '../lib/wallet';
import { Button, Notice } from './ui';

/** Shown only while a connected wallet is on another network. */
export function NetworkNotice() {
  const { chainId, isConnected } = useConnection();
  const { mutate: switchChain, isPending, error } = useSwitchChain();
  if (!isConnected || chainId === CHAIN.id) return null;

  return (
    <div className="page">
      <Notice
        title="Your wallet is on a different network"
        action={
          <Button
            disabled={isPending}
            onClick={() => {
              switchChain({
                chainId: CHAIN.id,
                // For a wallet that does not know this network yet.
                addEthereumChainParameter: { rpcUrls: [...RPC_URLS] },
              });
            }}
          >
            {isPending ? 'Check your wallet' : 'Switch to BNB testnet'}
          </Button>
        }
      >
        {error
          ? `${walletProblem(error)} You can also choose BNB Smart Chain testnet in the wallet itself.`
          : 'You can look around, but joining a round needs BNB Smart Chain testnet.'}
      </Notice>
    </div>
  );
}
