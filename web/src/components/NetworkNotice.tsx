import type { Address } from 'viem';
import { useConnection, useSwitchChain } from 'wagmi';

import { CHAIN, RPC_URLS } from '../lib/config';
import { walletProblem } from '../lib/wallet';
import { Button, Notice } from './ui';
import { WalletButton } from './WalletButton';

/** Asks the wallet to change network. `problem` says what to do if it did not. */
export function useSwitchNetwork() {
  const { mutate: switchChain, isPending, error } = useSwitchChain();
  const button = (
    <Button
      busy={isPending}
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
  );
  const problem = error && `${walletProblem(error)} You can also choose BNB Smart Chain testnet in the wallet itself.`;
  return { button, problem };
}

/** Shown only while a connected wallet is on another network. */
export function NetworkNotice() {
  const { chainId, isConnected } = useConnection();
  const { button, problem } = useSwitchNetwork();
  if (!isConnected || chainId === CHAIN.id) return null;

  return (
    <div className="page">
      <Notice title="Your wallet is on a different network" action={button}>
        {problem ??
          'You can look around, but joining, collecting and opening your amounts need BNB Smart Chain testnet.'}
      </Notice>
    </div>
  );
}

/** The connected account, once its wallet is on the right network. */
export function useAccount(): Address | undefined {
  const { address, chainId, isConnected } = useConnection();
  return isConnected && chainId === CHAIN.id ? address : undefined;
}

/** The button that is still missing before there is an account: to connect, or to switch network. */
export function GetAccount() {
  const { isConnected } = useConnection();
  const { button, problem } = useSwitchNetwork();
  if (!isConnected) return <WalletButton />;
  return (
    <>
      {problem && <p role="alert">{problem}</p>}
      {button}
    </>
  );
}
