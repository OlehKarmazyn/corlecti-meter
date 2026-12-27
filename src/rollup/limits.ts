import type { StatusLimitBreakdown, StatusLimits } from "../contract/status.js";
import { carriedAt } from "../rules/curve.js";
import { localDay } from "../rules/day.js";
import {
  type DatedLimits,
  type LimitBreakdown,
  type LimitsState,
  type LimitWeek,
  readDatedLimits,
  readLimitBreakdown,
  readLimitPlanShown,
  readLimits,
  readLimitWeeks,
  runningWeekOf,
  STALE,
  segmentReadings,
  withGrants,
} from "../store/limits.js";
import { readLastIngestAt, readNewestRequestAt } from "../store/rollup.js";
import type { Reader } from "../store/sources.js";
import { type CostSnapshot, type Snapshot, type WindowCost, windowCost } from "./read.js";

// The dollars of the week's split by product (config `limits`). Pure: the split comes from the store, the window's cost
// from `windowCost` (the read path every cost takes). Claude Code is the one product the meter measures, so its cost over
// the split's window, divided by its points of the weekly limit, is the price of one point; every other product is an
// estimate at that price. Fail-Closed: a small base or a window the meter does not cover gives no dollar at all.

/** Under this many points of the limit, Claude Code's share is too small a denominator: the estimate would be wild. */
export const MIN_BASE_PERCENT = 5;

const CLAUDE_CODE = "claude_code";

const cents = (usd: number): number => Math.round(usd * 100) / 100;

/** Why no dollar can be given, or null when it can. */
function withheldReason(breakdown: LimitBreakdown, cost: WindowCost | null): string | null {
  if (cost === null) return "no store, so no measured cost";
  const base = breakdown.rows.find((r) => r.key === CLAUDE_CODE);
  if (base === undefined) return "the split has no Claude Code row";
  if (base.percentOfLimit < MIN_BASE_PERCENT) {
    return `Claude Code used under ${MIN_BASE_PERCENT}% of the limit this week, too small a base for an estimate`;
  }
  if (
    cost.firstRequestAt === null ||
    Date.parse(cost.firstRequestAt) > Date.parse(breakdown.windowStartedAt)
  ) {
    return "the meter's records start after this week's window began";
  }
  if (cost.unpricedTokens > 0) return "this week has tokens of a model without a price";
  if (!(cost.costUsd > 0)) return "the meter measured no Claude Code cost in this week's window";
  return null;
}

/**
 * The split with a dollar figure per product. Rounding: each figure is rounded to the cent once, from the unrounded price
 * of a point; so the products need not add up to the limit's figure to the cent.
 */
export function estimateBreakdown(breakdown: LimitBreakdown, cost: WindowCost | null): StatusLimitBreakdown {
  const withheld = withheldReason(breakdown, cost);
  const base = breakdown.rows.find((r) => r.key === CLAUDE_CODE);
  const perPoint =
    withheld === null && cost !== null && base !== undefined ? cost.costUsd / base.percentOfLimit : null;
  return {
    windowStartedAt: breakdown.windowStartedAt,
    asOf: breakdown.asOf,
    rows: breakdown.rows.map((r) => ({
      key: r.key,
      displayName: r.displayName,
      percent: r.percent,
      percentOfLimit: r.percentOfLimit,
      usd: perPoint === null ? null : cents(perPoint * r.percentOfLimit),
      basis: r.key === CLAUDE_CODE ? "measured" : "estimate",
    })),
    usdPerPercent: perPoint === null ? null : cents(perPoint),
    limitUsd: perPoint === null ? null : cents(perPoint * 100),
    withheld,
  };
}

/** `readLimits` with the week as `timezone` cuts it (`mergeSameDay`): the week of the page, the tables and the menu bar. */
export function readLimitsNow(
  reader: Reader,
  timezone: string,
  options: { now: string; oauthUsage: boolean },
): LimitsState {
  return readLimits(reader, { ...options, weeks: mergeSameDay(readLimitWeeks(reader), timezone) });
}

/** `readLimitsNow` with the time of each window's own newest counted reading: what the notices are decided from. */
export function readDatedLimitsNow(
  reader: Reader,
  timezone: string,
  options: { now: string; oauthUsage: boolean },
): DatedLimits {
  return readDatedLimits(reader, { ...options, weeks: mergeSameDay(readLimitWeeks(reader), timezone) });
}

/**
 * Work this soon after a reading is part of it: the status line writes an unchanged figure again only after ten minutes
 * (`REPEAT_AFTER_MS`), and an answer is logged a little after the reading it brings.
 */
const PART_OF_READING_MS = 15 * 60 * 1000;

/**
 * Whether the figure of the running week still stands though nobody read it lately: the logs were read up to `until` and hold no
 * request after `since` (the week's newest counted reading, or the work that is part of it), for an hour or more. Without
 * work Claude Code prints no status line, so after a day off this, not a reading, is what is known. Absent when the logs hold
 * use after the reading, or were not read since: the figure is then as old as the reading.
 */
export function readLimitIdle(
  reader: Reader,
  timezone: string,
  options: { now: string; oauthUsage: boolean },
): StatusLimits["idle"] {
  const week = readDatedLimitsNow(reader, timezone, options).windows.find((w) => w.window === "seven_day");
  const read = readLastIngestAt(reader);
  if (week === undefined || read === null) return undefined;
  const newest = Date.parse(readNewestRequestAt(reader) ?? "");
  const readAt = Date.parse(week.at);
  if (newest > readAt + PART_OF_READING_MS) return undefined;
  const since = newest > readAt ? newest : readAt;
  const until = Math.min(Date.parse(read), Date.parse(options.now));
  return until - since >= HOUR_MS
    ? { since: new Date(since).toISOString(), until: new Date(until).toISOString() }
    : undefined;
}

/** `limits` with `idle` when the week's figure still stands (`readLimitIdle`): then it is not `stale` either. */
export function withIdle<T extends Pick<StatusLimits, "problem">>(
  limits: T,
  reader: Reader,
  timezone: string,
  options: { now: string; oauthUsage: boolean },
): T & Pick<StatusLimits, "idle"> {
  const idle = readLimitIdle(reader, timezone, options);
  if (idle === undefined) return limits;
  return { ...limits, idle, problem: limits.problem?.reason === STALE ? null : limits.problem };
}

/**
 * The limits as status.json and the dashboard show them: per window the newest reading of any source (`readLimits` with
 * `now`), the plan with its origin, and, only with `split` (= `limits.oauthUsage`: the split exists only from the endpoint),
 * the newest endpoint fetch's split by product with the dollars. Without a split there is no `breakdown` key.
 */
export function readLimitsView(
  reader: Reader,
  snapshot: Snapshot,
  options: { split: boolean; now: string },
): StatusLimits {
  return readLimitsPriced(reader, snapshot.timezone, {
    now: options.now,
    costs: options.split ? snapshot : null,
  });
}

/** `readLimitsView` for a caller without a whole snapshot: `costs` prices the split, null when there is none to show. */
export function readLimitsPriced(
  reader: Reader,
  timezone: string,
  { now, costs }: { now: string; costs: CostSnapshot | null },
): StatusLimits {
  const limits = readLimitsNow(reader, timezone, { now, oauthUsage: costs !== null });
  const shown = readLimitPlanShown(reader);
  const withPlan = shown === null ? limits : { ...limits, plan: shown.plan, planOrigin: shown.origin };
  const split = costs === null ? null : readLimitBreakdown(reader);
  if (split === null || costs === null) return withPlan;
  const cost = windowCost(reader, costs, { from: split.windowStartedAt, to: split.asOf });
  return { ...withPlan, breakdown: estimateBreakdown(split, cost) };
}

/** One week of the weekly limit with what its usage is worth. */
export interface LimitWeekView extends LimitWeek {
  /** API-equivalent cost of all usage the meter recorded in [startsAt, min(resetsAt, now)), unrounded; null when it cannot know it */
  costUsd: number | null;
  /**
   * The split's price of one point, unrounded: Claude Code's cost over the split's own window (`splitWindow`) divided by
   * Claude Code's points, withheld by the split's own rules (`withheldReason`: under MIN_BASE_PERCENT points, records that
   * start late, unpriced tokens, no cost). So it is the split line's `1% ≈ $…` for that split. Null without a split.
   */
  usdPerPct: number | null;
  /** the week is over: it has reset, or its reset moved and the limit is in another week (`runningWeekOf`) */
  complete: boolean;
  // The four below are always set by `readLimitWeeksView`; optional only so a week built by hand stays one (absent = null).
  /**
   * per hour of the week (0-167, `hourOfWeek`) a counted reading landed in, sorted by hour: the highest of its readings after
   * the last grant inside that hour; `granted`, only in an hour that holds a grant, is the points given back in it. Hours
   * without a counted reading are absent
   */
  curve?: CurvePoint[];
  /** consumption − the previous week's consumption (level + points given back; the peak while no grant); null without a
   * comparable previous week */
  deltaPct?: number | null;
  /** running week only: consumption carried to now − the previous week's at the same hour; null otherwise */
  pacePct?: number | null;
  /** hours from the last reading to the reset, one decimal; null while the reset is ahead */
  stalenessH?: number | null;
}

const HOUR_MS = 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * HOUR_MS;
/** The last hour of a week. */
const LAST_HOUR = 167;
/** A previous week whose reset is more than this before the week's is no previous week: a week was skipped. */
const PREVIOUS_WEEK_MAX_MS = 8 * 24 * HOUR_MS;

/** A difference of percentages without the float tail (55.3 − 40). */
const tidy = (n: number): number => Math.round(n * 1e6) / 1e6;

/**
 * The hour of the week a moment falls in: whole hours since `resetsAt − 7 days`, clamped to 0-167 (a reading before the
 * start of a merged week lands in 0, one after its reset in 167).
 */
export function hourOfWeek(at: string, resetsAt: string): number {
  const hour = Math.floor((Date.parse(at) - (Date.parse(resetsAt) - WEEK_MS)) / HOUR_MS);
  return Math.min(LAST_HOUR, Math.max(0, hour));
}

/** One hour of a week's curve; `granted` only in an hour that holds a grant (the points given back in it). */
export interface CurvePoint {
  hour: number;
  pct: number;
  granted?: number;
}

/** The consumption carried to hour `hour`: `carriedAt` plus the points given back at or before it; null before the first point. */
function consumedAt(curve: readonly CurvePoint[], hour: number): number | null {
  const carried = carriedAt(curve, hour);
  if (carried === null) return null;
  return tidy(curve.reduce((sum, p) => (p.hour <= hour ? sum + (p.granted ?? 0) : sum), carried));
}

/** A week's consumption: its level plus the points given back (the peak while no grant). */
function consumption(week: LimitWeek): number {
  return tidy((week.levelPct ?? week.peakPct) + (week.grantedPct ?? 0));
}

/**
 * The curve of a week, sorted by hour: per hour a counted reading (`segmentReadings`) landed in, the highest of its readings
 * after the last grant inside that hour; an hour that holds grants carries the points given back in it as `granted`.
 */
function curveOf(week: LimitWeek): CurvePoint[] {
  const points = week.points ?? [];
  const { grants, counted } = segmentReadings(points);
  const byHour = new Map<number, { pct: number; granted: number }>();
  let next = 0;
  points.forEach((point, i) => {
    if (counted[i] !== true) return;
    const hour = hourOfWeek(point.at, week.resetsAt);
    const grant = grants[next];
    const held = byHour.get(hour);
    if (grant !== undefined && grant.at === point.at && grant.afterPct === point.pct) {
      next += 1;
      byHour.set(hour, {
        pct: point.pct,
        granted: tidy((held?.granted ?? 0) + grant.beforePct - grant.afterPct),
      });
      return;
    }
    byHour.set(hour, { pct: Math.max(held?.pct ?? point.pct, point.pct), granted: held?.granted ?? 0 });
  });
  return [...byHour]
    .map(([hour, { pct, granted }]) => (granted > 0 ? { hour, pct, granted } : { hour, pct }))
    .sort((a, b) => a.hour - b.hour);
}

/**
 * Weeks whose reset falls on one board-local day are one week (Anthropic moving the reset hour must not make two rows with
 * one key): the reset of the reading that names the week last and the start seven days before it, the highest peak, the
 * readings summed, the points of both oldest first, the split of the week read last, the plan (and its origin) of the later
 * reading that had one.
 */
function mergeSameDay(weeks: LimitWeek[], timezone: string): LimitWeek[] {
  const byDay = new Map<string, LimitWeek>();
  for (const week of weeks) {
    const day = localDay(week.resetsAt, timezone);
    const held = byDay.get(day);
    if (held === undefined) {
      byDay.set(day, { ...week });
      continue;
    }
    const later = (a: string, b: string): string => (a > b ? a : b);
    const earlier = (a: string, b: string): string => (a < b ? a : b);
    const named = (held.named?.at ?? "") > (week.named?.at ?? "") ? held : week;
    const splitFrom =
      held.products === null
        ? week
        : week.products === null || held.lastReadingAt >= week.lastReadingAt
          ? held
          : week;
    // the level and the grants of the merged points: one walk over both weeks' readings, oldest first
    byDay.set(
      day,
      withGrants({
        resetsAt: named.resetsAt,
        startsAt: named.startsAt,
        ...(named.named === undefined ? {} : { named: named.named }),
        peakPct: Math.max(held.peakPct, week.peakPct),
        readings: held.readings + week.readings,
        firstReadingAt: earlier(held.firstReadingAt, week.firstReadingAt),
        lastReadingAt: later(held.lastReadingAt, week.lastReadingAt),
        points: [...(held.points ?? []), ...(week.points ?? [])].sort((a, b) =>
          a.at < b.at ? -1 : a.at > b.at ? 1 : 0,
        ),
        products: splitFrom.products,
        ...(splitFrom.splitWindow === undefined ? {} : { splitWindow: splitFrom.splitWindow }),
        ...planFrom(held, week),
      }),
    );
  }
  return [...byDay.values()];
}

/** The plan of the later of two readings that had one (the same rule as a single week's: the latest reading with a plan). */
function planFrom(
  a: LimitWeek,
  b: LimitWeek,
): { plan?: string; planAt?: string; planOrigin?: LimitWeek["planOrigin"] } {
  const named = [a, b].filter((w) => w.plan !== undefined && w.planAt !== undefined);
  const latest = named.sort((x, y) => (x.planAt ?? "").localeCompare(y.planAt ?? "")).at(-1);
  return latest?.plan === undefined || latest.planAt === undefined
    ? {}
    : {
        plan: latest.plan,
        planAt: latest.planAt,
        ...(latest.planOrigin === undefined ? {} : { planOrigin: latest.planOrigin }),
      };
}

/** The bounds of the week of the weekly limit that `now` falls in, as `readLimitWeeksView` cuts it; null without a reading of it. */
export function runningLimitWeek(
  reader: Reader,
  timezone: string,
  now: string,
): { startsAt: string; resetsAt: string } | null {
  const running = runningWeekOf(mergeSameDay(readLimitWeeks(reader), timezone), now);
  return running === undefined || Date.parse(now) < Date.parse(running.startsAt)
    ? null
    : { startsAt: running.startsAt, resetsAt: running.resetsAt };
}

/** The split's price of one point for a week (see `LimitWeekView.usdPerPct`): the same call and rules as `readLimitsView`. */
function pricePerPoint(reader: Reader, snapshot: Snapshot, week: LimitWeek): number | null {
  const points = week.products?.[CLAUDE_CODE];
  if (week.splitWindow === undefined || points === undefined) return null;
  const { from, to } = week.splitWindow;
  const cost = windowCost(reader, snapshot, { from, to });
  const split: LimitBreakdown = {
    windowStartedAt: from,
    asOf: to,
    rows: [{ key: CLAUDE_CODE, displayName: "Claude Code", percent: 0, percentOfLimit: points }],
  };
  return withheldReason(split, cost) === null ? cost.costUsd / points : null;
}

/** A week without its split (no `products`, no `splitWindow`): what every surface shows without `limits.oauthUsage`. */
function withoutSplit(week: LimitWeek): LimitWeek {
  const { splitWindow: _window, ...rest } = week;
  return { ...rest, products: null };
}

/** A week of the limit as its readings alone tell it. */
export type LimitWeekReadings = Omit<LimitWeekView, "costUsd" | "usdPerPct">;

/** The weeks of the limit, one per board-local end day, oldest first, without their money: the usage is not read. */
export function readLimitWeekReadings(
  reader: Reader,
  timezone: string,
  now: string,
  options: { split: boolean },
): LimitWeekReadings[] {
  const at = Date.parse(now);
  const weeks = readLimitWeeks(reader).map((week) => (options.split ? week : withoutSplit(week)));
  const merged = mergeSameDay(weeks, timezone).sort((a, b) =>
    a.resetsAt < b.resetsAt ? -1 : a.resetsAt > b.resetsAt ? 1 : 0,
  );
  const curves = merged.map(curveOf);
  const running = runningWeekOf(merged, now);
  return merged.map((week, i) => {
    const complete = week !== running;
    const curve = curves[i] ?? [];
    const before = i > 0 ? merged[i - 1] : undefined;
    // the list predecessor, if it reset at most 8 days earlier and is on the same plan (an absent plan is its own value)
    const previous =
      before !== undefined &&
      Date.parse(week.resetsAt) - Date.parse(before.resetsAt) <= PREVIOUS_WEEK_MAX_MS &&
      before.plan === week.plan
        ? { week: before, curve: curves[i - 1] ?? [] }
        : null;
    const hourNow = hourOfWeek(now, week.resetsAt);
    const carriedNow = consumedAt(curve, hourNow);
    const carriedBefore = previous === null ? null : consumedAt(previous.curve, hourNow);
    return {
      ...week,
      complete,
      curve,
      deltaPct: previous === null ? null : tidy(consumption(week) - consumption(previous.week)),
      pacePct:
        complete || carriedNow === null || carriedBefore === null ? null : tidy(carriedNow - carriedBefore),
      stalenessH:
        at >= Date.parse(week.resetsAt)
          ? Math.round((Date.parse(week.resetsAt) - Date.parse(week.lastReadingAt)) / (HOUR_MS / 10)) / 10
          : null,
    };
  });
}

/**
 * The weeks of the limit, one per board-local end day, with their money: the cost of `[startsAt, min(resetsAt, now))` by
 * `windowCost` (the read path the week's split takes; `windowCost` counts the minute of its `to`, so `to` is the last
 * millisecond before the end). Fail-Closed: a week the meter's records do not cover from its start, or one with tokens of a
 * model without a price, has no dollars. Without `split` (= `limits.oauthUsage`) no week has a split or a price per point.
 */
export function readLimitWeeksView(
  reader: Reader,
  snapshot: Snapshot,
  now: string,
  options: { split: boolean },
): LimitWeekView[] {
  const at = Date.parse(now);
  return readLimitWeekReadings(reader, snapshot.timezone, now, options).map((week) => {
    const end = Math.min(Date.parse(week.resetsAt), at);
    const cost = windowCost(reader, snapshot, { from: week.startsAt, to: new Date(end - 1).toISOString() });
    const covered =
      cost.firstRequestAt !== null &&
      Date.parse(cost.firstRequestAt) <= Date.parse(week.startsAt) &&
      cost.unpricedTokens === 0;
    return {
      ...week,
      costUsd: covered ? cost.costUsd : null,
      usdPerPct: pricePerPoint(reader, snapshot, week),
    };
  });
}
