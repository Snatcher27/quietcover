import { describe, expect, it } from 'vitest';

import { joinStep, type JoinState } from './joinSteps';

const ready: JoinState = { connected: true, chainOk: true, balanceKnown: true, hasOperator: true, joined: false };

describe('joinStep', () => {
  it.each([
    ['connect', { connected: false }],
    ['switch', { chainOk: false }],
    ['fund', { balanceKnown: false }],
    ['approve', { hasOperator: false }],
    ['join', {}],
    ['done', { joined: true }],
  ] as const)('is %s with %o', (step, change) => {
    expect(joinStep({ ...ready, ...change })).toBe(step);
  });

  it('asks for the earliest missing thing, in every combination', () => {
    const yesNo = [false, true];
    for (const connected of yesNo)
      for (const chainOk of yesNo)
        for (const balanceKnown of yesNo)
          for (const hasOperator of yesNo)
            for (const joined of yesNo) {
              const step = joinStep({ connected, chainOk, balanceKnown, hasOperator, joined });
              if (!connected) expect(step).toBe('connect');
              else if (!chainOk) expect(step).toBe('switch');
              // Never a step that could pay, whatever else is missing.
              else if (joined) expect(step).toBe('done');
              else if (!balanceKnown) expect(step).toBe('fund');
              else expect(step).toBe(hasOperator ? 'join' : 'approve');
            }
  });
});
