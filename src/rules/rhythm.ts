/** A rhythm in words, said as "every ...": `every hour`, `every 15 minutes`. */
export function rhythmText(seconds: number): string {
  const [size, unit] =
    seconds % 3600 === 0
      ? [seconds / 3600, "hour"]
      : seconds >= 60
        ? [Math.round(seconds / 60), "minute"]
        : [seconds, "second"];
  return size === 1 ? `every ${unit}` : `every ${size} ${unit}s`;
}
