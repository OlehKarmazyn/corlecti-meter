import type { UsageKind } from "../contract/period.js";
import { addDays, localDay } from "../rules/day.js";

export class PeriodError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PeriodError";
  }
}

export interface DayRange {
  /** label in the contract's `period` format of this kind */
  label: string;
  /** first and last local calendar day, inclusive (YYYY-MM-DD) */
  start: string;
  end: string;
  /** UTC instants of the local start of `start` and of the day after `end`: [startUtc, endUtc) */
  startUtc: string;
  endUtc: string;
}

export interface PeriodWindow extends DayRange {
  kind: UsageKind;
  /** the previous period of the same kind and length */
  previous: DayRange;
}

function isRealDate(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && addDays(date, 0) === date;
}

const clocks = new Map<string, Intl.DateTimeFormat>();

function clock(timezone: string): Intl.DateTimeFormat {
  let formatter = clocks.get(timezone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    clocks.set(timezone, formatter);
  }
  return formatter;
}

function part(parts: Intl.DateTimeFormatPart[], type: string): number {
  return Number(parts.find((p) => p.type === type)?.value ?? 0);
}

/** Minutes the zone is ahead of UTC at the instant `utcMs`. */
function offsetMinutes(utcMs: number, timezone: string): number {
  const parts = clock(timezone).formatToParts(new Date(utcMs));
  const asUtc = Date.UTC(
    part(parts, "year"),
    part(parts, "month") - 1,
    part(parts, "day"),
    part(parts, "hour"),
    part(parts, "minute"),
    part(parts, "second"),
  );
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60_000);
}

/**
 * The UTC instant of the first moment of a local calendar day (the day after a DST change may be 23 or 25 hours long,
 * and where the jump is at midnight the day starts at 01:00). The offset guess is checked against `localDay`, and only
 * when it is off (a missing midnight) the neighbouring hours are searched by the minute.
 */
export function zonedDayStartUtc(date: string, timezone: string): string {
  const [y = 0, m = 1, d = 1] = date.split("-").map(Number);
  const midnight = Date.UTC(y, m - 1, d);
  const first = midnight - offsetMinutes(midnight, timezone) * 60_000;
  const guess = midnight - offsetMinutes(first, timezone) * 60_000;
  const isStart = (ms: number): boolean =>
    localDay(new Date(ms).toISOString(), timezone) === date &&
    localDay(new Date(ms - 1).toISOString(), timezone) !== date;
  if (isStart(guess)) return new Date(guess).toISOString();
  for (let ms = guess - 3 * 3_600_000; ms <= guess + 3 * 3_600_000; ms += 60_000) {
    if (isStart(ms)) return new Date(ms).toISOString();
  }
  return new Date(guess).toISOString();
}

/** The local clock hour (0-23) of a UTC instant. */
export function localHour(tsUtc: string, timezone: string): number {
  return part(clock(timezone).formatToParts(new Date(tsUtc)), "hour");
}

function range(label: string, start: string, end: string, timezone: string): DayRange {
  return {
    label,
    start,
    end,
    startUtc: zonedDayStartUtc(start, timezone),
    endUtc: zonedDayStartUtc(addDays(end, 1), timezone),
  };
}

function monthRange(month: string, timezone: string): DayRange {
  const start = `${month}-01`;
  const [y = 0, m = 1] = month.split("-").map(Number);
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  return range(month, start, addDays(next, -1), timezone);
}

/** The local days of a period (and of the one before it of equal kind and length). `now` anchors the rolling kinds. */
export function periodWindow(
  spec: { kind: UsageKind; period?: string; tz: string },
  now: string,
): PeriodWindow {
  const { kind, tz } = spec;
  if (kind === "month") {
    if (spec.period === undefined || !/^\d{4}-(0[1-9]|1[0-2])$/.test(spec.period)) {
      throw new PeriodError(`period: expected YYYY-MM, got "${spec.period ?? ""}"`);
    }
    const [y = 0, m = 1] = spec.period.split("-").map(Number);
    const previous = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
    return { kind, ...monthRange(spec.period, tz), previous: monthRange(previous, tz) };
  }
  if (kind === "day") {
    if (spec.period === undefined || !isRealDate(spec.period)) {
      throw new PeriodError(`period: expected YYYY-MM-DD, got "${spec.period ?? ""}"`);
    }
    const before = addDays(spec.period, -1);
    return {
      kind,
      ...range(spec.period, spec.period, spec.period, tz),
      previous: range(before, before, before, tz),
    };
  }
  const today = localDay(now, tz);
  const length = kind === "last7" ? 7 : kind === "last30" ? 30 : 1;
  const start = addDays(today, 1 - length);
  const previousEnd = addDays(start, -1);
  const previousStart = addDays(previousEnd, 1 - length);
  return {
    kind,
    ...range(start, start, today, tz),
    previous: range(previousStart, previousStart, previousEnd, tz),
  };
}

/** The 30 days ending at the period's end, as the `[from, to)` window of the calibration. */
export function calibrationWindow(window: PeriodWindow, timezone: string): { from: string; to: string } {
  return { from: zonedDayStartUtc(addDays(window.end, -29), timezone), to: window.endUtc };
}

/** A `--period` argument: YYYY-MM-DD, YYYY-MM, today, last7, last30 or activity. */
export function parsePeriod(arg: string): { kind: UsageKind | "activity"; period?: string } {
  if (arg === "today" || arg === "last7" || arg === "last30" || arg === "activity") return { kind: arg };
  if (/^\d{4}-\d{2}-\d{2}$/.test(arg)) return { kind: "day", period: arg };
  if (/^\d{4}-\d{2}$/.test(arg)) return { kind: "month", period: arg };
  throw new PeriodError(
    `period: expected YYYY-MM-DD, YYYY-MM, today, last7, last30 or activity, got "${arg}"`,
  );
}
