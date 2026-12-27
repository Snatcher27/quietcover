import { useEffect, useState } from 'react';

import type { Opener } from '../lib/useOpen';
import { Button, Notice } from './ui';

/** Opening usually takes a few seconds. After this long, in milliseconds, it can be tried again. */
const SLOW_AFTER = 15_000;

/** How opening sealed values is going, and a way to try again when it is slow or has failed. */
export function OpeningStatus({ opener }: { opener: Opener }) {
  const { opening, problem, attempt, retry } = opener;
  return (
    <>
      <div role="status" className="progress-note">
        {opening === 'signing' && (
          <p>
            Sign the request in your wallet. It proves that you are the owner. It is not a transaction and costs
            nothing.
          </p>
        )}
        {opening === 'opening' && (
          <p>Zama’s network is opening it, for you alone. This usually takes less than 10 seconds.</p>
        )}
        {problem?.refused && <p>{problem.text}</p>}
      </div>
      {opening === 'opening' && <Slow key={attempt} retry={() => void retry()} />}
      {problem && !problem.refused && (
        <Notice title="It is still sealed" action={<Button onClick={() => void retry()}>Try again</Button>}>
          {problem.text} Your money is not affected.
        </Notice>
      )}
    </>
  );
}

function Slow({ retry }: { retry: () => void }) {
  const [isSlow, setIsSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setIsSlow(true);
    }, SLOW_AFTER);
    return () => {
      clearTimeout(timer);
    };
  }, []);
  // The bar is only for the eye: the text above it is announced.
  if (!isSlow) return <div className="opening-bar" aria-hidden="true" />;
  return (
    <Notice
      title="This is taking longer than usual"
      action={
        <Button quiet onClick={retry}>
          Try again
        </Button>
      }
    >
      Zama’s network has not answered yet. You can keep waiting, or ask again. Your money is not affected.
    </Notice>
  );
}
