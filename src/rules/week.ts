import type { StatusLimits } from "../contract/status.js";
import type { CurvePoint } from "./curve.js";
import { localDay } from "./day.js";
import { forecastOf, type WeekForecast } from "./forecast.js";
import { OLD_AFTER } from "./reading-age.js";
import { sameInstant } from "./reset.js";

// Which week the weekly limit is in, what its readings say of it and what may be forecast from them. One rule for the page,
// `status.json`, the menu bar and the notification.

export const WEEK_HOURS = 168;
export const WEEK_HOUR_MS = 3_600_000;

/** What the rules read of a limit week. */
export interface RuleWeek {
  weekEnd: string;
  complete: boolean;
  startsAt: string | null;
  firstReadingAt: string | null;
  lastReadingAt: string;
  peakPct: number;
  levelPct?: number | null;
  grantedPct?: number | null;
  curve: readonly CurvePoint[] | null;
}

/**
 * The week the weekly limit is in now: the one rule of the sentence, the card "This limit week" on a board and the curve. It is
 * the week that ends at the reset of the newest reading (`limits`); a week with another reset is not it, so there may be none.
 * Without that reset it is the week with the newest counted reading, a running one before a finished one.
 */
export function runningWeek<W extends RuleWeek>(
  limits: StatusLimits | undefined,
  weeks: readonly W[] | undefined,
  tz: string,
): W | null {
  const all = weeks ?? [];
  const resetsAt = limits?.windows.find((w) => w.window === "seven_day")?.resetsAt ?? null;
  const open = all.filter((w) => !w.complete);
  if (resetsAt === null) {
    const read = open.length > 0 ? open : all;
    return read.reduce<W | null>((a, w) => (a === null || weekReadAt(w) > weekReadAt(a) ? w : a), null);
  }
  const reset = Date.parse(resetsAt);
  const day = localDay(new Date(Math.round(reset / 60_000) * 60_000).toISOString(), tz);
  return (
    open.find((w) =>
      w.startsAt === null
        ? w.weekEnd === day
        : sameInstant(Date.parse(w.startsAt) + WEEK_HOURS * WEEK_HOUR_MS, reset),
    ) ?? null
  );
}

/**
 * When the week's newest counted reading was taken, in ms. `lastReadingAt` also moves on when an idle session prints an old
 * figure again, which the grant rule does not count; the curve has the counted readings only, so its last hour bounds the time.
 * `others` are more times that are not before it. Where none of them falls in that hour, it is the start of the hour.
 */
export function weekReadAt(
  week: Pick<RuleWeek, "startsAt" | "lastReadingAt" | "curve">,
  others: readonly (string | null | undefined)[] = [],
): number {
  const known = [week.lastReadingAt, ...others].flatMap((t) =>
    t == null || Number.isNaN(Date.parse(t)) ? [] : [Date.parse(t)],
  );
  const bound = known.length === 0 ? Number.NaN : Math.min(...known);
  const hour = week.curve?.[week.curve.length - 1]?.hour;
  if (hour === undefined || week.startsAt === null) return bound;
  const from = Date.parse(week.startsAt) + hour * WEEK_HOUR_MS;
  // a published time is rounded to the minute, so it may stand just past the hour
  return bound <= from + WEEK_HOUR_MS + 30_000 ? bound : from;
}

/** Hours from the week's start to `at`, else to its newest counted reading, one decimal; null without a start. */
export function weekLastHour(
  week: Pick<RuleWeek, "startsAt" | "lastReadingAt" | "curve">,
  at: number = weekReadAt(week),
): number | null {
  if (week.startsAt === null) return null;
  const span = at - Date.parse(week.startsAt);
  return Number.isNaN(span) ? null : Math.round((span / WEEK_HOUR_MS) * 10) / 10;
}

/** A week's level (`levelPct`; the peak on an older board) and its consumption: the level plus the points given back. */
export function weekLevels(week: Pick<RuleWeek, "peakPct" | "levelPct" | "grantedPct">): {
  level: number;
  consumed: number;
} {
  const level = week.levelPct ?? week.peakPct;
  return { level, consumed: level + (week.grantedPct ?? 0) };
}

/**
 * The running week's projection at the average pace so far: the hour of the week (from `startsAt`) at which it reaches
 * 100 %, and `end`, where it stands at the reset. Null when none is drawn: a finished week, no curve, no first reading, under
 * 24 h between the first reading and `stands`, nothing consumed, or a level of 100 or more. `stands` is the time up to which
 * the level is known, the newest counted reading unless the caller knows more (`weeklyNow`). The week starts at 0 % on the reset,
 * so the pace is the consumption (level + points given back) over `hLast`, and what is left is `100 − level`:
 * `h100 = hLast + (100 − level) / pace` (without a grant, `100 · hLast / peak`). Pure, no clock.
 */
export function weekProjection(
  week: Pick<RuleWeek, "complete" | "curve" | "firstReadingAt" | "lastReadingAt" | "peakPct" | "startsAt"> &
    Partial<Pick<RuleWeek, "levelPct" | "grantedPct">>,
  stands: number = weekReadAt(week),
): { h100: number; end: number } | null {
  if (week.complete || week.curve === null || week.firstReadingAt === null) return null;
  if (!(stands - Date.parse(week.firstReadingAt) >= 24 * WEEK_HOUR_MS)) return null;
  const { level, consumed } = weekLevels(week);
  if (!(consumed > 0 && level < 100)) return null;
  const hLast = weekLastHour(week, stands);
  if (hLast === null || hLast <= 0) return null;
  // without a grant, today's arithmetic exactly (no float tail of its own)
  const h100 = consumed === level ? (100 * hLast) / level : hLast + ((100 - level) * hLast) / consumed;
  const end = level + (consumed / hLast) * (WEEK_HOURS - hLast);
  return { h100: Math.round(h100 * 10) / 10, end: Math.round(end * 10) / 10 };
}

/**
 * The weekly limit as the newest reading has it; null when no weekly reading is known. The one source of the sentence, the gauge,
 * the curve and the menu bar's warning: the figure, the time of the newest counted reading, the reset, and the running week with
 * that time as its `lastReadingAt`, so a projection from it runs to the same hour everywhere. `stands`: up to when that figure is
 * known to stand. That is the reading, or, while the logs hold no use after it (`limits.idle`), the time they were read: a day
 * without work brings no reading from the status line, and it needs none.
 */
export function weeklyNow<W extends RuleWeek>(
  limits: StatusLimits | undefined,
  weeks: readonly W[] | undefined,
  tz: string,
): { used: number; readAt: number; stands: number; resetsAt: number; week: W | null } | null {
  const window = limits?.windows.find((w) => w.window === "seven_day");
  const week = runningWeek(limits, weeks, tz);
  const reset =
    window?.resetsAt != null
      ? Date.parse(window.resetsAt)
      : week?.startsAt != null
        ? Date.parse(week.startsAt) + WEEK_HOURS * WEEK_HOUR_MS
        : Number.NaN;
  if (Number.isNaN(reset)) return null;
  // a stale limit says since when; `fetchedAt` is the newest counted reading of every window, so never before this one's
  const times = [limits?.problem?.reason === "stale" ? limits.problem.since : null, limits?.fetchedAt];
  const readAt = weekReadAt(week ?? { lastReadingAt: "", startsAt: null, curve: null }, times);
  const used = window?.utilization ?? (week === null ? null : weekLevels(week).level);
  if (used === null || Number.isNaN(readAt)) return null;
  const idle = Date.parse(limits?.idle?.until ?? "");
  return {
    used,
    readAt,
    stands: idle > readAt ? Math.min(idle, reset) : readAt,
    resetsAt: reset,
    week: week === null ? null : { ...week, lastReadingAt: new Date(readAt).toISOString() },
  };
}

/** Until when a figure that stood at `stands` is current, in ms: after that nothing is judged from it. */
export function forecastEnd(stands: number): number {
  return stands + OLD_AFTER;
}

/**
 * What may be said of the week at the average pace so far (`forecastOf`), and `until` when, in ms: never from a figure over
 * `OLD_AFTER` old, and not that it may run out once the time of that has come. Null without a projection. No clock: the
 * caller holds its own against `until`.
 */
export function weekForecast(
  now: NonNullable<ReturnType<typeof weeklyNow<RuleWeek>>>,
): (WeekForecast & { until: number }) | null {
  const { week, stands } = now;
  const projection = week === null || now.used >= 100 ? null : weekProjection(week, stands);
  const hour = week === null ? null : weekLastHour(week, stands);
  if (projection === null || hour === null || week?.startsAt == null) return null;
  const out = Date.parse(week.startsAt) + projection.h100 * WEEK_HOUR_MS;
  const forecast = forecastOf(projection.end, out, hour);
  const end = forecastEnd(stands);
  return { ...forecast, until: forecast.verdict === "short" ? Math.min(end, out) : end };
}
