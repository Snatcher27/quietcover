/** Decimals of the token rounds are paid in. */
const DECIMALS = 6;
const UNIT = 10n ** BigInt(DECIMALS);
/** The contract encrypts amounts as 64-bit numbers. */
const MAX_AMOUNT = 2n ** 64n - 1n;

/** The amount typed, in the token's smallest units, or `null` if it is not a plain number. */
export function parseAmount(text: string): bigint | null {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text.trim());
  if (!match) return null;
  const [, whole = '', fraction = ''] = match;
  const units = BigInt(whole) * UNIT + BigInt(fraction.padEnd(DECIMALS, '0'));
  return units <= MAX_AMOUNT ? units : null;
}

export function formatAmount(units: bigint): string {
  const fraction = String(units % UNIT)
    .padStart(DECIMALS, '0')
    .replace(/0+$/, '');
  return (units / UNIT).toLocaleString('en') + (fraction && `.${fraction}`);
}

/** For an amount that is only approximate: to the nearest hundredth. */
export const formatAbout = (units: bigint) => formatAmount(((units + 5_000n) / 10_000n) * 10_000n);

/** An amount of tBNB, given in wei, with 5 decimals. */
export const formatTbnb = (wei: bigint, round: 'up' | 'down') =>
  formatAmount(((wei + (round === 'up' ? 10n ** 13n - 1n : 0n)) / 10n ** 13n) * 10n);

/** A price with 8 decimals, written exactly and with at least 2 decimals. */
export function formatPrice(price8: bigint): string {
  const fraction = String(price8 % 100_000_000n)
    .padStart(8, '0')
    .replace(/0+$/, '')
    .padEnd(2, '0');
  return `$${(price8 / 100_000_000n).toLocaleString('en')}.${fraction}`;
}

export const formatRate = (bps: number) => `${String(bps / 100)}%`;

/** The premium for `cover`, rounded up as the contract does. */
export const premiumFor = (cover: bigint, rateBps: number) => (cover * BigInt(rateBps) + 9_999n) / 10_000n;

const UNITS = [
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
  ['second', 1],
] as const;

function split(seconds: number) {
  let rest = Math.max(0, Math.floor(seconds));
  return UNITS.map(([name, size]) => {
    const count = Math.floor(rest / size);
    rest %= size;
    return { count, text: `${String(count)} ${name}${count === 1 ? '' : 's'}` };
  });
}

const words = (parts: { text: string }[]) => parts.map(({ text }) => text).join(' ') || '0 seconds';

/** A length of time in full, such as "1 minute 30 seconds". */
export const formatDuration = (seconds: number) => words(split(seconds).filter(({ count }) => count > 0));

/** A countdown to its two largest units. The smaller one stays when it is zero, so it does not jump about. */
export function timeLeft(seconds: number): string {
  const parts = split(seconds);
  const first = parts.findIndex(({ count }) => count > 0);
  return first < 0 ? '0 seconds' : words(parts.slice(first, first + 2));
}

/** A chain time in the reader's own time zone, which is named. */
export function formatTime(seconds: number, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
    timeZone,
  }).format(seconds * 1000);
}
