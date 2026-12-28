# Live measurements

Full rehearsal on BNB Smart Chain testnet (chain 97), 28 December 2026, with `scripts/rehearsal.ts` against
[QuietCover](https://testnet.bscscan.com/address/0x57456c29F64E28b628460F5bC9815Ba51b2ed102) ([verified source](https://sourcify.dev/server/repo-ui/97/0x57456c29F64E28b628460F5bC9815Ba51b2ed102)).
Every step, with its transaction, is in [rehearsal.json](rehearsal.json). Version 1 of the contract ran at
[0xFE1c4FcB...](https://testnet.bscscan.com/address/0xFE1c4FcB5C79FaB4b8FAa43e4cf7076AdEda9bf5).

Seven test wallets joined two demo rounds: 3 buyers, 3 investors, and one wallet with too little money, which was
charged nothing. Each payout was decrypted by its owner and compared with a separate calculation and with the real
balance change. All matched. Round 1 was closed as soon as all seven had joined, before its cutoff. The roles and
amounts below are public only because these are our own test wallets.

## Payouts (test USDC)

| Wallet | Paid in | Round 1, payout triggered | Round 2, no payout |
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
| Make test money private | 351,560 | 1.3 |
| Allow QuietCover to take the payment | 51,210 | 0.8 to 2.9 |
| Join | 1,478,449 | 2.3 to 5.0 |
| Close joining | 2,257,048 | 0.8 to 1.5 |
| Finish closing | 602,551 | 1.5 to 1.5 |
| Read the price | 54,707 | 0.8 to 1.5 |
| Settle | 2,109,314 | 1.3 to 1.3 |
| Collect | 634,142 | 2.4 to 8.5 |

Join and collect times include first sending the test wallet its network fee. The one wrap was made while opening the
demo rounds. The network charged 0.1 gwei, so a join cost about 0.00015 tBNB. The whole rehearsal spent 0.0040 tBNB, and
opening and filling three demo rounds 0.0028 tBNB.

Working out one's own filled cover (`revealMyCover`) was not part of the rehearsal. It is estimated at 188,736 gas by
read-only estimates from a BNB testnet node, the same for each of the 7 wallets in both rounds. That is an estimate, not
a measured transaction.

| Off-chain step | Seconds |
|---|---|
| Encrypting a join | 4.6 to 5.5 |
| Public decryption of the one yes/no | 9.2 to 11.4 |

## Does gas give away a side?

Gas is public, so a buyer and an investor should cost the same.

| Step | Buyers | Investors | Charged nothing |
|---|---|---|---|
| Join, round 1 | 1,443,936 to 1,443,948 (first to join: 1,478,449) | 1,443,924 to 1,443,948 | 1,443,948 |
| Join, round 2 | 1,443,924 to 1,443,936 (first to join: 1,453,036) | 1,443,924 to 1,443,948 | 1,443,924 |
| Collect, round 1 | 634,142 | 634,142 | 634,142 |
| Collect, round 2 | 600,110 | 600,110 | 600,110 |

In each round all seven wallets paid the same to collect. The first wallet to join a round pays more to join: 34,500 gas
in round 1 and 9,100 in round 2. The same holds over all 44 joins made on version 2 up to 28 December, in rounds 0 to 6:
within a round, apart from the first, they differ by at most 60 gas out of 1.4 million.

In every round of version 2 the first to join was a buyer, so these figures alone do not show that an investor would pay
the same to join first. A local test does (`costs the first to join a round the same extra gas` in
[join.test.ts](../test/join.test.ts)). It lets a buyer join one new round first, and an investor another. QuietCover runs
the same instructions for both, and being first adds the same one cost inside it, 17,100 gas for writing the round's
count of wallets for the first time. What being first costs in the token's and Zama's contracts on testnet was not
traced.

Two rounds of version 1 on testnet agree. An investor joined
[first](https://testnet.bscscan.com/tx/0x8d09548971000a8c770e88be080ffecf357d9e49c6b58821ebcbb250c608e095) for 1,436,151
gas, and a buyer
[first](https://testnet.bscscan.com/tx/0xf20672d502fd28060d04f1f69a6ca1ff350d1d9c08be82a34564c4d62827c599) for 1,436,175
in another. The ten joins that followed cost 1,427,015 to 1,427,075.

## Key transactions

| Step | Round 1 | Round 2 |
|---|---|---|
| First buyer joins | [open](https://testnet.bscscan.com/tx/0x9b7a28aa1aab365dfc12c4210830c129a4d15a501f561739ff9ce4e54dba12f4) | [open](https://testnet.bscscan.com/tx/0xb3af5fa4e95cbda4601bd20fae6927a2c7eda0958a3d4849ef43e2ef7da96f2b) |
| Close joining | [open](https://testnet.bscscan.com/tx/0x39d20b5f253159fdc28abaa4b0cbeb37ed7e006876c54f9c3d2cda7a853523ca) | [open](https://testnet.bscscan.com/tx/0x8ae509f71237cc013925d9a6ff749ab6f9556b91b7406d178099ce9ce8dea769) |
| Finish closing | [open](https://testnet.bscscan.com/tx/0xd60283e45d7fd8b4ac4fdb179f523ac28ec5ed427b7fd5506e88c066eebee220) | [open](https://testnet.bscscan.com/tx/0x397db8b646a9d35e801c3100157fed870edc6031be30a4bd47d94b7ec8d2267f) |
| Last price reading | [open](https://testnet.bscscan.com/tx/0xef246930704f752b0187eb362f356bde4c63dab44456320c5461439182226487) | [open](https://testnet.bscscan.com/tx/0x47e17730b530ca5d9fe9f5855bdee90d2999382686b90bbf44c4e9c4a58074da) |
| Settle | [open](https://testnet.bscscan.com/tx/0xd709d51773d3bc336b02944208a11b138076a55054da969b37d2713e6a46575a) | [open](https://testnet.bscscan.com/tx/0x237e5cce973cb7fdba07e9a2307ebcee495be0cdbeb4d1f13fbc58487cbb0b4f) |
| First buyer collects | [open](https://testnet.bscscan.com/tx/0xb8eb9469324f53c8b228c0266212cabcaf4c61f8ab5d61a3ee2a8da4424f7e6b) | [open](https://testnet.bscscan.com/tx/0x4cca21077c902cc5ffe820dd0fb680c4750d68c580336b3e9c4559e8a0e82cc8) |
