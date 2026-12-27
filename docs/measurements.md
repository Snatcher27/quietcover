# Live measurements

Full rehearsal on BNB Smart Chain testnet (chain 97), 27 December 2026, with `scripts/rehearsal.ts` against
[QuietCover](https://testnet.bscscan.com/address/0xFE1c4FcB5C79FaB4b8FAa43e4cf7076AdEda9bf5) ([verified source](https://sourcify.dev/server/repo-ui/97/0xFE1c4FcB5C79FaB4b8FAa43e4cf7076AdEda9bf5)).
Every step, with its transaction, is in [rehearsal.json](rehearsal.json).

Seven new wallets joined two demo rounds: 3 buyers, 3 investors, and one wallet with too little money, which was charged
nothing. Each payout was decrypted by its owner and compared with a separate calculation and with the real balance change.
All matched. The roles and amounts below are public only because these are our own test wallets.

## Payouts (test USDC)

| Wallet | Paid in | Round 2, payout triggered | Round 3, no payout |
|---|---|---|---|
| buyer | 10 | 500 | 0 |
| buyer | 6 | 300 | 0 |
| buyer | 4 | 200 | 0 |
| investor | 5,000 | 4,509.887695 | 5,009.994506 |
| investor | 3,000 | 2,705.932617 | 3,005.996704 |
| investor | 2,000 | 1,803.955078 | 2,003.997802 |
| too little money | 0 | 0 | 0 |
| **Total** | 10,020 | 10,019.77539 | 10,019.989012 |

The small remainder is rounding, always in the contract's favour, so a round can never pay out more than it took in.

## Gas and time

| Step | Highest gas | Seconds, sending to receipt |
|---|---|---|
| Make test money private | 386,561 | 0.8 to 1.3 |
| Allow QuietCover to take the payment | 51,210 | 2.1 to 6.2 |
| Join | 1,461,576 | 2.0 to 5.3 |
| Close joining | 2,255,711 | 0.8 to 1.3 |
| Finish closing | 602,551 | 1.5 to 1.5 |
| Read the price | 54,549 | 0.8 to 1.3 |
| Settle | 2,108,854 | 1.3 to 1.3 |
| Collect | 634,094 | 1.6 to 3.2 |

Join, operator and collect times include first sending the test wallet its network fee. The network charged 0.1 gwei, so a
join cost about 0.00015 tBNB. The whole rehearsal spent 0.0046 tBNB.

Working out one's own filled cover (`revealMyCover`) was not part of the rehearsal. It is estimated at 188,724 gas: the
highest of 14 read-only estimates by a BNB testnet node, for each of the 7 wallets in both rounds. That is an estimate,
not a measured transaction.

| Off-chain step | Seconds |
|---|---|
| Encrypting a join | 4.6 to 6.5 |
| Public decryption of the one yes/no | 7.1 to 9.2 |

## Does gas give away a side?

Gas is public, so a buyer and an investor should cost the same.

| Step | Buyers | Investors | Charged nothing |
|---|---|---|---|
| Join, round 2 | 1,427,063 (first to join: 1,461,576) | 1,427,051 to 1,427,075 | 1,427,063 |
| Join, round 3 | 1,427,039 to 1,427,063 (first to join: 1,436,163) | 1,427,015 to 1,427,075 | 1,427,051 |
| Collect, round 2 | 634,094 | 634,094 | 634,094 |
| Collect, round 3 | 600,078 | 600,074 to 600,078 | 600,078 |

The first wallet to join a round pays more: 34,500 gas in round 2 and 9,100 in round 3. The others differ by at most 60
gas out of 1.4 million when joining and 4 out of 600,000 when collecting.

In both rounds the first to join was a buyer, so these figures alone do not show that an investor would pay the same. A
local test does (`costs the first to join a round the same extra gas` in [join.test.ts](../test/join.test.ts)). It lets a
buyer join one new round first, and an investor another. QuietCover runs the same instructions for both, and being first
adds the same one cost inside it, 17,100 gas for writing the round's count of wallets for the first time. What being first
costs in the token's and Zama's contracts on testnet was not traced.

Two later rounds on testnet agree. An investor joined
[round 0 first](https://testnet.bscscan.com/tx/0x8d09548971000a8c770e88be080ffecf357d9e49c6b58821ebcbb250c608e095) for
1,436,151 gas, and a buyer
[round 5 first](https://testnet.bscscan.com/tx/0xf20672d502fd28060d04f1f69a6ca1ff350d1d9c08be82a34564c4d62827c599) for
1,436,175. The ten joins that followed cost 1,427,015 to 1,427,075.

## Key transactions

| Step | Round 2 | Round 3 |
|---|---|---|
| First buyer joins | [open](https://testnet.bscscan.com/tx/0x426b4c067684e0b5330adb1b9c73cf48145faf203ddf5bb13e377e2b36abdb65) | [open](https://testnet.bscscan.com/tx/0xb01a6d7cc74bd6880b4d8f6783187396a4d44ac38bd57deac39dc1b9b9ddb6ce) |
| Close joining | [open](https://testnet.bscscan.com/tx/0xe04e4093e029e1dbd73e8f105c19e17c1835aa7ec43a1fc1b6cedd8ccbfa3662) | [open](https://testnet.bscscan.com/tx/0xfdfa6ec5689ad9c4a2edeb423ad99665f45e64589dc9058c1bdff657eb9d8693) |
| Finish closing | [open](https://testnet.bscscan.com/tx/0xdfadf73da8aa2c28973ea8b556001848ebd481cb956a62724f32ccb718eb30c5) | [open](https://testnet.bscscan.com/tx/0x9d5d3f31dcb3ceff2b1779c02640b1db427897454d3c25b485b20abcc05a167b) |
| Last price reading | [open](https://testnet.bscscan.com/tx/0xcb5b06a5f5c72d7f28bb78de1e0b5ed168e163dc33c3147b7b919e3ea4c32fc6) | [open](https://testnet.bscscan.com/tx/0x208f61f9614888db3f56020aebc65b53af9bd11468039b2fdce273f8c51ff63d) |
| Settle | [open](https://testnet.bscscan.com/tx/0x9e1f942693b91c4d3214c6f6d56511346cfa63bdb49a19418635dee9fedcbd08) | [open](https://testnet.bscscan.com/tx/0xe56e4cddd923a83f0ee99dd36fbc69d57252a4b6b0866269be6494131d9a07e2) |
| First buyer collects | [open](https://testnet.bscscan.com/tx/0xf0ff3cec1ccd03f9b4df9a3845101cacbe59618d4cfc079ccda2e581d3de8bd6) | [open](https://testnet.bscscan.com/tx/0x3406e861382ce86c4b42ce3a5cc03bcdd2312223183027e0cbff9a30dbbd4c0d) |
