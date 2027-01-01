// The first two transactions of the demo. The others are in useJoin.ts and useDemoAct.ts.
import { demoHelperAbi } from './abi';
import { ADDRESSES, DEMO_HELPER, pairOf } from './config';
import type { Round } from './roundStatus';
import { tokenAbi } from './tokenAbi';
import type { Call } from './transactions';

/** Test money: the same for every choice, and enough for any. */
export function moneyCall(round: Round): Call | null {
  const address = pairOf(round)?.helper ?? DEMO_HELPER;
  return address ? { address, abi: demoHelperAbi, functionName: 'testMoney', args: [round.maxAmount] } : null;
}

/** Lets QuietCover take the payment, for an hour. */
export const operatorCall = (now: number): Call => ({
  address: ADDRESSES.token,
  abi: tokenAbi,
  functionName: 'setOperator',
  args: [ADDRESSES.quietCover, now + 3_600],
});
