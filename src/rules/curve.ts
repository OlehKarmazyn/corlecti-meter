// The curve of a limit week: its readings per hour of the week.

/** One hour of a week's curve; `granted` only in an hour that holds a grant (the points given back in it). */
export interface CurvePoint {
  hour: number;
  pct: number;
  granted?: number;
}

/**
 * The week's value at hour `hour` of a curve sorted by hour: the highest point at or before it since the latest hour that
 * holds a grant (that hour included), so an idle session's lower reading cannot lower it and a grant does; null before
 * the first point, never 0 for unknown.
 */
export function carriedAt(curve: readonly CurvePoint[], hour: number): number | null {
  let carried: number | null = null;
  for (const point of curve) {
    if (point.hour > hour) continue;
    if ((point.granted ?? 0) > 0 || carried === null || point.pct > carried) carried = point.pct;
  }
  return carried;
}
