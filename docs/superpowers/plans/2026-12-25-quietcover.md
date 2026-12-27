# QuietCover Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A working, public BNB testnet app where people buy and fund stablecoin depeg cover without revealing their side, their amounts, or any total.

**Architecture:** One `QuietCover` contract runs fixed-term rounds and holds cUSDCMock. An `EncryptedRatio` library does long division under encryption; small price-source contracts share one interface. A React site encrypts and decrypts in the browser through Zama's SDK, and a script sends price readings and moves rounds forward.

**Tech Stack:** Solidity 0.8.27, `@fhevm/solidity` 0.14.9, Hardhat 3 with `@fhevm/hardhat-plugin-v3`, viem, node:test, React, Vite, `@zama-fhe/react-sdk` 3.10, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-25-quietcover-design.md`

## Global Constraints

- Chain 97. RPC `https://bsc-testnet.bnbchain.org`. cUSDCMock `0xbD875FBC6048461f703691793049Da082CeF9e78`, 6 decimals; underlying `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC`.
- Chainlink USDT/USD `0xEca2605f0BCF2BA5966372C99837b1F182d3D620`. Pyth: withdrawn.
- Each transaction stays under 20,000,000 HCU total and 5,000,000 HCU depth.
- Ratio scale is `2^14`. `maxAmount * maxParticipants <= 2^49`. Rate at most 1,000 bps.
- Minimum 3 funded investors and 3 paid buyers. One join per address per round.
- Totals are never made publicly decryptable. The only public decryption is the `enough` yes/no.
- Demo price is labelled "Demo price" everywhere it appears. Site copy is plain English.
- Private keys come from Hardhat's config variables or environment, never from a file in the repo.
- Finish by 12 January 2027.

## Review Focus

1. Wallet has less money than the amount entered: the join succeeds on-chain with nothing paid, and the site says "Nothing was charged and you are not in this round." (Tasks 3, 9)
2. Nobody finishes closing until `lowFor` or less is left before expiry: the round is cancelled and everyone gets back exactly what they paid. (Task 6)
3. Decryption service never answers after cutoff: 7 days after expiry anyone can cancel and all get refunds. (Task 4)
4. User switches wallet or account: the previous account's decrypted amounts disappear at once. (Task 10)
5. Page reloaded, or a signature refused, between approval and join: the site resumes at the correct step and nobody pays twice. (Task 9)

## File Structure

| Path | Responsibility |
|---|---|
| `contracts/QuietCover.sol` | Rounds, joining, closing, triggering, settling, collecting |
| `contracts/EncryptedRatio.sol` | `floor(n * 2^14 / d)` on encrypted numbers |
| `contracts/prices/IPriceSource.sol`, `ChainlinkSource.sol`, `DemoPriceFeed.sol` | One price interface, two sources |
| `contracts/test/TestConfidentialToken.sol`, `RatioHarness.sol` | Tests only |
| `test/helpers.ts` | Encrypt, decrypt, time travel, round setup |
| `test/*.test.ts` | One file per contract area |
| `scripts/deploy.ts`, `keeper.ts`, `rehearsal.ts` | Deploy, move rounds forward, full testnet run |
| `deployments/97.json` | Addresses, read by scripts and site |
| `web/src/lib/` | Chain config, contract calls, step logic, formatting |
| `web/src/pages/` | Rounds, Join, Positions, PublicView |
| `web/tests/` | Browser tests |

---

### Task 1: Project setup and encrypted division

The riskiest calculation goes first.

**Files:** Create the project from `zama-ai/fhevm-hardhat-template` (remove FHECounter), `contracts/EncryptedRatio.sol`, `contracts/test/RatioHarness.sol`, `test/helpers.ts`, `test/ratio.test.ts`, `.gitignore`.

**Interfaces:**
- Produces: `library EncryptedRatio { uint8 constant BITS = 14; function ratio(euint64 n, euint64 d) internal returns (euint64); }`
- Produces in `test/helpers.ts`: `encryptJoin(contract, user, isBuyer: boolean, amount: bigint)` returning `{ side, amount, proof }`; `encrypt64`, `decrypt64(handle, contract, user): Promise<bigint>`, `publicDecryptBool(handle)` returning `{ value, cleartexts, proof }`; `increaseTime(seconds)`. Other tests use only these, so plugin naming lives in one file.

- [ ] **Step 1:** Copy the template, run `git init -b main`, `npm install`, `npm test`. Expected: the template's tests pass. Then remove FHECounter and commit with the spec and plan.
- [ ] **Step 2: Write failing tests** in `test/ratio.test.ts`: decrypted `ratio(n, d)` equals `(n << 14n) / d` for `(1,1)`, `(1,3)`, `(10_020_000_000, 10_000_000_000)`, `(9_020_000_000, 10_000_000_000)`, `(2n**49n, 2n**49n)`, `(0, 5)`, and 20 seeded random pairs with `n < 2d` and `d <= 2^49`.
- [ ] **Step 3:** Run `npx hardhat test test/ratio.test.ts`. Expected: FAIL, contract missing.
- [ ] **Step 4: Implement `ratio`.** Valid only for `n < 2d`:

```solidity
euint64 rem = FHE.shl(n, BITS);
q = FHE.asEuint64(0);
for (uint8 i = BITS + 1; i > 0; i--) {
    uint8 k = i - 1;
    euint64 part = FHE.shl(d, k);
    ebool fits = FHE.ge(rem, part);
    rem = FHE.select(fits, FHE.sub(rem, part), rem);
    q = FHE.or(q, FHE.select(fits, FHE.asEuint64(uint64(1) << k), FHE.asEuint64(0)));
}
```

- [ ] **Step 5:** Run the test. Expected: PASS.
- [ ] **Step 6:** Commit `add encrypted division`.

### Task 2: Prove the risky parts on testnet

A checkpoint before the rest is built. Needs the user's test-only wallet with testnet BNB.

**Files:** Create `scripts/spike.ts`, `docs/measurements.md`; modify `hardhat.config.ts` (network `bscTestnet`, variables `BSC_TESTNET_RPC_URL`, `DEPLOYER_KEY`).

- [ ] **Step 1:** Deploy `RatioHarness` to chain 97, run one division, decrypt it. Expected: equals ordinary division. Record gas and transaction link.
- [ ] **Step 2:** Mint underlying, wrap to cUSDCMock, call `setOperator(address,uint48)`, and confirm a contract can pull an encrypted amount with `confidentialTransferFrom(address,address,euint64)`.
- [ ] **Step 3:** In a throwaway page, encrypt one value and decrypt it through a real browser and the SDK's `web()` transport. Record any required response headers.
- [ ] **Step 4:** Try to compile OpenZeppelin confidential contracts 0.5.3 with `@fhevm/solidity` 0.14.9. If it fails, use only `IERC7984` and write a minimal test token.
- [ ] **Step 5:** Withdrawn (Pyth dropped: its data needs an API key).
- [ ] **Step 6:** If division exceeds a limit, split it into two calls holding `rem` and `q` between them. Write results to `docs/measurements.md`, delete the throwaway page, commit.

### Task 3: Creating and joining rounds

**Files:** Create `contracts/QuietCover.sol`, `contracts/prices/IPriceSource.sol`, `contracts/prices/DemoPriceFeed.sol`, `contracts/test/TestConfidentialToken.sol`; test `test/join.test.ts`.

**Interfaces:**
- Produces: `interface IPriceSource { function read() external view returns (uint256 price8, uint256 updatedAt); function isDemo() external view returns (bool); }`
- Produces: `DemoPriceFeed(string label)`, `setPrice(uint256 price8)` (owner only).
- Produces in `QuietCover`:

```solidity
enum Phase { Joining, Closing, Active, Triggered, Cancelled, Settled }
struct Terms { string coin; uint64 triggerPrice8; uint16 rateBps; uint64 minAmount; uint64 maxAmount;
  uint16 maxParticipants; uint40 cutoff; uint40 expiry; uint32 lowFor; uint32 maxGap;
  IPriceSource[] sources; uint32[] maxAges; }
function createRound(Terms calldata t) external returns (uint256 id);              // owner only
function join(uint256 id, externalEbool isBuyer, externalEuint64 amount, bytes calldata proof) external;
function getRound(uint256 id) external view returns (Terms memory, Phase, uint16 participants, uint40 lowSince, uint40 lastReading, bool triggered);
function getPosition(uint256 id, address who) external view returns (euint64 paid, euint64 cover, euint64 deposit, bool joined, bool collected);
event Joined(uint256 indexed id, address indexed who);
```

- [ ] **Step 1: Write failing tests** (rate 200 bps, minimum 1, maximum 10,000):
  - buyer, 1,000 cover: `paid = 20`, `cover = 1000`, `deposit = 0`; token balance falls by 20.
  - investor, 10,000: `paid = 10000`, `cover = 0`, `deposit = 10000`.
  - premium of 1.000001 cover rounds up to 0.020001.
  - below minimum, above maximum, and `2^64 - 1`: all three values are 0 and the balance is unchanged.
  - insufficient balance: transaction succeeds, all three values are 0.
  - second join, join after cutoff, a full round, missing operator approval: revert.
  - buyer and investor joins emit the same events with the same topic counts, and gas differs by under 1%.
  - an unrelated account, and the contract owner, cannot decrypt a position.
  - `createRound` reverts for a non-owner, `maxAmount * maxParticipants > 2^49`, rate over 1,000, fewer than 6 participants, expiry not after cutoff, no sources, or a minimum whose premium would be zero.
- [ ] **Step 2:** Run `npx hardhat test test/join.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Order inside `join`: range check, `a = select(inRange, amount, 0)`, premium `(a * rateBps + 9999) / 10000`, `request = select(isBuyer, premium, a)`, pull payment, `ok = inRange AND moved == request`, then set cover and deposit from `ok`. Add to encrypted `capital`, `coverAsked`, `premiums`, `buyers`, `investors`. Grant the user access to their own three values only.
- [ ] **Step 4:** Run the test. Expected: PASS. Commit `add rounds and private joining`.

### Task 4: Closing, cancelling and partial fill

**Files:** Modify `contracts/QuietCover.sol`; test `test/close.test.ts`.

**Interfaces:**
- Consumes: `EncryptedRatio.ratio`, Task 3 state.
- Produces: `closeJoining(uint256 id)`; `enoughHandle(uint256 id) returns (bytes32)`; `finishClosing(uint256 id, bytes calldata cleartexts, bytes calldata proof)`; `cancelStuck(uint256 id)`; `revealMyCover(uint256 id)`; `filledCover(uint256 id, address who) returns (euint64)`; event `PhaseChanged(uint256 indexed id, Phase phase)`.

- [ ] **Step 1: Write failing tests:**
  - 3 investors at 10,000 total, buyers asking 1,000 total: becomes Active and fill is 100%.
  - buyers asking 20,000 against 10,000: each buyer's filled cover is half of what they asked.
  - 2 paid buyers plus 1 unfunded buyer: Cancelled.
  - closing before cutoff or twice: revert. A forged or replayed proof from another round: revert.
  - `revealMyCover` before Active: revert. After: buyer reads the filled cover, investor reads 0.
  - `cancelStuck` works only in Joining or Closing, and only from 7 days after expiry.
  - no encrypted total can be publicly decrypted after closing.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.** `closeJoining` computes `enough`, makes only that publicly decryptable, and computes `fill = select(coverAsked > capital, ratio(capital, coverAsked), 2^14)`. `finishClosing` verifies the proof, then computes filled cover and kept premium totals as `(total * fill) >> 14`. Keeping these in separate transactions keeps depth under the limit.
- [ ] **Step 4:** Run. Expected: PASS. Commit `add closing and partial fill`.

### Task 5: Price readings and trigger

**Files:** Modify `contracts/QuietCover.sol`; create `contracts/prices/ChainlinkSource.sol`; test `test/trigger.test.ts`.

**Interfaces:**
- Produces: `observe(uint256 id)`; event `Reading(uint256 indexed id, bool low, uint40 lowSince)`; `ChainlinkSource(address feed)`, an `IPriceSource`.

- [ ] **Step 1: Write failing tests** (trigger 0.95, low for 60 s, maximum gap 30 s):
  - exactly 0.95 counts as low; 0.95000001 does not.
  - low readings every 20 s: Triggered on the first reading at or after 60 s.
  - a reading above the trigger, or a 31 s gap, restarts the timer.
  - two sources with one above the trigger: not low.
  - a stale source, zero or negative price: revert with no state change.
  - reading before Active or at expiry: revert.
  - a round that finishes closing with `lowFor` or less left before expiry is cancelled, so everyone is refunded (changed in Task 6).
  - `ChainlinkSource` scales the feed's price to `price8`.
- [ ] **Step 2:** Run, expect FAIL. **Step 3:** Implement. **Step 4:** Run, expect PASS. Commit `add price trigger`.

### Task 6: Settling and collecting

**Files:** Modify `contracts/QuietCover.sol`; test `test/settle.test.ts`, `test/solvency.test.ts`.

**Interfaces:**
- Produces: `settle(uint256 id)` (Triggered, or Active at or after expiry); `collect(uint256 id)`; `lastPayout(uint256 id, address who) returns (euint64)`; event `Collected(uint256 indexed id, address indexed who)`.

- [ ] **Step 1: Write failing tests**, allowing only downward rounding of at most `paid-or-cover / 2^14 + 1` units per component (an untriggered investor: `deposit / 2^(14+s) + 1`):
  - capital 10,000, cover 1,000, premium 20. Triggered: buyers get 1,000, investors 9,020. Not triggered: buyers 0, investors 10,020 (deposits 5,000, 3,000 and 2,000 receive 5,009.994506, 3,005.996704 and 2,003.997802).
  - buyers asking 20,000: half the premium returns in both outcomes, half the cover when triggered.
  - cancelled: every participant gets exactly `paid`.
  - double collect, collect before settlement, settle early or twice: revert.
  - a position with nothing paid collects 0 without reverting.
  - buyer and investor collects emit the same events and use gas within 1%.
  - two rounds at once: collecting everything from one leaves the other fully payable.
  - solvency: 10 seeded random rounds of 6 to 10 participants, both outcomes; total payouts never exceed total paid.
- [ ] **Step 2:** Run both files in parallel, expect FAIL.
- [ ] **Step 3: Implement.** Triggered: `payRate = ratio(capital + premiumsKept - coverFilled, capital)` and a deposit becomes `deposit * payRate >> 14`. Not triggered: `gain = ratio(premiumsKept << s, capital)`, with `s` the largest such that `rateBps * 2^s <= 10000`, and a deposit becomes `deposit + (deposit * gain >> (14 + s))`. Payout adds `premium * (2^14 - fill) >> 14` and, if triggered, `cover * fill >> 14`. Mark collected before transferring.
- [ ] **Step 4:** Run all contract tests, expect PASS. Commit `add settlement and collection`.
- [ ] **Step 5:** Review the full contract for reentrancy, access grants and missing checks; add a failing test before fixing anything found.

### Task 7: Deploy, keeper and full testnet run

**Files:** Create `scripts/deploy.ts`, `scripts/keeper.ts`, `scripts/rehearsal.ts`, `deployments/97.json`; test `test/keeper.test.ts`.

**Interfaces:**
- Produces: `nextAction(round, now, price): 'close' | 'finish' | 'observe' | 'settle' | null`; `deployments/97.json` as `{ quietCover, demoFeed, chainlinkSource, token, underlying, demoRounds: number[], liveRound: number }`.

- [ ] **Step 1:** Write failing tests for `nextAction` in every phase, before and after cutoff and expiry. Implement. Expect PASS.
- [ ] **Step 2:** Deploy; verify source code publicly; create one live round (Chainlink maximum age from its documented update interval) and one short demo round.
- [ ] **Step 3:** `rehearsal.ts` runs 3 buyers and 3 investors from freshly generated wallets through join, close, price drop, trigger, settle, collect; then a second round without a trigger. Expected: payouts match Task 6's figures.
- [ ] **Step 4:** Record transaction links, gas and timings in `docs/measurements.md`. Commit.

### Task 8: Site foundation and rounds list

Use the frontend-design skill for visual direction before writing UI.

**Files:** Create `web/` (Vite, React, TypeScript), `web/src/lib/{config,contract,format,roundStatus}.ts`, `web/src/pages/Rounds.tsx`; test `web/src/lib/*.test.ts`, `web/tests/rounds.spec.ts`.

**Interfaces:**
- Produces: `useRound(id)`, `useRounds()`, `formatAmount(units: bigint)`, `parseAmount(text): bigint | null`, `statusText(round, now): string`.

- [ ] **Step 1:** Failing unit tests: `parseAmount` accepts `1000` and `0.5`, rejects empty, negative, text and more than 6 decimals; `statusText` covers all six phases.
- [ ] **Step 2:** Implement config with the SDK's `bscTestnet` chain, wallet connection, a network-switch prompt, and the list with terms, time left, price, source health and a "Demo price" badge. The list works without a wallet.
- [ ] **Step 3:** Browser test at 1280 and 390 px wide: list loads, badge shows, no sideways scrolling, a failed RPC shows a retry message. Commit.

### Task 9: Test money and joining

**Files:** Create `web/src/pages/Join.tsx`, `web/src/components/GetTestMoney.tsx`, `web/src/lib/joinSteps.ts`; test `web/src/lib/joinSteps.test.ts`, `web/tests/join.spec.ts`.

**Interfaces:**
- Produces: `joinStep({ connected, chainOk, balanceKnown, hasOperator, joined }): 'connect' | 'switch' | 'fund' | 'approve' | 'join' | 'done'`, derived only from chain and wallet state so a reload resumes correctly.

- [ ] **Step 1:** Failing unit tests for every `joinStep` result.
- [ ] **Step 2:** Implement mint and wrap with buttons 100, 1,000, 10,000; buy or invest; amount; premium and both outcomes shown beforehand; one-hour operator approval; encrypted join.
- [ ] **Step 3:** Copy to include: "Cover may be partly filled if buyers ask for more than the pool holds. Unused premium comes back at the end." Also the not-charged message from Review Focus 1, and: "Your money is locked until this round ends."
- [ ] **Step 4:** Browser tests with a test wallet on a local chain: buy, invest, refused signature, reload after approval, insufficient balance. Commit.

### Task 10: Positions and public view

**Files:** Create `web/src/pages/Positions.tsx`, `web/src/pages/PublicView.tsx`; test `web/tests/positions.spec.ts`.

- [ ] **Step 1:** Failing browser tests: amounts stay hidden until the user chooses to reveal them; collect shows the received amount; switching account clears the revealed amounts immediately; a slow decryption shows progress and a retry.
- [ ] **Step 2:** Implement Positions: reveal, fill result, collect.
- [ ] **Step 3:** Implement Public view: actual on-chain data for a round (addresses, times, encrypted values) beside the connected user's own view. Never simulate the public side.
- [ ] **Step 4:** Check keyboard use, contrast and labels. Run all browser tests, expect PASS. Commit.

### Task 11: Publish and submission pack

Publishing steps need the user's accounts and their go-ahead.

**Files:** Create `README.md`, `LICENSE`, `docs/demo-script.md`, `docs/submission.md`.

- [ ] **Step 1:** README: problem, how it works, who sees what, every remaining limit from the spec, addresses, evidence links, how to run.
- [ ] **Step 2:** Check the repo and its history for secrets. Push to the user's GitHub; host the site.
- [ ] **Step 3:** Run the entire flow on the public site with two fresh wallets, plus the bot, and fix what fails.
- [ ] **Step 4:** Write a demo script under 3 minutes: problem, buy, invest, public view, price drop, trigger, payout. Draft the X post and HackQuest text.
- [ ] **Step 5:** Compare the entry with the current HackQuest rules. The user records or approves the video, publishes the post, and submits.
