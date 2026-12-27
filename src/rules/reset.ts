// The reset of a limit window: when two named times are one reset, and when a window is over.

/** Two resets nearer than this are one (the sources round it differently). */
export const SAME_RESET_MS = 60_000;

/** Two instants in ms under a minute apart are one; NaN is like no other. */
export function sameInstant(a: number, b: number): boolean {
  return Math.abs(a - b) < SAME_RESET_MS;
}

/** Two named resets under a minute apart; a time that cannot be read is like no other. */
export function resetsMeet(a: string, b: string): boolean {
  return sameInstant(Date.parse(a), Date.parse(b));
}

/** Two resets of the 5-hour limit nearer than this are one window: the next one cannot begin before this one has ended. */
export const SAME_FIVE_HOURS_MS = 60 * 60_000;

/** Two readings of the limit `window` are of one window, by the resets they name. */
export function sameWindow(window: string, a: string | null, b: string | null): boolean {
  if (window !== "five_hour" || a === null || b === null) return sameReset(a, b);
  return Math.abs(Date.parse(a) - Date.parse(b)) < SAME_FIVE_HOURS_MS;
}

/**
 * Two resets of the store are one: both none, or under a minute apart (so :30 cannot split them), or both unreadable.
 */
export function sameReset(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return resetsMeet(a, b) || (Number.isNaN(Date.parse(a)) && Number.isNaN(Date.parse(b)));
}

/**
 * Whether the window that names this reset has closed at `now` (ms): a reading of it is never "now". One that names no
 * reset, or one that cannot be read, is not over.
 */
export function windowOver(resetsAt: string | null | undefined, now: number): boolean {
  return resetsAt !== null && resetsAt !== undefined && new Date(resetsAt).getTime() <= now;
}
