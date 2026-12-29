# QuietCover

Cover against a stablecoin losing its value. The blockchain shows that you joined, but not whether you bought cover or
sold it, or for how much. It runs on BNB Smart Chain testnet with free test money, on
[Zama's FHEVM](https://docs.zama.org/protocol).

**[Live demo](https://quietcover.snatcher.workers.dev)** · **[Video](VIDEO_URL)** · [Contracts](#contracts) ·
[Test run on BNB testnet](docs/measurements.md) · [Design](docs/design.md)

![The public view page of round 1. On the left, what the world sees of one wallet: its address, when it joined, and rows of letters and numbers in place of its amounts. On the right, side and amounts are marked as sealed.](docs/images/public-view.png)

_The site showing round 1, read from BNB testnet without a wallet. The wallet is one of our own test wallets. Its amounts
appear only as references to encrypted numbers._

## Who it is for

A fund, a company or a person holding a lot of USDT may want to be paid if it falls below $0.97. On a public blockchain,
buying that cover tells everyone how much they hold and what they fear. Selling it shows how much they are ready to lose.

In QuietCover both sides send the same transaction, with the side and the amount encrypted. The contract limits cover to
the money behind it and works out every payout on the encrypted numbers. So nobody has to publish their position, and
nobody has to trust an operator's word that the cover is backed.

## Try it

| Time            | You need                | What to do                                                                                                                  |
| --------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 1 minute        | Nothing                 | Open **Public view** and pick round 1: a finished round as the world sees it.                                               |
| About 5 minutes | A wallet, a little tBNB | **Open the payout of a running round.** When the box "Try the whole thing in a few minutes" names one, drop its demo price. |
| About 8 minutes | A wallet, 0.002 tBNB    | **Go from joining to a payout yourself.** The steps are below.                                                              |

The box is on the first page and shows only what is possible right now. Without it, no such round is open.

**Public view needs no wallet at all.** To join a round you need **tBNB**, which pays the network fees. The web faucets
of [QuickNode](https://faucet.quicknode.com/binance-smart-chain/bnb-testnet) and [BNB
Chain](https://www.bnbchain.org/en/testnet-faucet) both ask for a small mainnet balance in the wallet that claims (BNB
Chain: 0.002 BNB). BNB Chain also has a Telegram bot, named in [its
documentation](https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/), and [its
blog](https://www.bnbchain.org/en/blog/bnb-agent-studio-v3-turnkey-joins-as-a-wallet-option) says that the bot needs no
mainnet balance. On 27 December 2026 the bot, @bnbchain_official_bot, sent us 0.1 tBNB within a minute of a message with
our address. The terms of the two web faucets come from search results, and we have not claimed from them. The test USDC
is free, on the site.

**The whole path**, at any hour, with nobody else needed:

1. **Take the round that the box names for joining.** It has 7 places and six of our test wallets are already in it: the
   last one is yours.
2. **Join.** Get test USDC, make it private, choose to buy or invest, and enter an amount: five transactions the first
   time. Then open your own position with a signature.
3. **Start cover** by closing joining: two transactions. The round is full, so this need not wait. Cover starts if at
   least 3 buyers and 3 investors paid.
4. **Drop the demo price** to $0.90, then check the price when the page asks. After 90 seconds of low prices (120 in
   older rounds), usually three checks, the payout opens.
5. **Settle**: one transaction works out the amounts for everyone.
6. **Collect**: one transaction pays you.

These rounds take joiners for five days, and cover ends a day after that, as the page shows. While anyone's drop lasts,
10 minutes, nobody can join: wait for it to end. Anyone may take steps 3 to 5, so another visitor may be faster. Our
script leaves each step of a full round to you for 10 minutes.

## How a round works

```mermaid
flowchart LR
  J["Join<br/>encrypted side and amount"] --> C["Close<br/>encrypted totals"]
  C -->|"public yes: 3 buyers and 3 investors paid"| A["Cover runs<br/>price readings"]
  C -->|"no, or too late"| R["Cancelled<br/>full refunds"]
  A -->|"low for long enough"| S["Settle<br/>encrypted division"]
  A -->|"end of cover"| S
  S --> P["Collect<br/>one encrypted payment each"]
```

- **Terms are public and fixed**: trigger price, premium rate, limits, times and price sources. The owner can open new
  rounds, but cannot change one, move its money or open anyone's amounts, and the contract cannot be upgraded.
- **Buyers** pay a premium, 2% of the cover in all rounds so far. **Investors** put up the money and earn the premiums.
- **Too much cover asked?** Every buyer gets the same share of what they asked for, and the rest of the premium back.
- **Payout.** If the price stays at or below $0.97 for the whole required time, buyers receive their cover and investors
  share what is left. Otherwise investors get their money back plus the premiums.

In our [test round 1](docs/measurements.md#payouts-test-usdc), three buyers paid 20 in premiums for 1,000 of cover on
10,000 of capital. The price fell, the buyers received 1,000, and the investors shared 9,019.78. The missing 0.22 is
rounding, which stays in the contract.

FHEVM can divide an encrypted number only by a public one. To share a pool whose size nobody may know,
[EncryptedRatio.sol](contracts/EncryptedRatio.sol) does long division on two encrypted numbers, 15 steps in one
transaction.

## What stays encrypted, and who can open it

| Information                                                                       | Who can open it                                    |
| --------------------------------------------------------------------------------- | -------------------------------------------------- |
| Whether you bought or invested, your amount and what you paid                     | Only you                                           |
| How much cover you got, and your payout                                           | Only you                                           |
| Total capital, cover and premiums, and the number of buyers and investors         | Nobody: the contract never gives anyone permission |
| Whether at least 3 buyers and 3 investors paid                                    | Everyone, as one yes or no                         |
| Your address, when you joined and collected, round terms, price readings, outcome | Public                                             |
| Amounts of test USDC made private or turned back                                  | Public                                             |

A wallet that holds some private money, but too little, looks like any other: it is charged nothing. One that never held
any is visibly unpaid. The amounts a wallet made private are public, so they limit what it can have paid.

The network fee is public too. Apart from the first wallet to join a round, which pays more, joining cost buyers and
investors the same gas to within 60 units out of 1.4 million. On version 1 of the contract, joining first cost an
investor 1,436,151 and a buyer 1,436,175 gas ([figures](docs/measurements.md#does-gas-give-away-a-side)).

"Only you" rests on Zama: its operators hold the decryption key in parts, and enough of them acting together could break
the rule. Private balances are kept by Zama's test token, which Zama can upgrade.

## Limits

**Privacy**

- **Your own result says something about the others.** An investor's return gives a precise ratio of premiums or payouts
  to all capital. With round amounts, that can be enough to estimate the totals. Someone who controls every other wallet
  in a round can estimate yours.
- **In a demo round we can work out what you did**, because the six other wallets are ours and you are the only unknown:
  your side for certain (unless you entered only a few tokens), and your amount to within a few tokens if you bought and
  a few hundred if you invested ([figures](docs/design.md#limits-that-remain)). Strangers outside the round cannot.
- **Small rounds hide little.** In a larger round, a stranger who also joins can often tell that a lone other person
  bought cover, and roughly how much. In our [simulation](docs/design.md#limits-that-remain) the stranger was over 90%
  sure in 11% of rounds at 1,000 of cover, 64% at 5,000 and 100% at 10,000. More people in a round make this harder.
- **In a round of six, the public "yes" means exactly three of each side.** And someone who controls all other wallets
  can set them to 2 buyers and 3 investors, so that the answer says whether the last one is a paying buyer.
- **Not collecting can show a side.** Where nothing was paid out and all cover was filled, buyers are owed exactly
  nothing, so a wallet that never collects is probably a buyer. Collect even to receive zero.
- **Making money private shows the amount**, and so does turning it back into ordinary USDC, which the token allows but
  the site has no button for. The site offers 100, 1,000 and 10,000, so that these look alike. Asking for your filled
  cover is also visible, and buyers have more reason to ask.

**Price and payout**

- **One price source.** The non-demo round trusts Chainlink's USDT/USD feed alone: a wrong price could cause or prevent
  a payout, and a stale one stops readings. The contract accepts up to three sources, which must all agree.
- **The timer counts readings, not continuous time.** Someone must send readings, at most a set time apart. A recovery
  between two of them goes unseen, and the same Chainlink update counts again until it is too old.
- **Anyone can trigger demo rounds.** One drop lowers the price for all rounds on the public demo feed, including yours
  if you wanted to see one end without a payout. It also keeps everyone from joining them while it lasts.
- **No late buying once the price slips, but only then.** Nobody can join while a source is at or below $0.99, or while
  it is stale. News that the price does not show yet still favours a buyer who waits, and Chainlink's testnet feed
  publishes only about once a day.
- **The end of cover is strict.** A fall that starts less than the required low time before it (6 hours in the Chainlink
  rounds) can never pay.
- **The owner chooses each new round's price sources**, and sets the price of the owner's demo feed outright. It cannot
  change a round that exists: check a round's source before you join.

**Use**

- A join that did not pay still takes one of the round's places, so someone could fill a round for the cost of fees. In
  a demo round one such wallet takes the free place. We keep several rounds open, but open at most 8 a day within a
  spending cap, so a few unpaid joins can leave up to a day without a free place.
- One entry per address does not mean one per person.
- Money is locked until the round ends. If closing never completes, anyone can cancel 7 days after the end of cover.
- Buyers do not have to own USDT.
- **This is testnet software without an external audit.** Do not use it with real money.

## Contracts

BNB Smart Chain testnet, chain 97. All five of ours are verified on Sourcify.

| Contract                                                                                  | Address                                                                                                                      | Source                                                                                        |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [QuietCover](contracts/QuietCover.sol)                                                    | [0x57456c29F64E28b628460F5bC9815Ba51b2ed102](https://testnet.bscscan.com/address/0x57456c29F64E28b628460F5bC9815Ba51b2ed102) | [verified](https://sourcify.dev/server/repo-ui/97/0x57456c29F64E28b628460F5bC9815Ba51b2ed102) |
| [PublicDemoFeed](contracts/prices/PublicDemoFeed.sol), anyone can lower it for 10 minutes | [0xfD5Ff7E0e1c417d6928E76BAa5D59ce8a89B5974](https://testnet.bscscan.com/address/0xfD5Ff7E0e1c417d6928E76BAa5D59ce8a89B5974) | [verified](https://sourcify.dev/server/repo-ui/97/0xfD5Ff7E0e1c417d6928E76BAa5D59ce8a89B5974) |
| [ChainlinkSource](contracts/prices/ChainlinkSource.sol)                                   | [0x6e00ac64EE9547F3ad61DC240f8a2caD70D48dDE](https://testnet.bscscan.com/address/0x6e00ac64EE9547F3ad61DC240f8a2caD70D48dDE) | [verified](https://sourcify.dev/server/repo-ui/97/0x6e00ac64EE9547F3ad61DC240f8a2caD70D48dDE) |
| [DemoPriceFeed](contracts/prices/DemoPriceFeed.sol), set by us, for the test run          | [0xF348b33b220E3c003405b800a239A6023Ad0765e](https://testnet.bscscan.com/address/0xF348b33b220E3c003405b800a239A6023Ad0765e) | [verified](https://sourcify.dev/server/repo-ui/97/0xF348b33b220E3c003405b800a239A6023Ad0765e) |
| [DemoHelper](contracts/DemoHelper.sol), joins steps of a demo round, holds nothing        | DEMO_HELPER_ADDRESS                                                                                                          | DEMO_HELPER_SOURCE                                                                            |
| cUSDCMock, Zama's private test USDC                                                       | [0xbD875FBC6048461f703691793049Da082CeF9e78](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) | not ours                                                                                      |
| Chainlink USDT/USD                                                                        | [0xEca2605f0BCF2BA5966372C99837b1F182d3D620](https://testnet.bscscan.com/address/0xEca2605f0BCF2BA5966372C99837b1F182d3D620) | not ours                                                                                      |

Rounds on this contract, on 28 December 2026: 0 and 3 take the Chainlink price, and round 3 takes joiners until
11 February 2027. Rounds from 4 on are demo rounds: our script opens each with one place free. Rounds 1 and 2 were
the test run. Version 1 of the contract, without the join price or the early close, ran at
[0xFE1c4FcB...](https://testnet.bscscan.com/address/0xFE1c4FcB5C79FaB4b8FAa43e4cf7076AdEda9bf5).

**Evidence.** Seven test wallets went through two full rounds on this contract, one with a payout and one without. Every
payout was decrypted by its owner and matched a separate calculation. [measurements.md](docs/measurements.md) has the
results, gas and times, and [rehearsal.json](docs/rehearsal.json) lists all 83 transactions.

On 28 December 2026 a scripted Chromium browser with a new wallet also took demo round 4 through the site alone, from
[joining](https://testnet.bscscan.com/tx/0xbb8921d821ed75e8a8052967488cd1f2d55e845e4216a36876078baa1b779966) to
[collecting](https://testnet.bscscan.com/tx/0x7b0736bd8b242b88e5be9bad0cc24331d41f82c4ba5478733f3049f117c0fae3). It paid 20 and
received 1,000 test USDC, with 13 transactions and 0.0008 tBNB. From the first page to the finished round took under four
minutes; collecting was a second visit to the page. A person will need longer.

## Run and test

Node.js 22.23.4 or later.

```bash
npm ci
npm run compile
npm test            # contracts and scripts, on a local FHEVM chain
npm run build:ts    # type check
npm run lint
```

The site, in `web/`. It uses the deployed contracts on BNB testnet:

```bash
cd web
npm ci
npm run dev
npm test            # unit tests
npm run lint
```

Browser tests, also in `web/`, after the compile above. The first set uses a mock of the chain,
the second a local one:

```bash
npx playwright install chromium   # on Linux, add --with-deps for the system libraries
export CHROMIUM_PATH="$(node -p "require('@playwright/test').chromium.executablePath()")"
npm run test:browser
npm run test:join
```

The tests cover, among others, a lone visitor's whole path in 8 transactions, failed payments,
forged decryption proofs, equal public traces for both sides, Zama's computation limits, and ten random rounds whose
payouts are compared exactly with a calculation in the clear. [CI](.github/workflows/ci.yml) runs the same commands. The
browser tests use Chromium and a scripted wallet, not every wallet on the market.

| Folder                     | Contents                                                                  |
| -------------------------- | ------------------------------------------------------------------------- |
| [contracts/](contracts)    | The rounds, the encrypted division and the price sources                  |
| [scripts/](scripts)        | Deploy, move rounds forward, open demo rounds, and the full test run      |
| [web/](web)                | The site: React, with Zama's SDK encrypting and decrypting in the browser |
| [test/](test), `web/tests` | Tests                                                                     |

The scripts send transactions on BNB testnet. Each explains its commands in its first lines. They read the main key from
`DEPLOYER_PRIVATE_KEY`, never from a file, and stop at the spending limit in `MAX_SPEND_BNB`. For a deployment of your
own, point `DEPLOYMENT_FILE` at a new file. Once a round is open it does not depend on our script: the site has a button
for every step that moves it forward.

So that demo rounds stay open through judging, a scheduled GitHub Actions workflow
([rounds.yml](.github/workflows/rounds.yml)) runs [runner.ts](scripts/runner.ts) every 2 hours while the repository is
private, with test wallets of its own derived from one repository secret. It starts to work once those wallets have been
given the contract and test money. A full round is replaced at the next pass, which can be 2 hours later, or longer when
GitHub is slow to start it.

## Path to production

`QuietCover` takes its FHEVM addresses from Zama's library, which already lists BNB Smart Chain mainnet. Before real
money:

1. **External audit** of the contracts, above all the encrypted division and the payout rounding.
2. **A real private stablecoin** in place of the test token, with a review of who can upgrade or freeze it.
3. **Two or three independent price sources** per round, and a timer that also needs new publications, not only
   readings.
4. **Larger rounds.** Raise the minimum of 3 per side and lower the largest entry compared with the pool, using the
   simulation above to set both. Make unpaid joins cost something.
5. **Operations.** Several independent keepers with alerts, and a multisig as the owner that opens rounds.
6. **Legal review.** Cover of this kind may count as insurance or a derivative, depending on the country.

## License

[BSD-3-Clause-Clear](LICENSE). The project setup is based on Zama's
[fhevm-hardhat-template](https://github.com/zama-ai/fhevm-hardhat-template).
