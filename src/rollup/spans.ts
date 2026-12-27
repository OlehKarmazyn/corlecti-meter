// Stretches of time as pairs of epoch milliseconds, `[from, to)`. Several threads work at once, so time is never added up over
// them: it is joined first and measured then.

export type Span = readonly [from: number, to: number];

/** The stretches joined: in order, none empty, none touching another. */
export function union(spans: readonly Span[]): Span[] {
  const joined: [number, number][] = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (!(to > from)) continue;
    const last = joined.at(-1);
    if (last !== undefined && from <= last[1]) last[1] = Math.max(last[1], to);
    else joined.push([from, to]);
  }
  return joined;
}

/** What of `spans` lies in none of `without`, joined. */
export function difference(spans: readonly Span[], without: readonly Span[]): Span[] {
  const holes = union(without);
  const left: Span[] = [];
  let next = 0;
  for (const [start, to] of union(spans)) {
    let from = start;
    // the holes are in order, so one that ends before this stretch is over for every later one too
    while ((holes[next]?.[1] ?? Number.POSITIVE_INFINITY) <= from) next++;
    for (let i = next; from < to; i++) {
      const hole = holes[i];
      if (hole === undefined || hole[0] >= to) {
        left.push([from, to]);
        break;
      }
      if (hole[0] > from) left.push([from, hole[0]]);
      from = Math.max(from, hole[1]);
    }
  }
  return left;
}

/** What of `spans` lies inside `[from, to)`, joined. */
export function clip(spans: readonly Span[], from: number, to: number): Span[] {
  return union(spans.map(([a, b]) => [Math.max(a, from), Math.min(b, to)] as const));
}

/** The length of the stretches joined, in milliseconds: two at the same time count once. */
export function length(spans: readonly Span[]): number {
  return union(spans).reduce((sum, [from, to]) => sum + to - from, 0);
}
