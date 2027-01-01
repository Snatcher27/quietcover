import { FAUCET_BOT, FAUCET_BOT_URL, FAUCET_URL, transactionUrl } from '../lib/config';
import { formatTbnb } from '../lib/format';
import type { Kind, Transactions } from '../lib/transactions';
import { feesFor, type WalletState } from '../lib/walletState';
import { Button, Notice } from './ui';

const DONE: Record<Kind, string> = {
  mint: 'Your ordinary test USDC has arrived.',
  approve: 'The private token may now take it.',
  wrap: 'Done. That test USDC is now private.',
  operator: 'Permission given. It lasts one hour.',
  join: 'Your join is on the chain.',
  close: 'Done. Joining is closed.',
  finish: 'Done. The contract has the answer.',
  observe: 'Done. The price has been checked.',
  settle: 'Done. The final amounts are worked out.',
  cancel: 'Done. The round is cancelled.',
  reveal: 'Done. Your protection has been worked out, and only you can open it.',
  drop: 'Done. The demo price is low now.',
  collect: 'Collected. The money is in your private balance.',
  money: 'Your test money has arrived.',
  start: 'Done. That step is on the chain.',
  check: 'Done. The price has been checked.',
  payout: 'Done. That step is on the chain.',
};

/**
 * What became of the thing a transaction was for: it is still to do, the chain shows that another transaction
 * did it (`own`: one of this wallet's, as nobody else can), or it cannot be done now.
 */
export type Fate = 'due' | 'done' | 'own' | 'over';

/** How the wallet's current or last transaction is going, in words, with a way out of every trouble. */
export function TransactionStatus({ tx, fate = 'due' }: { tx: Transactions; fate?: Fate }) {
  const { asking, pending, ended, failed, stopWaiting } = tx;
  const reverted = ended?.how === 'reverted';
  const needless = fate === 'done' || fate === 'own';
  return (
    <>
      {/* Kept on the page so that its text is announced when it appears. */}
      <div role="status" className="progress-note">
        {asking && <p>Confirm in your wallet. If it shows nothing, open it and look for a waiting request.</p>}
        {pending && (
          <p>
            Waiting for the network. This usually takes a few seconds.{' '}
            <a href={transactionUrl(pending.hash)}>See the transaction on BscScan</a>
          </p>
        )}
        {ended?.how === 'success' && <p>{DONE[ended.kind]}</p>}
        {ended?.how === 'replaced' && (
          <p>Your wallet replaced that transaction with another. This page shows what the chain says now.</p>
        )}
        {reverted && needless && (
          <p>
            {fate === 'own' ? 'An earlier transaction of yours' : 'Someone else’s transaction'} did this step, so this
            one was not needed. Only the network fee was used.
          </p>
        )}
        {failed?.refused && <p>You said no in your wallet, so nothing was sent. Carry on whenever you like.</p>}
      </div>
      {stopWaiting && (
        <Notice
          title="The network does not know this transaction"
          action={
            <Button quiet onClick={stopWaiting}>
              Stop waiting
            </Button>
          }
        >
          Look for it in your wallet. If it failed or was cancelled there, stop waiting and try again.
        </Notice>
      )}
      {reverted && !needless && (
        <Notice title="The network refused that step">
          {ended.kind === 'join'
            ? 'You are not in this round, and only the network fee was used. Joining may have closed, the last place may have gone, the price may have fallen too low, or your permission may have ended while you were confirming.'
            : `Only the network fee was used. ${fate === 'over' ? 'This step is no longer needed or possible right now.' : 'Try again.'}`}
        </Notice>
      )}
      {failed && !failed.refused && (
        <Notice title={failed.certain ? 'Nothing was sent' : 'It is not clear whether that was sent'}>
          {failed.text}{' '}
          {failed.certain
            ? 'Then try again.'
            : 'Look in your wallet. If it shows a new transaction, wait for it to finish. If not, try again.'}
        </Notice>
      )}
    </>
  );
}

/** Shown when the wallet cannot pay the network fees of the transactions still to come. */
export function FeeNotice({ wallet, coming }: { wallet: WalletState; coming: readonly Kind[] }) {
  const needed = feesFor(coming, wallet.gasPrice);
  if (wallet.tbnb >= needed) return null;
  return (
    <Notice title="You need a little tBNB first">
      Every step costs a small network fee, paid in tBNB. You need about {formatTbnb(needed, 'up')}, and this wallet has{' '}
      {formatTbnb(wallet.tbnb, 'down')}. Send your wallet address to BNB Chain’s Telegram bot,{' '}
      <a href={FAUCET_BOT_URL}>{FAUCET_BOT}</a>, to get some. According to BNB Chain, the bot asks for no BNB on the
      main network. The <a href={FAUCET_URL}>web faucet</a> is a second way, but asks for 0.002 BNB there. This page
      notices when it arrives.
    </Notice>
  );
}
