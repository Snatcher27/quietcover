# QuietCover

Private protection for the day a stablecoin, a digital dollar such as USDT, loses its value. The blockchain shows that
you joined, but not whether you bought protection or sold it, or for how much. It runs on BNB Smart Chain testnet with free test money, on
[Zama's FHEVM](https://docs.zama.org/protocol).

**[Live demo](https://quietcover.snatcher.workers.dev)** ·
[What stays encrypted, and who can open it](#what-stays-encrypted-and-who-can-open-it) · [Contracts](#contracts) ·
[Test run on BNB testnet](docs/measurements.md) · [Design](docs/design.md) ·
[Path to production](#path-to-production)

<!-- The link to the video goes into the line above once there is one. -->

![The public view page of round 1. On the left, what everyone sees of one wallet: its address, when it joined, and rows of letters and numbers in place of its amounts. On the right, what its owner sees: a buyer who asked for 500 of protection, paid 10 and received 500.](docs/images/public-view.png)

_The site showing round 1, read from BNB testnet without a wallet. The wallet is one of our own, so the
site can show what its owner sees. On the chain, its amounts are only references to encrypted numbers._

## Who it is for

A fund, a company or a person holding a lot of USDT may want to be paid if it falls below $0.97. On a public blockchain,
buying that protection tells everyone how much they hold and what they fear. Selling it shows how much they are ready to
lose.

In QuietCover both sides send the same transaction, with the side and the amount encrypted. The contract limits the
protection (in its code: cover) to the money behind it and works out every payout on the encrypted numbers. So nobody
has to publish their position, and nobody has to trust an operator's word that the protection is backed.

## Try it

**No wallet needed:** press **Try it** on the [live demo](https://quietcover.snatcher.workers.dev). Three presses take you
through a real round on the test network in about 3 minutes:

1. **Buy protection.** Your browser makes a guest wallet, gets free test money, and seals what you buy before sending
   it.
2. **Let the price fall.** This lowers a demo price. The page waits while it stays low, and has it checked.
3. **Collect.** You see your result, and beside it what everyone else sees.

The guest wallet's key never leaves your browser. We pay its network fees, and one public address pays them for every
guest. So everyone can tell that the wallet is a guest, and that it bought, as the guest demo only buys. How much it
bought stays sealed, though others may guess the 1,000 that the page starts with. We pay for a limited number of runs a
day. If none is left, the page says so, and the other two ways still work.

**In a minute:** **How it works** tells the story of a real finished round in five screens.

**With your own wallet:** choose **Use my own wallet** under **Try it**. You send every step yourself, eight
transactions in all: get test money, allow the payment, seal and join, close joining, lower the demo price, check it,
open the payout, collect. The page finds your step again after a reload. The checks need you to stay for about two
minutes.

All eight cost about 0.001 tBNB at a gas price of 0.1 gwei. tBNB is free: send your address to BNB Chain's Telegram bot,
@bnbchain_official_bot, named in [its documentation](https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/).
On 27 December 2026 it sent us 0.1 tBNB within a minute. The test USDC is free, on the site.

A demo round has seven places. Six are taken by our own wallets, so we can work out your side and nearly your amount.
With a wallet of your own, strangers outside the round cannot. While anyone's drop lasts, 10 minutes, nobody can join a round on that price. Each
new demo round goes on the demo price with the fewest open rounds, and the page picks a round whose price is up if there
is one. If no demo round is open, it says so.

## How a round works

```mermaid
flowchart LR
  J["Join<br/>encrypted side and amount"] --> C["Close<br/>encrypted totals"]
  C -->|"public yes: 3 buyers and 3 investors paid"| A["Protection runs<br/>price readings"]
  C -->|"no, or too late"| R["Cancelled<br/>full refunds"]
  A -->|"low for long enough"| S["Settle<br/>encrypted division"]
  A -->|"end of protection"| S
  S --> P["Collect<br/>one encrypted payment each"]
```

- **Terms are public and fixed**: the price limit, what protection costs, smallest and largest amounts, times and price
  sources. The owner can open new rounds, but cannot change one, move its money or open anyone's amounts, and the
  contract cannot be upgraded.
- **Buyers** pay a share of the protection they ask for, 2% in all rounds so far. **Investors** put up the money and
  earn what buyers pay.
- **Too much protection asked?** Every buyer gets the same share of what they asked for, and what they paid for the rest
  back.
- **Payout.** If the price stays at or below $0.97 for the whole required time, buyers receive their protection and
  investors share what is left. Otherwise investors get their money back plus what buyers paid.

In our [test round 1](docs/measurements.md#payouts-test-usdc), three buyers paid 20 in all for 1,000 of protection, with
10,000 invested behind it. The price fell, the buyers received 1,000, and the investors shared 9,019.78. The missing
0.22 is rounding, which stays in the contract.

FHEVM can divide an encrypted number only by a public one. To share a pool whose size nobody may know,
[EncryptedRatio.sol](contracts/EncryptedRatio.sol) does long division on two encrypted numbers, 15 steps in one
transaction.

## What stays encrypted, and who can open it

| Information                                                                       | Who can open it                                    |
| --------------------------------------------------------------------------------- | -------------------------------------------------- |
| Whether you bought or invested, your amount and what you paid                     | Only you                                           |
| How much protection you got, and your payout                                      | Only you                                           |
| Total invested, protection and payments, and the number of buyers and investors   | Nobody: the contract never gives anyone permission |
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

- **Your own result says something about the others.** An investor's return gives a precise ratio of buyers' payments or
  payouts to all money invested. With round amounts, that can be enough to estimate the totals. Someone who controls
  every other wallet in a round can estimate yours.
- **In a demo round we can work out what you did**, because the six other wallets are ours and you are the only unknown:
  your side for certain (unless you entered only a few tokens), and your amount to within a few tokens if you bought and
  a few hundred if you invested ([figures](docs/design.md#limits-that-remain)). Strangers outside the round cannot,
  except that a guest wallet is known to have bought.
- **Small rounds hide little.** In a larger round, a stranger who also joins can often tell that a lone other person
  bought protection, and roughly how much. In our [simulation](docs/design.md#limits-that-remain) the stranger was over
  90% sure in 11% of rounds at 1,000 of protection, 64% at 5,000 and 100% at 10,000. More people in a round make this
  harder.
- **In a round of six, the public "yes" means exactly three of each side.** And someone who controls all other wallets
  can set them to 2 buyers and 3 investors, so that the answer says whether the last one is a paying buyer.
- **Not collecting can show a side.** Where nothing was paid out and all protection was filled, buyers are owed exactly
  nothing, so a wallet that never collects is probably a buyer. Collect even to receive zero.
- **Making money private shows the amount**, and so does turning it back into ordinary USDC, which the token allows but
  the site has no button for. The site offers 100, 1,000 and 10,000, so that these look alike. Asking how much
  protection you got is also visible, and buyers have more reason to ask.

**Price and payout**

- **One price source.** The non-demo round trusts Chainlink's USDT/USD feed alone: a wrong price could cause or prevent
  a payout, and a stale one stops readings. The contract accepts up to three sources, which must all agree.
- **The timer counts readings, not continuous time.** Someone must send readings, at most a set time apart. A recovery
  between two of them goes unseen, and the same Chainlink update counts again until it is too old.
- **Anyone can trigger demo rounds.** One drop lowers the price for all rounds on the same demo feed, including yours if
  you wanted to see one end without a payout. It also keeps everyone from joining them while it lasts. New
  demo rounds are spread over six copies of the feed.
- **No late buying once the price slips, but only then.** Nobody can join while a source is at or below $0.99, or while
  it is stale. News that the price does not show yet still favours a buyer who waits, and Chainlink's testnet feed
  publishes only about once a day.
- **The end of protection is strict.** A fall that starts less than the required low time before it (6 hours in the
  Chainlink rounds) can never pay.
- **The owner chooses each new round's price sources**, and sets the price of the owner's demo feed outright. It cannot
  change a round that exists: check a round's source before you join.

**Use**

- A join that did not pay still takes one of the round's places, so someone could fill a round for the cost of fees. In
  a demo round one such wallet takes the free place. We keep six rounds open, but open at most 24 in any
  24 hours, within a spending cap, and our script may start hours late. So unpaid joins can leave hours without a free
  place.
- One entry per address does not mean one per person.
- Money is locked until the round ends. If closing never completes, anyone can cancel 7 days after the end of
  protection.
- Buyers do not have to own USDT.
- **This is testnet software without an external audit.** Do not use it with real money.

## Contracts

BNB Smart Chain testnet, chain 97. All five of ours in this table are verified on Sourcify. So are five further copies
each of PublicDemoFeed and DemoHelper, so that one visitor's drop does not stop all demo rounds. They are listed as
`demoPairs` in [deployments/97.json](deployments/97.json), and the foot of every page of the site leads to them.

| Contract                                                                                  | Address                                                                                                                      | Source                                                                                        |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [QuietCover](contracts/QuietCover.sol)                                                    | [0x57456c29F64E28b628460F5bC9815Ba51b2ed102](https://testnet.bscscan.com/address/0x57456c29F64E28b628460F5bC9815Ba51b2ed102) | [verified](https://sourcify.dev/server/repo-ui/97/0x57456c29F64E28b628460F5bC9815Ba51b2ed102) |
| [PublicDemoFeed](contracts/prices/PublicDemoFeed.sol), anyone can lower it for 10 minutes | [0xfD5Ff7E0e1c417d6928E76BAa5D59ce8a89B5974](https://testnet.bscscan.com/address/0xfD5Ff7E0e1c417d6928E76BAa5D59ce8a89B5974) | [verified](https://sourcify.dev/server/repo-ui/97/0xfD5Ff7E0e1c417d6928E76BAa5D59ce8a89B5974) |
| [ChainlinkSource](contracts/prices/ChainlinkSource.sol)                                   | [0x6e00ac64EE9547F3ad61DC240f8a2caD70D48dDE](https://testnet.bscscan.com/address/0x6e00ac64EE9547F3ad61DC240f8a2caD70D48dDE) | [verified](https://sourcify.dev/server/repo-ui/97/0x6e00ac64EE9547F3ad61DC240f8a2caD70D48dDE) |
| [DemoPriceFeed](contracts/prices/DemoPriceFeed.sol), set by us, for the test run          | [0xF348b33b220E3c003405b800a239A6023Ad0765e](https://testnet.bscscan.com/address/0xF348b33b220E3c003405b800a239A6023Ad0765e) | [verified](https://sourcify.dev/server/repo-ui/97/0xF348b33b220E3c003405b800a239A6023Ad0765e) |
| [DemoHelper](contracts/DemoHelper.sol), joins steps of a demo round, holds nothing        | [0xa1e1c8d8c2a0B30Ac84c5D2174A4a18360935930](https://testnet.bscscan.com/address/0xa1e1c8d8c2a0B30Ac84c5D2174A4a18360935930) | [verified](https://sourcify.dev/server/repo-ui/97/0xa1e1c8d8c2a0B30Ac84c5D2174A4a18360935930) |
| cUSDCMock, Zama's private test USDC                                                       | [0xbD875FBC6048461f703691793049Da082CeF9e78](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) | not ours                                                                                      |
| Chainlink USDT/USD                                                                        | [0xEca2605f0BCF2BA5966372C99837b1F182d3D620](https://testnet.bscscan.com/address/0xEca2605f0BCF2BA5966372C99837b1F182d3D620) | not ours                                                                                      |

Rounds on this contract, on 28 December 2026: 0 and 3 take the Chainlink price, and round 3 takes joiners until
11 February 2027. Rounds from 4 on are demo rounds: our script opens each with one place free. Rounds 1 and 2 were
the test run. Version 1 of the contract, without the join price or the early close, ran at
[0xFE1c4FcB...](https://testnet.bscscan.com/address/0xFE1c4FcB5C79FaB4b8FAa43e4cf7076AdEda9bf5).

**Evidence.** Seven test wallets went through two full rounds on this contract, one with a payout and one without. Every
payout was decrypted by its owner and matched a separate calculation. [measurements.md](docs/measurements.md) has the
results, gas and times, and [rehearsal.json](docs/rehearsal.json) lists all 83 transactions.

**Without a wallet**, the way most people will try it: on 2 January 2027 a scripted Chromium browser took demo round 16
on the live site in three presses, from
[test money](https://testnet.bscscan.com/tx/0x729cb1e7ce53cdcf1dcb797046f59c7edf41d26cac68fb1963dcc1fc3a314bee) over
[joining](https://testnet.bscscan.com/tx/0x24ebfed9b32b87c53b2c5f4efe4de8043a667280f57a8533289b36384f611e5b) to
[collecting](https://testnet.bscscan.com/tx/0x4bbc621e20f8a1032f098675de8c869c812f329bf4fb896c8a014deca94c4c01): 8
transactions, 0.00077 tBNB in fees that we paid, under three minutes. It paid 20 and received 1,000 test USDC. Minutes
before, two other guests had run side by side in rounds 11 and 12, and each received 1,000. The price of those rounds
was still low, and round 16 was open all the same, as it is on another demo price.

**With a wallet of its own**, now **Use my own wallet**: on 30 December 2026 such a browser took demo round 6, from
[test money](https://testnet.bscscan.com/tx/0x5bccae26f22c171f2f7162e728edcd0a8d1dab4976153072074e75d98f9ed244) over
[joining](https://testnet.bscscan.com/tx/0xb87b755ca93f356c20e239374437367666f0fe323ecb905c0c336e5efb83e65b) to
[collecting](https://testnet.bscscan.com/tx/0x7bc44656f63b6e9e389e0aa9217ec6b535afe45ef0ba01d4d338ee0c23667f0c): 8
transactions, 0.0008 tBNB, three and a half minutes. It paid 20 and received 1,000 test USDC. A person will need longer.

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
npm test            # unit tests, and the guest endpoint on a local chain (after the first npm ci above)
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
`DEPLOYER_PRIVATE_KEY`, never from a file, and stop at the spending limit in `MAX_SPEND_BNB`. Once a round is open it
does not depend on our script: the site has a button for every step that moves it forward.

So that demo rounds stay open through judging, a scheduled GitHub Actions workflow
([rounds.yml](.github/workflows/rounds.yml)) runs [runner.ts](scripts/runner.ts), with test wallets of its own derived
from one repository secret. It asks for a run every 10 minutes, but GitHub starts scheduled runs late, hours apart at
times. A full round is replaced at the next run. Each run warns in its log when its wallet, or the one that pays for
guests, runs low.

The host, Cloudflare, also runs [web/worker/](web/worker): `/api/guest` pays the network fees of a guest wallet with
0.0015 tBNB, 5 times a day for one visitor and 40 times in all. [The design](docs/design.md#guest-mode) says what it
keeps about a visitor, and for how long.

### Run your own copy

On BNB testnet, with Node.js, a wallet with test BNB, and the steps under [Run and test](#run-and-test) done:

1. **Contracts.** Set `DEPLOYER_PRIVATE_KEY`, `MAX_SPEND_BNB` and `DEPLOYMENT_FILE`, the path of a new file. Run
   `node scripts/deploy.ts`, then the same with `demo-helper`, then with `demo-pairs` for five further demo prices.
   `npx hardhat verify sourcify --network bscTestnet <address>`, followed by what the contract was created with, makes
   the site's links to their source work.
2. **The site's contracts.** The site and the workflow always read `deployments/97.json`, so copy your file over it. In
   `web/src/lib/network.ts`, put your test wallets in `OWN_WALLETS` and set `OWN_EXAMPLE` to `null`, as it describes our
   round 1. Without it the home page is shorter, and the tour leads to the public view. In `web/`, run
   `npm run joins -- <block>`, with a block from just before your contract was created.
3. **Demo rounds.** Set `REHEARSAL_KEYS_FILE` to a new file outside the repository, for the six wallets that the script
   makes, and run `node scripts/visitor.ts maintain 6` now and then.
4. **Or on a schedule**, in a repository of your own. Put its name in `rounds.yml`, and in the test that checks it. It
   runs on the branch `main` only. Set the repository secret `RUNNER_SEED`, a password of at least 40 characters from a
   password manager. Start the workflow by hand with `addresses`, then give the contract to the runner, with the owner's
   address and code that it prints: `node scripts/runner.ts hand-over <address> <tBNB> <code>`.
5. **The site.** In `web/`, run `npm run build`, then `npx wrangler deploy` with the options in the first lines of
   `wrangler.jsonc` and your own name after `--name`, signed in to your Cloudflare account.
6. **Guests.** Set the secret `GUEST_SEED` in Cloudflare, made like the one above but another one. `GET /api/guest` then
   shows the address that pays: send it test BNB, and put it in `GUEST_PAYER` in `scripts/runner.ts`. Without the secret
   the endpoint answers that it is not ready, and the site offers the tour and one's own wallet.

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
6. **Legal review.** Protection of this kind may count as insurance or a derivative, depending on the country.

## License

[BSD-3-Clause-Clear](LICENSE). The project setup is based on Zama's
[fhevm-hardhat-template](https://github.com/zama-ai/fhevm-hardhat-template).
