import { useId, useRef } from 'react';
import { Link } from 'react-router';
import { useConnect, useConnection, useConnectors, useDisconnect } from 'wagmi';

import { explorerUrl } from '../lib/config';
import { useCopy } from '../lib/useCopy';
import { shortAddress, walletProblem } from '../lib/wallet';
import { Button } from './ui';

/** Wallets that announced themselves, or else whichever one put itself on the page. */
function useWallets() {
  const connectors = useConnectors();
  const announced = connectors.filter(({ id }) => id !== 'injected');
  if (announced.length > 0) return announced;
  return 'ethereum' in window ? connectors.map((connector) => ({ ...connector, name: 'Browser wallet' })) : [];
}

/** `quiet`: something else on the page matters more. */
export function WalletButton({ quiet = false }: { quiet?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  // There can be two of these on a page.
  const title = useId();
  const wallets = useWallets();
  const connectors = useConnectors();
  const { address, isConnected, isReconnecting } = useConnection();
  const account = isConnected ? address : undefined;
  const { mutate: connect, isPending, error, reset } = useConnect();
  const { mutate: disconnect } = useDisconnect();
  const { copied, copy } = useCopy();
  const close = () => dialog.current?.close();

  return (
    <>
      <Button
        quiet={quiet || account !== undefined}
        disabled={isReconnecting}
        aria-haspopup="dialog"
        aria-label={account ? `Your wallet, ${shortAddress(account)}` : undefined}
        onClick={() => {
          reset();
          dialog.current?.showModal();
        }}
      >
        {account ? shortAddress(account) : isReconnecting ? 'Reconnecting' : 'Connect wallet'}
      </Button>

      <dialog ref={dialog} className="dialog" aria-labelledby={title}>
        {account ? (
          <>
            <h2 id={title}>Your wallet</h2>
            <p className="address">{account}</p>
            <p>
              <a href={explorerUrl(account)}>See it on BscScan</a>
            </p>
            <Button
              onClick={() => {
                disconnect();
                close();
              }}
            >
              Disconnect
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
                      const connector = connectors.find((one) => one.uid === uid);
                      if (connector) connect({ connector }, { onSuccess: close });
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
