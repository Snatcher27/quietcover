import { Contracts } from '../components/Contracts';
import { MORE_PAIRS } from '../lib/config';

/** The further demo prices, each with its helper. The first one is below every page. */
export default function DemoContracts() {
  return (
    <div className="page join contracts-page">
      <h1>The other demo prices and helpers</h1>
      <p>
        Anyone can lower a demo price, and nobody can join a round while its price is low. So each new demo round goes
        on the price with the fewest open rounds. A helper joins several steps of a demo round in one transaction, and
        each price has its own. The first of both is at the foot of every page. These are copies of them.
      </p>
      <Contracts
        label="Other demo contracts"
        list={MORE_PAIRS.flatMap(({ feed, helper }, i) => [
          { name: `Demo price ${String(i + 2)}`, address: feed },
          { name: `Demo helper ${String(i + 2)}`, address: helper },
        ])}
      />
    </div>
  );
}
