import type { Config } from "../../config/index.js";
import type { PeriodObject } from "../../contract/period.js";
import { asOneHost, readSnapshot, rollupInputs } from "../../rollup/read.js";
import { rollup } from "../../rollup/rollup.js";
import { periodWindow } from "../../rollup/time.js";
import { localDay } from "../../rules/day.js";
import type { Reader } from "../../store/sources.js";
import type { SinkPeriod } from "../types.js";

// The periods of the board's text blocks: Today, 7 days, 30 days, the current and the previous calendar month, and
// Activity, every one rolled up from ONE snapshot of the store through the shared read path (so a day costs the same in
// every block). An older month is never collected: its block keeps what it showed when the month after it ended. A month
// with no request, no prompt and no cost is not published.

export interface CollectOptions {
  now: string;
  home: string;
  /** a dry-run preview of a reprice: skip the stored-price guard and cost the history at the embedded prices */
  assumeEmbeddedPrices?: boolean;
  /** the target names one host for every computer (`namesOneHost`) */
  oneHost?: boolean;
}

/** `YYYY-MM` shifted by `delta` months. */
export function addMonths(month: string, delta: number): string {
  const [y = 0, m = 1] = month.split("-").map(Number);
  const index = y * 12 + (m - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

function isEmptyMonth(object: PeriodObject): boolean {
  const t = object.totals;
  return t.requests === 0 && t.prompts === 0 && (t.cost_usd === null || t.cost_usd === 0);
}

export function collectPeriods(
  reader: Reader,
  config: Pick<Config, "timezone" | "hostLabel" | "aliases" | "groups">,
  options: CollectOptions,
): SinkPeriod[] {
  const { now, home } = options;
  const tz = config.timezone;
  const read = readSnapshot(reader, tz, { assumeEmbeddedPrices: options.assumeEmbeddedPrices });
  const snapshot = options.oneHost === true ? asOneHost(read) : read;
  const dims = { tz, host: config.hostLabel, aliases: config.aliases, groups: config.groups, home };
  const current = localDay(now, tz).slice(0, 7);
  const months = [addMonths(current, -1), current];
  const windows = [
    { key: "today", window: periodWindow({ kind: "today", tz }, now), period: undefined },
    { key: "last7", window: periodWindow({ kind: "last7", tz }, now), period: undefined },
    { key: "last30", window: periodWindow({ kind: "last30", tz }, now), period: undefined },
    ...months.map((period) => ({
      key: `month:${period}`,
      window: periodWindow({ kind: "month", period, tz }, now),
      period,
    })),
  ];
  const fromDay = windows.map((w) => w.window.previous.start).sort()[0] as string;
  const periods: SinkPeriod[] = [];
  for (const { key, window, period } of windows) {
    const object = rollup(
      rollupInputs(snapshot, window, fromDay),
      { ...dims, kind: window.kind, period },
      { now },
    );
    if (key.startsWith("month:") && isEmptyMonth(object)) continue;
    periods.push({ key, object });
  }
  const activity = rollup(
    rollupInputs(snapshot, periodWindow({ kind: "today", tz }, now), fromDay),
    { ...dims, kind: "activity" },
    { now },
  );
  if (activity.days.length > 0) periods.push({ key: "activity", object: activity });
  return periods;
}
