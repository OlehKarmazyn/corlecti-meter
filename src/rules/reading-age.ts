// When a limit reading is too old to speak for now.

const AGE_HOUR_MS = 3_600_000;

/** After this long without a reading no forecast is given and, with no endpoint to ask, the week's figure is called stale. */
export const OLD_AFTER = 24 * AGE_HOUR_MS;

/** A figure shown as now is marked old after this long, when its source has a problem, or when its time is unknown. */
export function figureIsOld(at: string | null, now: number, problem: boolean): boolean {
  return problem || at === null || now - new Date(at).getTime() > 2 * AGE_HOUR_MS;
}
