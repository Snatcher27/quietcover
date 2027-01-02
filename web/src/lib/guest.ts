// The guest wallet: one that this browser makes for someone who has none, and that signs without asking. Every page
// brings this file, so it is only the door to it. The key and its limits are in guestSigner.ts, loaded once it is used.
import { injected } from 'wagmi';

/** The id of its connector. */
export const GUEST = 'guest';
/** Where this browser keeps its key. */
export const GUEST_KEY = 'quietcover:guest';

/** Whether this browser keeps a guest wallet, be it connected or not. */
export function hasGuest(): boolean {
  try {
    return localStorage.getItem(GUEST_KEY) !== null;
  } catch {
    return false;
  }
}

/** How often another tab has taken a new guest wallet, as far as this page knows. */
export const elsewhere = { count: 0 };

type Tell = (accounts: readonly string[]) => void;
const listeners = new Set<Tell>();
/** Whether this page uses the guest wallet right now. wagmi.ts knows. */
export const inUse = { is: () => true };
/**
 * Tells whoever uses the guest wallet that it is another one now. While it is not in use, nobody: wagmi would take it
 * for a new connection, and put it in the place of the visitor's own wallet.
 */
export const tellAccounts: Tell = (accounts) => {
  if (!inUse.is()) return;
  listeners.forEach((tell) => {
    tell(accounts);
  });
};

let isOpen = false;
export const guestProvider = {
  async request({ method, params }: { method: string; params?: unknown }): Promise<unknown> {
    // Asked on every visit, also of people who never were a guest.
    if (method === 'eth_accounts' && !isOpen && !hasGuest()) return [];
    const { answer } = await import('./guestSigner').catch(() => {
      throw Object.assign(new Error('The guest wallet did not load'), { name: 'NotSent' });
    });
    isOpen = true;
    return answer(method, (params ?? []) as unknown[]);
  },
  // It never changes its network and never leaves by itself.
  on(name: string, tell: Tell) {
    if (name === 'accountsChanged') listeners.add(tell);
  },
  removeListener(_name: string, tell: Tell) {
    listeners.delete(tell);
  },
};

export const guestConnector = injected({
  target: { id: GUEST, name: 'Guest wallet', provider: guestProvider as never },
});
