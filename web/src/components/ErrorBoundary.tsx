import { Component, type ReactNode } from 'react';

import { Button } from './ui';

/** Stands in for a page that failed in a way nobody expected, so that the menu and a way on remain. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="page section panel" role="alert">
        <h1>Something went wrong on this page</h1>
        <p>
          Nothing you own is affected: your money and your rounds are on the chain, not on this page. If you sent a
          transaction, look at it in your wallet before you send it again.
        </p>
        <Button
          onClick={() => {
            location.reload();
          }}
        >
          Reload the page
        </Button>
      </div>
    );
  }
}
