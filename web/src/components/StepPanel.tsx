import type { ReactNode, RefObject } from 'react';
import type { Address } from 'viem';

import { GAS, GAS_PRICE } from '../lib/config';
import { formatTbnb } from '../lib/format';
import type { Round } from '../lib/roundStatus';
import type { Kind, Transactions } from '../lib/transactions';
import { feesFor, useWalletState } from '../lib/walletState';
import { GetAccount } from './NetworkNotice';
import { FeeNotice } from './TransactionStatus';
import { Button } from './ui';

interface Press {
  account: Address;
  tx: Transactions;
  label: string;
  /** Something is being checked or fetched before the wallet is asked. */
  isWorking: boolean;
  act: () => void;
}

interface Props {
  kind: Kind;
  round: Round;
  title: string;
  heading?: RefObject<HTMLParagraphElement | null>;
  children: ReactNode;
  /** Left out without a wallet: then the panel offers to connect one. */
  press?: Press;
}

/** Something anyone may do for a round: what it is, what it costs, and the button. */
export function StepPanel({ press, ...props }: Props) {
  return press ? (
    <WithButton {...props} press={press} />
  ) : (
    <Panel {...props} gasPrice={GAS_PRICE} action={<GetAccount />} />
  );
}

function Panel({
  kind,
  round,
  title,
  heading,
  children,
  gasPrice,
  action,
}: Omit<Props, 'press'> & { gasPrice: bigint; action: ReactNode }) {
  const id = `${kind}-${String(round.id)}`;
  return (
    <div className="forward" role="group" aria-labelledby={id}>
      <p id={id} className="forward__title" ref={heading} tabIndex={-1}>
        {title}
      </p>
      {children}
      <p className="fine">
        Anyone can do this, also without having joined. The network fee is at most{' '}
        {formatTbnb(feesFor([kind], gasPrice), 'up')} tBNB.
      </p>
      {action}
    </div>
  );
}

function WithButton({ press: { account, tx, label, isWorking, act }, ...props }: Props & { press: Press }) {
  const { state: wallet } = useWalletState(account, props.round.id);
  const gasPrice = wallet?.gasPrice ?? GAS_PRICE;
  const sending = tx.asking !== null || tx.pending !== null;
  const isWaiting = !sending && wallet?.busy === true;
  const action =
    wallet && !sending && wallet.tbnb < GAS[props.kind] * gasPrice ? (
      <FeeNotice wallet={wallet} coming={[props.kind]} />
    ) : (
      <>
        <Button busy={isWorking || sending || isWaiting} onClick={act}>
          {label}
        </Button>
        {isWaiting && <p className="fine">Your wallet still has a transaction waiting to go through.</p>}
      </>
    );
  return <Panel {...props} gasPrice={gasPrice} action={action} />;
}
