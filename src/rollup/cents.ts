// Money is rounded to whole cents once, inside each local day, by the largest-remainder method, so that the rounded parts
// still sum to the day's rounded total; a longer period adds up its days' cents. Float noise (19.000000000000004) is absorbed by a tiny epsilon.

const EPSILON = 1e-7;

/** Whole cents of the sum of unrounded dollar values. */
export function totalCents(values: number[]): number {
  return Math.round(values.reduce((a, b) => a + b, 0) * 100 + EPSILON);
}

/**
 * Rounds dollar values to cents so that the cents sum to `totalCents`: every part gets its floor, then the spare
 * cents go to the largest fractional parts (ties: the earlier part). `totalCents` is normally `totalCents(values)`
 * or, for the parts of a part, that part's own rounded cents.
 */
export function largestRemainder(values: number[], totalCents: number): number[] {
  const scaled = values.map((value) => value * 100 + EPSILON);
  const cents = scaled.map((value) => Math.floor(value));
  let spare = totalCents - cents.reduce((a, b) => a + b, 0);
  const byFraction = scaled
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  const order = spare >= 0 ? byFraction : [...byFraction].reverse();
  while (spare !== 0 && order.length > 0) {
    let moved = false;
    for (const { index } of order) {
      if (spare === 0) break;
      const current = cents[index] ?? 0;
      if (spare > 0) {
        cents[index] = current + 1;
        spare--;
        moved = true;
      } else if (current > 0) {
        cents[index] = current - 1;
        spare++;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return cents;
}
