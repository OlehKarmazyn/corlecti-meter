// What a mistyped word was meant to be: one rule for a command, a setting and a key of the config file.

/** How many letters to change, add or drop to turn one word into the other. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const swap = (row[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1);
      next.push(Math.min(swap, (row[j] as number) + 1, (next[j - 1] as number) + 1));
    }
    row = next;
  }
  return row[b.length] as number;
}

/**
 * The name `typed` is nearest to: at most `most` letters off (case does not count) and fewer than half of the name; null
 * when none is near.
 */
export function nearestName(typed: string, names: readonly string[], most: number): string | null {
  let best: { name: string; off: number } | null = null;
  for (const name of names) {
    const off = distance(typed.toLowerCase(), name.toLowerCase());
    if (off <= most && off < name.length / 2 && (best === null || off < best.off)) best = { name, off };
  }
  return best?.name ?? null;
}
