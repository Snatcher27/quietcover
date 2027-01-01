// The first two transactions of the demo. The others are in useJoin.ts and useDemoAct.ts.
import { demoHelperAbi } from './abi';
import { ADDRESSES, DEMO_HELPER } from './config';
import type { Round } from './roundStatus';
import { tokenAbi } from './tokenAbi';
import type { Call } from './transactions';

/** Test money: the same for every choice, and enough for any. */
export const moneyCall = ({ maxAmount }: Round): Call | null =>
  DEMO_HELPER ? { address: DEMO_HELPER, abi: demoHelperAbi, functionName: 'testMoney', args: [maxAmount] } : null;

/** Lets QuietCover take the payment, for an hour. */
export const operatorCall = (now: number): Call => ({
  address: ADDRESSES.token,
  abi: tokenAbi,
  functionName: 'setOperator',
  args: [ADDRESSES.quietCover, now + 3_600],
});
