import { dayShort, dayText, whenText } from "../../../rules/date-text.js";
import { addDays } from "../../../rules/day.js";
import type { Figures } from "./columns.js";
import { arrowed, compact, dollars, monthName, rangeText } from "./format.js";
import type { PageInput, PeriodView, WindowView } from "./model.js";
import { type DayContext, dayContext } from "./view.js";

// The periods of the page: the five cards, and what each of them, or one day, says about itself. One choice drives the table,
// the details and the marked bars; every text about a comparison or a missing price is made here, once.

export type PeriodId = "today" | "week" | "last30" | "last90" | "last12m";

export const DEFAULT_PERIOD: PeriodId = "week";

export interface PagePeriod {
  id: PeriodId;
  /** the card's name */
  name: string;
  /** after "Where it went, " and "Details, " */
  title: string;
  start: string;
  end: string;
  /** both ends, in words */
  range: string;
  window: WindowView;
  /** the line under the card's figure */
  line: string;
  /** the comparison in full, for the details; null when the period has none */
  comparison: string | null;
  /** the range of the chart below: a bar a day for 30 and 90 days, a bar a month for 12 months */
  chart: "30" | "90" | "12m";
}

export function figuresOf(period: PeriodView): Figures {
  const t = period.totals;
  return {
    cost: t.cost_usd,
    prompts: t.prompts,
    requests: t.requests,
    sessions: t.sessions,
    input: t.tokens.input,
    output: t.tokens.output,
    cacheRead: t.tokens.cache_read,
    cacheWrite: t.tokens.cache_write,
  };
}

/** `a`, `a and b`, `a, b and 3 more`. */
function namesText(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

/** The models of a period that have no price; empty when every token is priced or no row names one. */
function unpricedModels(period: PeriodView): string[] {
  return [...new Set(period.rows.filter((r) => r.unpriced_tokens > 0).map((r) => r.model))].sort();
}

/** What is missing from a period's cost and why; null when everything has a price. */
export function unpricedText(period: PeriodView): string | null {
  const tokens = period.totals.unpriced_tokens;
  if (tokens <= 0) return null;
  const names = unpricedModels(period);
  const whose =
    names.length === 0
      ? "requests without a price"
      : `${namesText(names)}, ${names.length === 1 ? "a model" : "models"} without a price`;
  return `Not in the cost: ≥ ${compact(tokens)} tokens of ${whose}.`;
}

/** Why a period has no comparison, in a few words after `n/a, `. The order is from the period itself to the one before it. */
function noComparison(period: PeriodView, first: string, today: string): string {
  if (period.totals.cost_usd === null || period.totals.unpriced_tokens > 0) {
    const names = unpricedModels(period);
    if (names.length > 0) return `no price for ${namesText(names)}`;
    return period.totals.unpriced_tokens > 0 ? "some requests have no price" : "the cost is not known";
  }
  const { previous_period: label, cost_usd: before } = period.trend;
  const start = label.length === 7 ? `${label}-01` : label;
  // a window that starts on the first day itself is covered, unless the first request came later that day (the limit week)
  if (start < first || (start === first && before === null))
    return `history starts on ${dayShort(first, today)}`;
  return before === null || period.beforeUnpriced ? "requests before it have no price" : "no cost before it";
}

/** `↑ 12.4% vs previous 30 days`, or `n/a, history starts on 5 Nov`. */
function comparisonLine(period: PeriodView, beside: string, first: string, today: string): string {
  const pct = period.trend.cost_change_pct;
  return pct === null ? `n/a, ${noComparison(period, first, today)}` : `${arrowed(pct)} vs ${beside}`;
}

/** The first day of the 12 calendar months that end with the month of `date`. */
function twelveMonthsStart(date: string): string {
  const at = Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1 - 11;
  return `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}-01`;
}

/** Whether any day of the page has a request or a cost: the history the periods are about. */
export function hasUsage(input: PageInput): boolean {
  return input.days.some((d) => d.period.rows.length > 0);
}

/**
 * The window from `start` to the last day as the sum of its day rows, in whole cents. A record of the
 * same days adds up the same cents. `previousDays` before it feed the trend; without that
 * many days of history there is none. Its prompts count from the first day with usage, like its cost; without any usage
 * the prompt-only days are all there is, and they count.
 */
function sumWindow(input: PageInput, start: string, previousDays: number): WindowView {
  const { days } = input;
  const counted = hasUsage(input) ? days : [...(input.promptDays ?? []), ...days];
  const own = counted.filter((d) => d.period.period >= start);
  const last = days[days.length - 1] as WindowView;
  const costOf = (list: readonly WindowView[]): number | null => {
    const known = list.flatMap((d) => (d.period.totals.cost_usd === null ? [] : [d.period.totals.cost_usd]));
    const rows = list.flatMap((d) => d.period.rows);
    // unknown when no day is known or no request has a price: idle days are $0, but they do not make the rest free
    const unknown =
      (known.length === 0 && list.length > 0) || (rows.length > 0 && rows.every((r) => r.cost_usd === null));
    return unknown ? null : known.reduce((a, c) => a + Math.round(c * 100), 0);
  };
  const total = (pick: (p: PeriodView) => number | null): number | null =>
    own.reduce<number | null>((a, d) => {
      const n = pick(d.period);
      return a === null || n === null ? null : a + n;
    }, 0);
  const rows = new Map<string, PeriodView["rows"][number]>();
  const plus = (a: number | null, b: number | null): number | null =>
    a === null && b === null ? null : (Math.round((a ?? 0) * 100) + Math.round((b ?? 0) * 100)) / 100;
  const prompts = new Map<string, number>();
  const modelPrompts = new Map<string, number>();
  for (const day of own) {
    for (const r of day.period.rows) {
      const key = [r.host, r.tool, r.project, r.model].join("\u0000");
      const held = rows.get(key);
      rows.set(
        key,
        held === undefined
          ? r
          : {
              ...held,
              requests: held.requests + r.requests,
              cost_usd: plus(held.cost_usd, r.cost_usd),
              cost_logged_usd: plus(held.cost_logged_usd, r.cost_logged_usd),
              input: held.input + r.input,
              output: held.output + r.output,
              cache_read: held.cache_read + r.cache_read,
              cache_write: held.cache_write + r.cache_write,
              unpriced_tokens: held.unpriced_tokens + r.unpriced_tokens,
            },
      );
    }
    for (const [name, n] of day.prompts) prompts.set(name, (prompts.get(name) ?? 0) + n);
    for (const [name, n] of day.modelPrompts) modelPrompts.set(name, (modelPrompts.get(name) ?? 0) + n);
  }
  const previousStart = addDays(start, -previousDays);
  const first = days[0]?.period.period ?? start;
  const earlier = days.filter((d) => d.period.period >= previousStart && d.period.period < start);
  const before = costOf(earlier);
  const cost = costOf(own);
  const unpriced = (list: readonly WindowView[]): boolean =>
    list.some((d) => d.period.totals.unpriced_tokens > 0);
  return {
    prompts,
    modelPrompts,
    period: {
      ...last.period,
      period: start,
      kind: "last30",
      totals: {
        ...last.period.totals,
        cost_usd: cost === null ? null : cost / 100,
        requests: total((p) => p.totals.requests) ?? 0,
        prompts: total((p) => p.totals.prompts),
        sessions: total((p) => p.totals.sessions),
        tokens: {
          input: total((p) => p.totals.tokens.input) ?? 0,
          output: total((p) => p.totals.tokens.output) ?? 0,
          cache_read: total((p) => p.totals.tokens.cache_read) ?? 0,
          cache_write: total((p) => p.totals.tokens.cache_write) ?? 0,
        },
        unpriced_tokens: total((p) => p.totals.unpriced_tokens) ?? 0,
        projects: new Set([...rows.values()].map((r) => r.project)).size,
      },
      rows: [...rows.values()],
      days: own.flatMap((d) => d.period.days),
      trend: {
        previous_period: previousStart,
        cost_usd: before === null ? null : before / 100,
        requests: 0,
        cost_change_pct:
          previousStart >= first &&
          cost !== null &&
          before !== null &&
          before > 0 &&
          !unpriced(own) &&
          !unpriced(earlier)
            ? Math.round(((cost - before) / before) * 1000) / 10
            : null,
      },
      ...(unpriced(earlier) ? { beforeUnpriced: true } : {}),
    },
  };
}

/** The five periods of the page, in card order. */
export function pagePeriods(input: PageInput): PagePeriod[] {
  const { days, tz } = input;
  const now = days[days.length - 1] as WindowView;
  const today = now.period.period;
  const first = days[0]?.period.period ?? today;
  const context = dayContext(
    days.map((d) => ({ date: d.period.period, cost: d.period.totals.cost_usd })),
    days.length - 1,
  );
  const used = hasUsage(input);
  /** both ends of a period's figures: never a date before the history */
  const ends = (start: string): string => rangeText(used && first > start ? first : start, today);
  const compared = (window: WindowView, beside: string): Pick<PagePeriod, "line" | "comparison"> => {
    const line = comparisonLine(window.period, beside, first, today);
    return { line, comparison: line };
  };
  const week = input.week;
  const weekStart = week?.startDay ?? addDays(today, -6);
  const limitWeek: PagePeriod =
    week === undefined
      ? {
          id: "week",
          name: "7 days",
          title: "last 7 days, today included",
          start: weekStart,
          end: today,
          range: `${ends(weekStart)}, today included`,
          window: input.last7,
          ...compared(input.last7, "previous 7 days"),
          chart: "30",
        }
      : {
          id: "week",
          name: "This limit week",
          title:
            week.exact && week.startsAt !== null
              ? `since the reset on ${whenText(week.startsAt, tz, today)}`
              : `whole days since ${dayText(week.startDay, today)}`,
          start: weekStart,
          end: today,
          range: ends(weekStart),
          window: week.window,
          ...compared(week.window, week.exact ? "last week so far" : "the same days a week before"),
          chart: "30",
        };
  const last90 = sumWindow(input, addDays(today, -89), 90);
  const yearStart = twelveMonthsStart(today);
  const last12m = sumWindow(input, yearStart, 365);
  // a history that begins inside the 12 months is not called 12 months
  const short = used && first > yearStart;
  return [
    {
      id: "today",
      name: "Today",
      title: "today",
      start: today,
      end: today,
      range: rangeText(today, today),
      window: now,
      line: context.average === null ? "so far" : `so far · usual day ${dollars(context.average)}`,
      comparison: null,
      chart: "30",
    },
    limitWeek,
    {
      id: "last30",
      name: "30 days",
      title: "last 30 days",
      start: addDays(today, -29),
      end: today,
      range: ends(addDays(today, -29)),
      window: input.last30,
      ...compared(input.last30, "previous 30 days"),
      chart: "30",
    },
    {
      id: "last90",
      name: "90 days",
      title: "last 90 days",
      start: addDays(today, -89),
      end: today,
      range: ends(addDays(today, -89)),
      window: last90,
      ...compared(last90, "previous 90 days"),
      chart: "90",
    },
    {
      id: "last12m",
      name: short ? "All history" : "12 months",
      title: short
        ? `all history, since ${dayShort(first, today)}`
        : `last 12 months, since ${monthName(yearStart)}`,
      start: yearStart,
      end: today,
      range: short ? ends(yearStart) : `since ${dayShort(yearStart, today)}`,
      window: last12m,
      line:
        last12m.period.totals.prompts === null
          ? "n/a prompts"
          : `${last12m.period.totals.prompts.toLocaleString("en-US")} ${last12m.period.totals.prompts === 1 ? "prompt" : "prompts"}`,
      comparison: null,
      chart: "12m",
    },
  ];
}

/** A day against the day before it, its recent weeks and its month, each as a name and a value; an unknown one says why. */
export function dayComparisons(
  period: PeriodView,
  c: DayContext,
  first: string,
  today: string,
): [string, string][] {
  const change = period.trend.cost_change_pct;
  // this day's own cost is a part: no percentage and no average with it
  const partial = period.totals.cost_usd === null || period.totals.unpriced_tokens > 0;
  const unknown = (needed: number): string =>
    partial
      ? `n/a, ${noComparison(period, first, today)}`
      : period.period < addDays(first, needed)
        ? `n/a, history starts on ${dayShort(first, today)}`
        : "n/a, a day without a price or without cost";
  return [
    [
      period.period === today ? "Against the day before, so far" : "Against the day before",
      change === null ? `n/a, ${noComparison(period, first, today)}` : arrowed(change),
    ],
    [
      `Against the average of the ${c.windowDays} days before`,
      partial || c.vsAverage === null || c.average === null
        ? unknown(7)
        : `${arrowed(c.vsAverage)}, ${dollars(c.average)} a day`,
    ],
    [
      "7-day average against the week before it",
      partial || c.weekTrend === null || c.weekAverage === null
        ? unknown(13)
        : `${arrowed(c.weekTrend)}, ${dollars(c.weekAverage)} a day`,
    ],
    [`${monthName(period.period)} up to this day`, dollars(c.monthToDate)],
  ];
}
