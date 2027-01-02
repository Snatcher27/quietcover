/** What anyone can see of a round, what only its members can open, and what can be worked out all the same. */
export default function Privacy() {
  return (
    <div className="page join">
      <h1>What is public, and what is sealed</h1>
      <div className="privacy">
        <div>
          <h2>Anyone can see</h2>
          <ul>
            <li>Your wallet address, and when you joined and collected</li>
            <li>The terms of each round, its price checks and its outcome</li>
            <li>Whether at least 3 buyers and 3 investors joined, as a yes or no</li>
            <li>Any amount of ordinary test USDC you make private, or turn back into ordinary test USDC</li>
          </ul>
        </div>
        <div className="privacy__sealed">
          <h2>Only you can open</h2>
          <ul>
            <li>Whether you bought protection or invested</li>
            <li>Your amount and what you paid</li>
            <li>How much protection you got, and your payout</li>
          </ul>
        </div>
        <div className="privacy__sealed">
          <h2>Nobody is allowed to open</h2>
          <ul>
            <li>The total protection, investments and payments in a round</li>
            <li>How many buyers and how many investors joined</li>
          </ul>
        </div>
      </div>
      <div className="notes">
        <div>
          <h2>What can still be worked out</h2>
          <p>
            If you invest, your own return lets you work out quite exactly how the buyers’ payments, or the payouts,
            compare with all the money invested. When amounts are round numbers, that can be enough to estimate the
            totals. If your protection can only be partly filled, you learn the share every buyer got. Someone who
            controlled every other wallet in a round could estimate your amount. In a demo round with one place left,
            that is us: the six wallets already in it are ours, so we can work out the side, and nearly the amount, of a
            visitor who is the only other one.
          </p>
          <p>
            If you try the demo without a wallet, one public address of ours pays your guest wallet’s fees, so everyone
            can tell that it is a guest. The guest demo only buys protection, so they know that too. How much you buy
            stays sealed.
          </p>
        </div>
        <div>
          <h2>Who holds the key</h2>
          <p>
            Zama’s network does, split between its operators. They open a value only for someone the contract allows,
            and you prove that is you with a wallet signature. You are trusting that enough of them do not break this
            rule together. Private balances are kept by Zama’s test token, which Zama can update.
          </p>
        </div>
        <div>
          <h2>What we keep when we pay for a guest</h2>
          <p>
            Our server counts free runs by internet connection. For a day it keeps a scrambled code made from your
            internet address with a secret key, the address of your guest wallet, and the time. Then it deletes them. It
            does not keep the internet address itself.
          </p>
        </div>
      </div>
      <details>
        <summary>How it works while sealed</summary>
        <div className="notes">
          <div>
            <p>
              The contract adds up the totals, checks that protection never exceeds the money behind it, and works out
              every payout on the encrypted numbers. It never opens them, and no one, including us, can change it to let
              someone in.
            </p>
          </div>
        </div>
      </details>
    </div>
  );
}
