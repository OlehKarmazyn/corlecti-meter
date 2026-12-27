// Points of a limit given back inside its window (a grant).

/** A lower reading under this many points is noise or a stale figure, never a grant. */
export const GRANT_MIN_DROP = 5;

/**
 * After a grant, a status-line figure this far over the level that stands is the old one of a session that has not asked
 * for a while.
 */
export function idleAfterGrant(figure: number, level: number): boolean {
  return figure >= level + GRANT_MIN_DROP;
}
