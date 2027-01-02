# QuietCover: design

How QuietCover works, why it was built this way, what it does not protect against, and what was checked.

## Intent

Buying cover against a stablecoin losing its peg tells everyone how much you hold and
what you are afraid of. QuietCover lets people buy and sell that cover with every
individual amount encrypted, while the contract still guarantees each policy can be paid.

## Goals

- One complete flow on BNB Smart Chain testnet (chain 97): fund, buy, trigger, claim, withdraw.
- Encryption that is necessary: the solvency check runs on amounts nobody can read.
- A public website a stranger can use without help.

## Non-goals

Mainnet, real money, secondary trading of policies, governance, a project token,
changing prices, early withdrawal, hiding wallet addresses.

## Ruled out

- Demo steps faked in the interface. A simulated price is allowed only when labelled.
- Claiming more privacy than exists.
- Many half-working features.

## Approaches considered

| Way | Trade-off |
|---|---|
| **A. Fixed-term rounds (picked)** | Everyone joins before a cutoff and settles once. Simple, fair sharing; money is locked for the term. |
| B. Always-open pool | Join or leave any time. Needs a fresh encrypted share price at every action, and each change leaks information about whoever just acted. |
| C. Matched buyer/seller orders | Users set their own rate. Needs many users before anyone finds a match. |

## How it works

A **round** has public, fixed terms: insured coin, settlement token (cUSDCMock), trigger price, join
price, premium rate, minimum and maximum amounts, participant limit, cutoff, expiry, how long the price must stay low,
price sources, and whether joining may close once the round is full. The insured coin is never the settlement token.

1. **Join.** Until cutoff, each address joins once with an encrypted side (buy cover or provide capital) and an
   encrypted amount. Both sides use the same transaction, so an observer cannot tell a buyer from an investor.
   Buyers pay premium = cover x rate, rounded up. Out-of-range amounts or failed payments become zero.
   Nobody can join while any price source is at or below the **join price**, which is at least the trigger price
   ($0.99 against $0.97 in our rounds), or while any source is stale or invalid. Once the price recovers, people can
   join again. One low source is enough to refuse, although a trigger needs all of them: a refused join costs nobody
   money, and a buyer who joins once a depeg has begun takes it from investors who cannot leave. The check uses only
   public prices, comes before anything encrypted, and is the same for both sides.
2. **Closing.** From the cutoff, anyone can close joining. In a round whose terms say so (`closeWhenFull`), anyone can
   also close it as soon as every place is taken. The expiry does not move, so cover then starts earlier and lasts
   longer. Whoever joins such a round accepts that cover may start at any time from then on, for the same premium. Our
   demo rounds are of this kind, so that a visitor who takes the last place can go on at once; Chainlink rounds are
   not. Computed once, under encryption:
   - Are there at least 3 funded investors and 3 paid buyers? Only this yes/no is made public. If no, the round
     is cancelled and everyone takes back what they paid.
   - If cover asked exceeds capital, every buyer is filled in the same proportion and the unused premium is
     returned at the end. Nobody is turned away for lack of capital, and joining order does not affect the fill.
     Timing used to favour late buyers, who could wait for bad news until the cutoff; the join price now limits that.
   Buyers can then privately see how much cover they got.
   If this step is not finished while more than the required low time is left before expiry, the round is
   cancelled and everyone takes back what they paid, so nobody pays for cover that could no longer trigger.
   If the yes/no result never arrives, anyone can cancel the round 7 days after expiry and all get refunds.
3. **Active.** Anyone can call `observe()`. A reading counts as low only if every price source is fresh and at or
   below the trigger. The first low reading starts a timer. A fresh reading above the trigger, or a gap between
   readings longer than allowed, restarts it. Low for the full required time triggers the round. Our script sends
   readings, and so can anyone.
4. **Settle.** On trigger or expiry, the contract computes the investors' payout rate under encryption. No total is
   ever published.
5. **Collect.** Everyone uses the same `collect()` and receives one encrypted payment: cover, returned premium,
   investment proceeds, or zero.

Example: capital 10,000, rate 2%, cover 1,000, premium 20. Triggered: buyer gets 1,000, investors share 9,020.
Not triggered: investors share 10,020, less rounding: deposits of 5,000, 3,000 and 2,000 receive 5,009.994506,
3,005.996704 and 2,003.997802. If buyers ask for 20,000 in total, each gets half the cover and half the premium back.

**Dividing by a hidden number.** FHEVM only divides by public numbers. QuietCover does long division under
encryption: about 15 rounds of shift, compare, subtract and select, giving a ratio precise to 1/16,384. Amounts and
participant count are bounded so everything fits in 64 bits. There is one division per round, and it depends on
the public outcome:

- **Triggered:** the ratio is what each unit of capital becomes.
- **Not triggered:** investors keep their deposits, so only the gain (premiums kept over capital) is divided. The
  premiums are first shifted up by `s` bits, the largest with rate x 2^s at most 10,000 (3 bits at a 10% rate, 5
  at 2%, 13 at 0.01%), which keeps `s` more bits of precision. `s` comes from the public rate alone.

Results round down, so the contract stays solvent, and the leftover stays in the contract. Each division or product
that is rounded costs up to 1/16,384 of the deposit, premium or cover that the payment is worked out from, not of
the payment itself. So a payout much smaller than the deposit can lose a larger share of itself (for example about
0.2% in a fully used, triggered pool at a 2% rate). If all cover asked is filled and the round is not triggered, an
investor loses less than 1/2^(14+s) of the deposit (1/524,288 at 2%) and one smallest unit. If cover is only partly
filled, the share filled is itself rounded down, so buyers get slightly less cover and slightly more of their premium
back, and investors earn slightly less premium. A pool used so little that the premiums kept are below 1/2^(14+s) of
the capital earns nothing.

The heaviest transaction in total is closing, with 7.88M of the 20M computation units allowed per transaction, and
the heaviest in sequence is settling a triggered round, with 3.64M of the 5M allowed. Both were counted by the local
FHEVM mock in the contract tests. Both limits were read from the live contract on chain 97, where joining, closing,
finishing, settling and collecting have all run (see `docs/measurements.md`).

## Rules that must always hold

- Total filled cover never exceeds total capital.
- Payouts never exceed what the contract holds for that round; rounds cannot use each other's money.
- Nobody collects twice.
- Range is checked before multiplication, so an oversized encrypted input cannot wrap around.
- Amounts credited are what the token reports as moved, not what was requested.
- No admin can change a live round, move funds, or decrypt a user's amounts.

## Who sees what

| | Public | The participant | Other participants |
|---|---|---|---|
| Address, timing, round terms, final outcome | Yes | Yes | Yes |
| Buyer or investor | No | Own only | No |
| Amount, premium, fill, payout | No | Own only | No |
| Round totals | Never opened | Never opened, but their own result can allow an estimate | As the participant |
| Enough participants on both sides | Yes/no only | Same | Same |

### Weaknesses found in an early design, and the fix

| Weakness | Fix |
|---|---|
| Buying was visibly buying | Side is encrypted; one join and one collect transaction for everyone |
| Totals published at settlement | Encrypted long division; totals are never decrypted |
| Rejections let someone probe the pool | No rejections; proportional fill, one entry per address, result only once joining has closed |
| Buyers could wait until the last second and buy after a depeg had begun | Nobody can join at or below the join price |
| Unfunded buyers counted toward the minimum | Count is encrypted and includes only paid positions |
| One price source decides everything | A round can name up to 3 sources, which must all agree and be fresh. The live round uses Chainlink alone: Pyth was dropped because its data now needs an API key |
| Two low readings could hide a recovery between them | Maximum gap between readings, which anyone may send |
| Wrapping exposes an exact amount | Site offers fixed sizes (100, 1,000, 10,000) so wraps look alike |

### Limits that remain

- Wallet addresses are visible: the public sees that an address joined, not why or with how much.
- An investor's own return gives them a precise ratio. If the round is not triggered it is the premiums kept over the
  capital, to about 1/2^(14+s). If it is triggered it is the premiums kept less the cover filled, over the capital, to
  about 1/2^14. When amounts are round numbers, that alone can be enough to work out likely totals. A partly filled
  buyer learns the share filled. Someone controlling every other address could estimate the last person's amount.
- Address minimums do not prove different people.
- Someone who controls all other wallets of a round can set them to 2 buyers and 3 investors. The public yes/no then
  says whether the last wallet is a paying buyer.
- **Not collecting can show a side.** In a round without a payout where all cover was filled, buyers are owed exactly
  nothing, so a wallet that never collects is probably a buyer. Everyone should collect, even to receive zero.
- A fall that starts less than the required low time before the end of cover (6 hours in the Chainlink rounds) can
  never pay.
- The owner picks the price sources of every new round, and sets the price of `DemoPriceFeed` outright. It cannot
  change a round that exists, but whoever joins one has to check its sources.
- Money is locked until settlement. The first Chainlink round runs 7 days from opening to the end of cover. A further
  Chainlink round runs as long as it is opened for. In a visitor round cover ends a day after the 5 days of joining, so
  someone who joins on the first day and never lowers the price waits 6 days for their money.
- Requiring several sources to agree reduces false payouts, but a broken source can block a real one. The site
  shows source health.
- The live round relies on one source, Chainlink: a wrong price there can trigger or block its payout.
- **Everyone can tell a guest wallet, and that it bought.** One public address pays the fees of all guest wallets, and
  the guest demo only buys. How much stays sealed, though many guests may leave the amount at the 1,000 it starts with.
  This does not hold for a wallet of one's own.
- Strangers can trigger demo rounds: one `drop()` lowers the price for every active round on that `PublicDemoFeed`,
  including rounds someone else joined to see run to expiry. They cannot trigger the Chainlink round, or rounds on the
  owner's `DemoPriceFeed`. While a drop lasts, nobody can join a round on the same feed. With one feed, one visitor's
  drop keeps all others from joining for 10 minutes. With further copies of it, new demo rounds are spread over them,
  and the site sends a visitor to a round whose price is up. By dropping the prices again and again, a transaction for
  each, a stranger can still keep people out of demo rounds for 10 of every 12 minutes.
- The 6 pre-joined wallets of a visitor round are ours, so the round shows how the product works, not that
  strangers are in it.
- **We can work out what a lone visitor did.** We know our six amounts and read our own returns, and the visitor is
  the only unknown. In a simulation of 200,000 rounds for each case, with a payout or without one:

  | Visitor | We are certain of the side | We know the amount to within (median, at most) |
  |---|---|---|
  | buys 100 to 10,000 of cover | always | 3 tokens, 3 tokens |
  | invests 100 to 10,000 | always | 14 tokens, 240 tokens |

  A visitor who invests only 10 tokens can be taken for a buyer in up to 2% of rounds. Amounts of a few tokens hide the
  side better: at 1 token, buying or investing, we are certain of it in 75% of rounds with a payout and 49% without; for
  an investment of 5, in 99% and 87%. The figures come from `premium = cover x 2%`, the contract's rounding and our
  ranges. Nobody outside the round learns this, except that a guest bought: all 7 places are taken, so no stranger has a return to read. They see
  the address, the times, and the public amounts the visitor made private or turned back, which bound the amount (the
  site offers 100, 1,000 and 10,000).
- **In a larger round a stranger can learn much about one other.** Where our six are in a round with 20 places, as in
  our Chainlink rounds, a stranger who also joins and reads their own return learns the ratio of all cover asked to
  all capital. If only one other person joined, they can often tell that this person bought cover, and roughly how
  much, more surely the larger the amount. This comes from there being few participants, not from broken encryption.
  In our simulation of a round with a payout, with one stranger investing:

  | Other person's cover | Certain they bought | Over 90% sure they bought |
  |---|---|---|
  | 1,000 | 0% of rounds | 11% of rounds |
  | 2,000 | 0% | 17% |
  | 5,000 | 11% | 64% |
  | 10,000 | 81% | 100% |

  At 5,000 the stranger places the amount within about 1,400 to 8,600 (90% range). With more people whose amounts the
  stranger does not know, being over 90% sure at 10,000 falls to 12% of rounds with 2 of them and under 1% with 5.
  These figures with unknown others cover only rounds where all cover was filled. A larger investment is harder to
  place than the same amount of cover: over 90% sure in 33% of rounds at 5,000 and 48% at 10,000. A small one is not:
  21% at 1,000, against 11% for cover.
  <br>Simulation assumptions: a 2% rate with the contract's rounding; our amounts even over their ranges; the stranger
  knows the ranges and their own entries; "over 90% sure" supposes that beforehand buying and investing, and every
  amount from 1 to 10,000, seem equally likely to them; other people are as likely to buy as to invest, any amount up
  to 10,000.
- A buyer need not own the insured coin.
- **The join price stops only what the price already shows.** News known before the price moves still favours a buyer
  who waits, and so does a price just above the join price. A source that publishes rarely makes this worse:
  Chainlink's testnet feed publishes about once a day, so for up to 26 hours people can join on a price from before a
  depeg. Short joining times and sources that publish often would limit it.
- A stale or broken source stops joining as well as readings.
- In a round that may close when full, cover can last longer than the time from cutoff to expiry, by up to the whole
  joining time, and investors earn no more for it. Wallets that pay nothing also take places, so someone with enough of
  them can fill such a round for the network fees and start its cover early. When one place is free, as in a visitor
  round, a single unpaid wallet is enough, and it shuts out the visitor the place was meant for. We keep 6 such rounds
  open and replace a full one when our script next runs, which may be hours later. It opens at most 24 in any 24 hours,
  and none once its spending cap or the wallet runs short. Unpaid joins can therefore leave hours without a free place:
  after 24 rounds the script opens nothing until the oldest of them is a day old. If fewer than 3 on either side have paid,
  filling the round gets it cancelled at once, with refunds. Rounds without that term always start their cover after the
  cutoff.

## Parts

**Contracts** (Solidity 0.8.27, `@fhevm/solidity` 0.14.9, Hardhat 3, from Zama's template)
- `QuietCover`: rounds, funding, buying, settlement, collection.
- `DemoPriceFeed`: a price its owner sets, read the same way as the other sources and named as a demo on-chain.
- `PublicDemoFeed`: the demo price anyone can lower for a short time (see Price sources).
- `DemoHelper`: joins several steps of a demo round in one transaction (see Price sources).
- Local test token for tests only.

**Guest endpoint** (`web/worker`, a Cloudflare Worker with one Durable Object): pays a guest wallet's network fees. See
[Guest mode](#guest-mode).

**Website** (React, Vite, `@zama-fhe/react-sdk` 3.10)
- *Rounds*: open rounds, terms, status, real or demo price badge.
- *Join*: choose buy or invest, amount, premium preview, both possible outcomes, and a clear warning that cover
  may be partly filled.
- *My positions*: decrypt own amounts, collect.
- *Public view*: the same round as an outsider sees it, beside your own view. The main demo screen.
- Get test money and wrap it, without leaving the site.
- Every wait and failure has a plain message: wrong network, rejected signature, decryption delayed.

**Price sources.** The live round uses Chainlink USDT/USD alone. The contract supports up to 3 sources per round, and
all of them must agree. Pyth was dropped because its data service now needs an API key, so an update could not be
verified on testnet. Chainlink's feed on testnet publishes about once a day, so a price may be up to 26 hours old before
readings and joining stop. Demo rounds use a simulated price, labelled as a demo on-chain (`isDemo()`):

- `PublicDemoFeed`, the only source of new demo rounds. It is $1.00, except for 10 minutes after anyone calls
  `drop()`, when it is $0.90. It has no owner and no way to set any other price. A drop is refused while one is
  running and for 2 minutes after it ends, so nobody can move the end of a drop or hold the price low for good,
  and a timer cannot run on from one drop into the next (the rest is longer than the 89 seconds a demo round allows
  between readings, or 100 in earlier rounds).
  It reports the time of the reading as the publication time, because the price is worked out then.
- `DemoPriceFeed`, set by its owner, for the scripted rehearsal.

A visitor can therefore go from joining to a payout alone, at any hour. `scripts/visitor.ts` opens demo rounds with 7
places, 6 of them taken by 3 buyers and 3 investors from our test wallets, and with `closeWhenFull`. The visitor joins
as the seventh, closes joining at once, lowers the price, takes readings until the round triggers (90 seconds low,
readings at most 89 seconds apart; 120 and 100 in rounds opened earlier), settles and collects. All of this has a button
on the site and needs no script of ours. The gap must be shorter than the time, so a payout takes at least three
readings. Joining stays open for 5 days, and cover ends a day after that: whoever joins at the last moment still has a
day.

`DemoHelper` brings that path to 8 transactions of the visitor's own, starting with no test money. It has no owner,
keeps no money and needs no permission from anyone:

- `testMoney(amount)` mints free test USDC and makes it private for the caller. This replaces three transactions.
- `advance(id, dropPrice, cleartexts, proof)` takes every step that is possible now: finish closing, lower the price if
  asked, read it, and settle once the round has triggered or cover has ended. It works only for rounds whose one source
  is the `PublicDemoFeed` it was made for, and goes on if someone else has taken a step first. If the feed refuses the
  drop, all of it is undone.

The visitor calls `testMoney`, `setOperator`, `join` and `closeJoining`, then `advance` three times (start, check,
finish), then `collect`. Joining, closing and collecting go to `QuietCover` directly. The heaviest `advance` reads and
settles, with 7.74M computation units in total and 3.64M in sequence. `node scripts/deploy.ts demo-helper` adds the
contract to a deployment.

`node scripts/deploy.ts demo-pairs` adds further demo prices, each a copy of `PublicDemoFeed` with a `DemoHelper` of its
own, up to six in all with the first: one for each round that is kept open. They are listed as `demoPairs` in
`deployments/97.json`. Run again, it goes on where it stopped and deploys none twice. A pair takes 1.1M gas, so five
more cost about 0.00055 tBNB at 0.1 gwei. Without the list, everything works on the first pair alone.

`node scripts/visitor.ts maintain 6`, run from time to time, keeps 6 such rounds with a free place and at least a day
left to join, so each serves for 4 days or until somebody takes its place. It also serves every other round: it closes,
finishes and settles, and reads a price only while it is low, or once to clear a running timer when the price is back
up, as no other reading changes anything. A full round with a stranger in it is theirs first: the script takes a step
there only once it has seen that step waiting for 10 minutes. A new round goes on the demo price with the fewest rounds
that can still be joined. While that price is dropped it opens no round and tries again the next time. A price
that cannot be read is left out, and if none can be, the run fails. It opens at most 8 in any 24 hours, or as many as
`--daily` says.

Opening and filling a visitor round cost 0.00093 tBNB on BNB testnet (three rounds, 0.0028 tBNB at 0.1 gwei), and
closing, finishing and settling one is about 0.0005 tBNB more. With no visitor that is 48 rounds, about 0.07 tBNB, in
30 days. With 5 visitors a day it is about 150 rounds, 0.14 to 0.22 tBNB, depending on who closes and settles them.

Each pre-joined buyer asks 100 to 4,600 and each investor gives 8,000 to 10,000, so a lone visitor is covered in
full (at most 23,800 asked against at least 24,000). The amounts are drawn with HMAC-SHA256 over chain, contract,
round and seat, keyed by a secret derived from the deployer key: a resumed run finds the same ones, and nobody
without the key can compute them. Money is wrapped in fixed sums, as wrapping is public.

**Further rounds.** `node scripts/deploy.ts chainlink-round <joining days> <term days>` opens another round on the
Chainlink price with the live round's other terms, and lists it under `chainlinkRounds` in the deployment file. The
site reads rounds from the contract and groups them: joining now, under way and finished. Inside a group, rounds on the
real price come before demo rounds, and newer before older. "Finished" shows 3, and the rest behind a button. A further
round with the same term is not opened while the last one is still open to join, so a repeated run opens no second one.
`node scripts/visitor.ts join <round> [--investor-first]` puts the same six test wallets into any open round whose
terms fit them: a rate of at most 2%, amounts from 100 to 10,000 tokens allowed, and places for those not yet in.

The contract needs no reading while the price is above the trigger: settling at expiry needs only the time. A reading is
needed when the price is low, to start the timer, keep it running and trigger. The keeper does not wait for that: while
it runs, it reads every half of the allowed gap, which is 24 readings a day and about 0.00013 tBNB at 0.1 gwei in a
Chainlink round. `keeper.ts once` reads each active Chainlink round about once. `visitor.ts maintain` reads only while a
price is low, and once to clear a running timer when it is back up. Without either, anyone can read on the site, but a
fall of the price that nobody reads pays nothing.

A wallet's permission for the contract to move its test money lasts 30 days from when the scripts give it, and is
needed only to join. The scripts give it again once it has run out. Settling and collecting have no deadline.

The scripts that send from the deployer account take one lock per account and chain, kept in the user's home,
so only one of a user's runs on a machine goes at a time (a second exits with code 75). `maintain` always serves
existing rounds, and opens a new one only within the daily limit and if the spending cap and the wallet cover it and
all unfinished rounds. `MAX_SPEND_BNB` counts per journal, and the deploy, keeper, rehearsal and visitor scripts each
keep their own.

**On a schedule.** `.github/workflows/rounds.yml` does what `maintain 6 --daily 24` does from GitHub Actions
(`scripts/runner.ts`). Its owner key and six test wallets are derived from the repository secret `RUNNER_SEED`: scrypt
with a fixed salt and a high cost, then HMAC-SHA256 with a label for each key. No key is sent to anyone. During a run
the test wallets' keys are in a temporary file outside the checkout, which is removed when the run ends, also after an
error. Between runs it keeps only the journal, in the Actions cache: round numbers, times, sums spent and signed
transactions, which are public once sent. Losing it opens no more rounds than the daily limit of 24, which is counted
from the chain, and the wallet's balance bounds all spending; a round that was half filled at that moment stays with too
few of our wallets. 24 rounds cost about 0.035 tBNB, and the workflow allows 0.05 a day. A run warns in its log when its
wallet, or the one that pays for guests, holds less than 0.02 tBNB. The workflow asks for a run every 10 minutes, but
GitHub starts scheduled runs late, hours apart at times. Between two passes nobody replaces a full round or does a visitor's steps for them, so a visitor has at least
10 minutes, and in practice until the second pass after them. Whoever has write access to the repository can have the
runner give the contract back to another wallet.

The timer counts readings, not new publications: while a price is within its stale limit, the same publication
counts again at every reading.

### Guest mode

The demo with a wallet asks for a wallet app, tBNB and eight confirmations, and people who only want to see what
QuietCover does stop there. A guest presses three buttons, and the same eight transactions run for real. A server that
joins for the guest was ruled out, as it would see the side and amount. A replay alone would not be real, and the tour is
one already.

**The wallet.** Its key is random, made in the visitor's browser, kept in that browser's storage, and never sent. It
signs without asking, so it signs only what the demo needs (`web/src/lib/guestSigner.ts`):

- plain transactions on chain 97 that carry no tBNB, within limits for gas and its price, to `QuietCover`, the two test
  tokens, and the demo prices with their helpers. It checks the contract, not which function is called;
- Zama's request to open one's own numbers in `QuietCover` and the private test token.

A press counts only for the guest wallet of its time. If another tab takes a new one, this tab waits for a new press.

**Paying its fees.** `POST /api/guest` with an address sends it 0.0015 tBNB, only on chain 97, and only if the address is
empty and has sent nothing. The whole demo costs at most 0.00134. All payments go through one object, in order, and each
is written down before it is sent, so an address is never paid twice. The limits are 5 a day for one visitor and 40 in
all, and the paying wallet holds little, which bounds what can be lost. One visitor can make it ask the nodes at most 10
times a minute. `GET /api/guest` gives the address that pays and whether it is ready, from an answer up to 10 seconds
old. The key comes from the secret `GUEST_SEED`, set in Cloudflare.

**What it keeps.** For a visitor whose guest is paid: an HMAC-SHA256 of the IP address (of an IPv6 address, the first
half) under a key from the same secret, with the time. For each payment: the guest's address, its number, gas price and
times. Both are deleted after a day, a payment only once a block has it. The IP address itself is never stored, and the
Worker writes no log of requests. In memory it also counts each visitor's requests of the last minute, under the same
HMAC.

**When it cannot run**, because no round is open, the price is low, a limit is reached, the money is gone or nothing
answers, the page says which, and offers the tour, which shows a real finished round, or one's own wallet. It never shows
a made-up run.

## Checked on BNB testnet

- The limits per transaction, 20,000,000 computation units in total and 5,000,000 in sequence, were read from Zama's
  contract on chain 97.
- Two full rounds with seven wallets on version 2 of the contract, one with a payout and one without: see
  [measurements.md](measurements.md).
- cUSDCMock moves nothing, and does not revert, when a wallet has too little money.
- Chainlink's USDT/USD feed on testnet: over the last 200 publications, 19 July to 26 December 2026, the longest wait
  was 86,487 seconds.
- Pyth's contract on testnet held a price from July 2026, and fetching a fresh one needed an API key (27 December 2026).

## Testing

- Contract tests: both outcomes, cancellation, partial fill, encrypted against ordinary division, equal public traces
  for buyers and investors, zero, smallest, largest and oversized amounts, too little money, collecting twice, calls
  that come early or late, joining at a low or stale price, full rounds that may close early and that may not, and
  forged decryption proofs.
- Ten random rounds that share the contract: every payout equals a calculation in the clear, and none pays out more than
  it took in.
- `DemoHelper`: the whole path of a lone visitor in 8 transactions, every branch, someone else ahead at each step, a
  missed gap, a resting feed, rounds it refuses, money sent to it by strangers, and nothing left in it after each call.
- Browser tests of joining, following and collecting, against a mock of the chain and a local one, at desktop and phone
  width.
