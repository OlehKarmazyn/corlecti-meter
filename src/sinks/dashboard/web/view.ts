import type { PeriodView } from "./model.js";

// The dashboard's table groups and day context: browser-safe (`web/` rules), moved here from `src/rollup/view.ts`.

export interface DashboardGroup {
  name: string;
  /** cents-exact sum of the rows' costs; null when every row of the group is unpriced */
  cost: number | null;
  requests: number;
  prompts: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * The dashboard's table rows: the period's rows grouped by project or model, plus the groups that only have prompts
 * (`prompts` by project display name or by published model id, whichever `by` names). A group with no requests, no prompts and a cost of exactly 0 is left out.
 * Most expensive first, then most prompts, then by name. Kept apart from `groupRows`, which `status.json` publishes.
 */
export function dashboardGroups(
  period: PeriodView,
  by: "project" | "model" | "host",
  prompts: ReadonlyMap<string, number> = new Map(),
): DashboardGroup[] {
  const groups = new Map<string, DashboardGroup & { cents: number; known: boolean }>();
  const open = (name: string) => {
    let group = groups.get(name);
    if (group === undefined) {
      group = {
        name,
        cost: null,
        cents: 0,
        known: false,
        requests: 0,
        prompts: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
      };
      groups.set(name, group);
    }
    return group;
  };
  for (const r of period.rows) {
    const group = open(r[by]);
    if (r.cost_usd !== null) {
      group.cents += Math.round(r.cost_usd * 100);
      group.known = true;
    }
    group.requests += r.requests;
    group.input += r.input;
    group.output += r.output;
    group.cacheRead += r.cache_read;
    group.cacheWrite += r.cache_write;
  }
  for (const [name, count] of prompts) {
    const listed = groups.has(name);
    const group = open(name);
    group.prompts += count;
    if (!listed) group.known = true; // no rows at all: a true zero, not an unknown cost
  }
  const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return [...groups.values()]
    .map(({ cents, known, ...g }) => ({ ...g, cost: known ? cents / 100 : null }))
    .filter((g) => !(g.requests === 0 && g.prompts === 0 && g.cost === 0))
    .sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0) || b.prompts - a.prompts || byName(a.name, b.name));
}

export interface DayContext {
  /** the calendar month's cost from its first day (or the first day of the history) to this day; null when a day of it is unknown */
  monthToDate: number | null;
  /** the average cost of the days before this one inside the history, at most 30 of them; null from fewer than 7 days or an unknown cost */
  average: number | null;
  /** how many days the average is made of */
  windowDays: number;
  /** this day against the average, in percent with one decimal; null when either is unknown or the average is 0 */
  vsAverage: number | null;
  /** the average cost of the 7 days ending on this day; null when one of them is unknown or the history is shorter */
  weekAverage: number | null;
  /** that average against the one of the 7 days before them, in percent with one decimal: is the spend rising or falling; null from fewer than 14 days, an unknown cost or a week before that cost nothing */
  weekTrend: number | null;
}

const AVERAGE_DAYS = 30;
const AVERAGE_MIN_DAYS = 7;

/**
 * What a day of a history looks like against its month and its recent past. `history` holds consecutive days, oldest
 * first, one cost each (null: unknown); everything before the first day has no usage, so it counts as nothing. An unknown
 * cost anywhere in a sum makes the sum unknown (Fail-Closed), and a percent against 0 is not given.
 */
export function dayContext(history: { date: string; cost: number | null }[], index: number): DayContext {
  const day = history[index];
  if (day === undefined) throw new RangeError(`no day at index ${index}`);
  const month = day.date.slice(0, 7);
  const cents = (cost: number | null): number | null => (cost === null ? null : Math.round(cost * 100));
  const sum = (costs: (number | null)[]): number | null => {
    let total = 0;
    for (const cost of costs) {
      const own = cents(cost);
      if (own === null) return null;
      total += own;
    }
    return total;
  };
  const thisMonth = history.slice(0, index + 1).filter((h) => h.date.startsWith(month));
  const monthCents = sum(thisMonth.map((h) => h.cost));
  const before = history.slice(Math.max(0, index - AVERAGE_DAYS), index);
  const beforeCents = before.length < AVERAGE_MIN_DAYS ? null : sum(before.map((h) => h.cost));
  const averageCents = beforeCents === null ? null : beforeCents / before.length;
  const own = cents(day.cost);
  const vsAverage =
    averageCents === null || averageCents === 0 || own === null
      ? null
      : Math.round(((own - averageCents) / averageCents) * 1000) / 10;
  const weekOf = (end: number): number | null => {
    if (end < 6) return null;
    const total = sum(history.slice(end - 6, end + 1).map((h) => h.cost));
    return total === null ? null : total / 7;
  };
  const thisWeek = weekOf(index);
  const lastWeek = index < 13 ? null : weekOf(index - 7);
  const weekTrend =
    thisWeek === null || lastWeek === null || lastWeek === 0
      ? null
      : Math.round(((thisWeek - lastWeek) / lastWeek) * 1000) / 10;
  return {
    weekAverage: thisWeek === null ? null : Math.round(thisWeek) / 100,
    weekTrend,
    monthToDate: monthCents === null ? null : monthCents / 100,
    average: averageCents === null ? null : Math.round(averageCents) / 100,
    windowDays: before.length,
    vsAverage,
  };
}
