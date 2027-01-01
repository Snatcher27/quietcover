# Guest mode: the demo in three presses, without a wallet

## Why

The demo works, but it asks for a wallet app, tBNB and eight confirmations. People who only want to see what QuietCover
does stop there. A guest opens the site, presses three buttons, and sees a real run on BNB testnet.

Goals: no wallet, no tBNB, no confirmations; real transactions and real encryption; simpler words and fewer places to go.
Not goals: real money, any change to the contracts, a server that knows anyone's side or amount.
It would be a failure if the page showed something as real that is not, or if the demo ended in a dead end.

## Approaches

1. **A wallet made in the browser, with its fees paid by us (chosen).** The key is made and kept in the visitor's browser.
   A small endpoint sends it a little tBNB. All steps are the ones the demo takes today.
2. A server that joins for the guest. No key in the browser, but the server would see the side and amount, which is what
   QuietCover exists to avoid.
3. Only a replay. Nothing can fail, but nothing is real, and the tour already does this.

## The three presses

| Press                  | What happens by itself                                              |
| ---------------------- | ------------------------------------------------------------------- |
| **Buy protection**     | tBNB arrives, test money, permission, sealing and joining, closing  |
| **Let the price fall** | start and drop, the check in between, the last check, which pays    |
| **Collect**            | collecting, the signature that opens the result, "You received ..." |

- All state follows from the chain, by the functions the demo has (`pickDemo`, `beforeJoining`, `afterJoining`). A reload
  at any point goes on where it was. A press that was made before a reload counts: work under way goes on by itself.
- While it works, the page says in one line what is happening, and shows what the guest sees beside what everyone else
  sees. The wait while the price must stay low is about a minute and a half, and is counted down.
- A failed step is tried again by itself a few times where nothing can have been sent, then shows one "Try again".
- Someone with a wallet still uses it: "Use my own wallet" leads to the demo as it is.

## The guest wallet

- A wagmi connector, so that every page treats it as a wallet. Its key is random, made with the browser's own generator,
  kept in this browser's storage, and never sent anywhere.
- It signs without asking, so it signs only what the demo needs: transactions on chain 97 that carry no tBNB, to the
  addresses of our contracts and the test token, and Zama's typed data for opening one's own numbers.
- It is called a guest wallet everywhere, with a way to leave it. Nobody is told to send anything to it.

## Paying its fees

`POST /api/guest` with an address, in the Cloudflare Worker that serves the site. One Durable Object does the sending, so
that transactions are numbered in order, and keeps the counts.

- It sends 0.0015 tBNB, only on chain 97, only to an address with no balance and no transactions.
- Limits: 3 a day for one visitor, 40 a day in all. The visitor is counted by a keyed hash of their IP address that is
  deleted after a day. The wallet that pays holds little, so what can be lost is small, and is test money.
- Its key comes from the secret `GUEST_SEED`, set in Cloudflare by the owner. Without it the endpoint says that guest mode
  is not ready, and the site offers the tour and one's own wallet.
- `GET /api/guest` gives the address that pays and whether it is ready. Neither is secret.

## When it cannot run

No open round, no money left, a limit reached, the endpoint silent, or joining paused by someone else's drop: the page says
which, and offers the tour, which shows a real finished round, and one's own wallet. It never shows a made-up run.
The runner keeps six demo rounds open instead of three.

## What the page must say

- It is test money on a test network, and a demo price.
- The six other wallets in the round are ours, so we can work out the guest's side and nearly the amount.
- We pay the guest wallet's fees, so we can see its address. We do not get its key.

## Simpler words and places

- "Protection" instead of "cover" in everything a visitor reads. "Premium" and "trigger" only where they are explained.
- The home page keeps three things: what it is, how it works in three steps, and Try it. The list of rounds moves to its
  own page.
- The menu shows Try it, How it works, and More. More holds rounds, your positions and the public view.

## Left to the builder

Layout inside the look of 31 December, names of files, and how tests are split.
