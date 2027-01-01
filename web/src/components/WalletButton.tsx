import { useId, useRef } from 'react';
import { Link } from 'react-router';
import { useConnect, useConnection, useConnectors, useDisconnect } from 'wagmi';

import { explorerUrl } from '../lib/config';
import { GUEST } from '../lib/guest';
import { useCopy } from '../lib/useCopy';
import { shortAddress, walletProblem } from '../lib/wallet';
import { Button } from './ui';

/** Wallets that announced themselves, or else whichever one put itself on the page. */
function useWallets() {
  const connectors = useConnectors();
  const announced = connectors.filter(({ id }) => id !== 'injected' && id !== GUEST);
  if (announced.length > 0) return announced;
  return 'ethereum' in window
    ? connectors.filter(({ id }) => id !== GUEST).map((connector) => ({ ...connector, name: 'Browser wallet' }))
    : [];
}

/** `quiet`: something else on the page matters more. `label`: to connect a wallet of one's own, also for a guest. */
export function WalletButton({ quiet = false, label }: { quiet?: boolean; label?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  // There can be two of these on a page.
  const title = useId();
  const wallets = useWallets();
  const connectors = useConnectors();
  const { address, connector, isConnected, isReconnecting } = useConnection();
  const isGuest = isConnected && connector?.id === GUEST;
  const account = isConnected && !(isGuest && label) ? address : undefined;
  const name = isGuest ? 'Your guest wallet' : 'Your wallet';
  const { mutate: disconnect } = useDisconnect();
  const {
    mutate: connect,
    isPending,
    error,
    reset,
  } = useConnect({
    mutation: {
      // Otherwise the guest would be back when this one is disconnected. Not in `connect` below: that is not called
      // once this button is gone, and connecting replaces the guest's page.
      onSuccess: () => {
        if (isGuest) disconnect({ connector });
      },
    },
  });
  const { copied, copy } = useCopy();
  const close = () => dialog.current?.close();

  return (
    <>
      <Button
        quiet={quiet || account !== undefined}
        disabled={isReconnecting}
        aria-haspopup="dialog"
        aria-label={account ? `${name}, ${shortAddress(account)}` : undefined}
        onClick={() => {
          reset();
          dialog.current?.showModal();
        }}
      >
        {account
          ? isGuest
            ? 'Guest wallet'
            : shortAddress(account)
          : isReconnecting
            ? 'Reconnecting'
            : (label ?? 'Connect wallet')}
      </Button>

      <dialog ref={dialog} className="dialog" aria-labelledby={title}>
        {account ? (
          <>
            <h2 id={title}>{name}</h2>
            <p className="address">{account}</p>
            {isGuest && (
              <p>
                This browser made it for the demo. Do not send anything to it. If you leave it, you can come back to it
                here.
              </p>
            )}
            <p>
              <a href={explorerUrl(account)}>See it on BscScan</a>
            </p>
            <Button
              onClick={() => {
                disconnect();
                close();
              }}
            >
              {isGuest ? 'Leave the guest wallet' : 'Disconnect'}
            </Button>
          </>
        ) : wallets.length > 0 ? (
          <>
            <h2 id={title}>Connect a wallet</h2>
            <p>This shares your address with the site. It does not move any money.</p>
            <ul className="wallets">
              {wallets.map(({ uid, name, icon }) => (
                <li key={uid}>
                  <Button
                    busy={isPending}
                    onClick={() => {
                      const own = connectors.find((one) => one.uid === uid);
                      if (own) connect({ connector: own }, { onSuccess: close });
                    }}
                  >
                    {icon && <img src={icon} alt="" width="24" height="24" />}
                    {name}
                  </Button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <h2 id={title}>No wallet found in this browser</h2>
            <p>
              To join a round you need a wallet extension, such as <a href="https://metamask.io/download/">MetaMask</a>{' '}
              or <a href="https://rabby.io/">Rabby</a>. Install one, then reload this page.
            </p>
            <p>On a phone, copy this page’s address and open it in the browser inside your wallet app.</p>
            <Button onClick={() => void copy(location.href)}>Copy this page’s address</Button>
            <p role="status">
              {copied === 'yes' && 'Copied. Now paste it in your wallet app’s browser.'}
              {copied === 'failed' && 'Copying did not work here. Copy it from the address bar.'}
            </p>
            <p>
              Without a wallet you can{' '}
              <Link to="/tour" onClick={close}>
                see how it works
              </Link>
              .
            </p>
          </>
        )}
        {/* Kept on the page so that its text is announced when it appears. */}
        <p role="status" className="dialog__status">
          {isPending ? 'Check your wallet to continue.' : error ? `${walletProblem(error)} Nothing was connected.` : ''}
        </p>
        <Button quiet onClick={close}>
          Close
        </Button>
      </dialog>
    </>
  );
}
