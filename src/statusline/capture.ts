import type { LastReadings, SpoolLine, SpoolWindow } from "./spool.js";

// Pure: the bytes Claude Code hands the status line -> the readings kept; whether a reading is due. Of the whole stdin only
// `rate_limits.five_hour` and `rate_limits.seven_day` are looked at (`spend_limit`, the folder, the transcript, the session
// and the model never are), and of each only `used_percentage` and `resets_at`.

/** The windows read, in the order their lines are appended. */
export const WINDOWS: readonly SpoolWindow[] = ["five_hour", "seven_day"];

/** Stdin larger than this is not parsed (still chained). */
export const MAX_STDIN_BYTES = 1024 * 1024;

/** The same reading of a window is appended again only after this long. */
export const REPEAT_AFTER_MS = 600_000;

export type Reading = Omit<SpoolLine, "at">;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The readings on stdin; anything unreadable is no reading. */
export function readReadings(stdin: Uint8Array): Reading[] {
  if (stdin.byteLength > MAX_STDIN_BYTES) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(stdin));
  } catch {
    return [];
  }
  if (!isObject(parsed) || !isObject(parsed.rate_limits)) return [];
  const limits = parsed.rate_limits;
  const readings: Reading[] = [];
  for (const window of WINDOWS) {
    const value = limits[window];
    if (!isObject(value)) continue;
    const pct = value.used_percentage;
    if (typeof pct !== "number" || !Number.isFinite(pct) || pct < 0 || pct > 100) continue;
    const reset = value.resets_at;
    readings.push({
      window,
      used_pct: pct,
      resets_at: typeof reset === "number" && Number.isFinite(reset) ? reset : null,
    });
  }
  return readings;
}

/** Whether a reading is appended: no earlier one, a changed value, 10 minutes passed, or the clock went back. */
export function isDue(reading: Reading, last: LastReadings, now: number): boolean {
  const before = last[reading.window];
  if (!isObject(before)) return true;
  if (before.used_pct !== reading.used_pct || before.resets_at !== reading.resets_at) return true;
  const elapsed = now - Date.parse(String(before.at));
  return !(elapsed >= 0 && elapsed < REPEAT_AFTER_MS);
}

/** `7d 42% · 5h 10%\n`: the seven-day window first, rounded; an absent window left out; none -> nothing. */
export function statusText(readings: Reading[]): string {
  const parts: string[] = [];
  for (const [window, short] of [
    ["seven_day", "7d"],
    ["five_hour", "5h"],
  ] as const) {
    const reading = readings.find((item) => item.window === window);
    if (reading !== undefined) parts.push(`${short} ${Math.round(reading.used_pct)}%`);
  }
  return parts.length === 0 ? "" : `${parts.join(" · ")}\n`;
}
