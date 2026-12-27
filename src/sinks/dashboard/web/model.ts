import type { Cell, DashboardData, DashboardLimitWeek, Row, Slot } from "../../../contract/dashboard.js";
import type {
  CostBasisLabel,
  PeriodDay,
  PeriodRow,
  PeriodSource,
  PeriodTotals,
  Trend,
  UsageKind,
} from "../../../contract/period.js";
import type { StatusLimitBreakdownRow, StatusLimits } from "../../../contract/status.js";
import { addDays, localDay, monthOf } from "../../../rules/day.js";
import { windowOver } from "../../../rules/reset.js";

import { runningWeek } from "../../../rules/week.js";

/** A day of a `PeriodView`: `prompts` is null when the activity table is absent. */
export type PeriodViewDay = Omit<PeriodDay, "prompts"> & { prompts: number | null };

/** The totals of a `PeriodView`: `prompts` and `sessions` are null when their table is absent (the page says n/a). */
export type PeriodViewTotals = Omit<PeriodTotals, "prompts" | "sessions"> & {
  prompts: number | null;
  sessions: number | null;
};

/** The subset of a `PeriodObject` the renderer reads; a `PeriodObject` is assignable to it. */
export interface PeriodView {
  period: string;
  kind: UsageKind;
  tz: string;
  sources: PeriodSource[];
  totals: PeriodViewTotals;
  rows: PeriodRow[];
  days: PeriodViewDay[];
  trend: Trend;
  /** the period before has requests without a price: its cost is a part, so there is no percentage against it */
  beforeUnpriced?: true;
}

/** A window of the page: its period view and its prompts per project and per model. */
export interface WindowView {
  period: PeriodView;
  /** prompts per project display name */
  prompts: ReadonlyMap<string, number>;
  /** prompts per published model id that answered them; `NO_REPLY` (the empty string) for those no request answered */
  modelPrompts: ReadonlyMap<string, number>;
}

/** One week of the weekly plan limit; money in dollars. */
export interface WeekView {
  weekEnd: string;
  weekStart: string;
  peakPct: number;
  costUsd: number | null;
  usdPerPct: number | null;
  complete: boolean;
  readings: number;
  lastReadingAt: string;
  plan: string | null;
  /** the week's first reading, to the minute, as published; null on an older board without the column */
  firstReadingAt: string | null;
  /** peak − the previous week's peak, points, as published (null across plans, without a previous week, or on an older board) */
  deltaPct: number | null;
  /**
   * the running week's carried value at the hour it was published − the previous week's at that hour, points, as published
   * (the page has no clock: it is the publisher's hour); null for a complete week, across plans, or on an older board
   */
  pacePct: number | null;
  /** a complete week's hours from its last reading to the reset, as published; null for the running week or an older board */
  stalenessH: number | null;
  /** where the week's plan came from, as published; null without a plan, on an older board, or for any other word */
  planOrigin: PlanOriginWord | null;
  /**
   * the week's readings per hour of the week (0-167), the highest of each hour after its last grant, sorted by hour: only
   * hours a reading landed in (carry forward with `carriedAt`, never 0); `granted`, only in an hour that holds a grant, is
   * the points given back in it (`granted_pct`). Null when the week has no `limitCurve` row: the table is switched off or
   * absent, or the week is past the 8 kept weeks; it never means "no readings"
   */
  curve: WeekCurvePoint[] | null;
  /** the week's start instant (`at` − `hour` of its first `limitCurve` row); null exactly when `curve` is */
  startsAt: string | null;
  /** the level of the week's last segment (`level_pct`), as published; absent (or null) on an older board: read `peakPct` */
  levelPct?: number | null;
  /** points of the limit given back in the week (`granted_pct`), as published; absent (or null) on an older board: 0 */
  grantedPct?: number | null;
}

/** The two words a plan's origin may be. */
export type PlanOriginWord = "claude_code" | "user";

/** One hour of a week's published curve; `granted` only in an hour that holds a grant. */
export interface WeekCurvePoint {
  hour: number;
  pct: number;
  granted?: number;
}

/**
 * The running limit week as a period of the page. `exact`: counted from the reset to the minute (the local page's own field);
 * else the whole local days since the day of the reset (a board carries no finer rows). `window.period.trend` compares it with
 * the week before up to the same hour (exact) or over the same days.
 */
export interface LimitWeekWindow {
  window: WindowView;
  exact: boolean;
  startDay: string;
  /** the reset it started at; null on a board that names only the day */
  startsAt: string | null;
}

export interface PageInput {
  /** one window per local day from the first data day to today, oldest first; the last one is today */
  days: WindowView[];
  /** the days before the first of `days` that have prompts, oldest first: they count in every window; absent when none */
  promptDays?: WindowView[];
  last7: WindowView;
  last30: WindowView;
  /** one month per calendar month from the first data month, the last 12 at most, oldest first */
  months: PeriodView[];
  /** the moment the page's data is from (`asOf.at`); null when the store was never read */
  lastIngestAt: string | null;
  tz: string;
  host: string;
  /** the plan limit windows now; absent while the `limitsNow` table is */
  limits?: StatusLimits;
  /** the weeks of the weekly limit, oldest first; absent while the `limits` table is */
  limitWeeks?: WeekView[];
  /** the running limit week as a period; absent when no running week is known (the page then offers 7 days) */
  week?: LimitWeekWindow;
  /** which tables the page has rows of */
  has: Record<Slot, boolean>;
  asOf: DashboardData["asOf"];
  skipped: Partial<Record<Slot, number>>;
  refused: Partial<Record<Slot, string>>;
  /** the local page's settings (`DashboardData.settings`), passed through as they are; absent in the artifact */
  settings?: DashboardData["settings"];
  /** the local page: whether Claude Code's status line reports to Meter (`DashboardData.statusLine`); absent in the artifact */
  statusLine?: boolean;
  /** the local page's boards (`DashboardData.boards`), passed through; absent in the artifact */
  boards?: DashboardData["boards"];
  /** the local page's folder split per project (`DashboardData.folders`), passed through; absent in the artifact */
  folders?: DashboardData["folders"];
  /** the local page's 5-hour windows (`DashboardData.windows`), passed through; absent in the artifact */
  windows?: DashboardData["windows"];
}

// ---- from rows to the page's input -------------------------------------------------------------------------------------
// Pure: no DOM, no clock (`today` comes in). Money is summed in whole cents and divided by 100 once.

const DAY_LENGTH = 86_400_000;
const DATE_FORMAT = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar date of 1970 or later: it survives a day forward and back (`0050-06-01` reads as 1950 and does not). */
function isRealDate(date: string): boolean {
  return DATE_FORMAT.test(date) && date >= "1970-01-01" && addDays(addDays(date, 1), -1) === date;
}
const BASIS_LABELS: ReadonlySet<string> = new Set(["cc_allocated", "logged_calibrated", "logged", "mixed"]);
const LIMIT_WINDOW_ORDER = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"];
const PRODUCT_COLUMNS: readonly (readonly [string, string, string])[] = [
  ["claude_code", "claude_code_pct", "Claude Code"],
  ["cowork", "cowork_pct", "Cowork"],
  ["chat", "chat_pct", "Chats"],
  ["other", "other_pct", "Other"],
];
/** The key of the prompts that no request answered (`NO_REPLY` of `src/rollup/rollup.ts`). */
export const NO_REPLY_KEY = "";
const UNKNOWN_HOST = "unknown";
const SLOTS: readonly Slot[] = ["usage", "activity", "prompts", "hours", "limits", "limitsNow", "limitCurve"];

const textOf = (c: Cell | undefined): string | null => (typeof c === "string" ? c : null);
const numberOf = (c: Cell | undefined): number | null =>
  typeof c === "number" && Number.isFinite(c) ? c : null;
const countOf = (c: Cell | undefined): number => numberOf(c) ?? 0;
const ordinal = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const toDollars = (cents: number | null): number | null => (cents === null ? null : cents / 100);

/** One usage row, read. `cost` and `logged` are whole cents; null: unknown. */
interface UsageRec {
  date: string;
  host: string;
  tool: string;
  project: string;
  model: string;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  unpriced: number;
  cost: number | null;
  logged: number | null;
  basis: CostBasisLabel | null;
}

/** A usage row as read; null when a cell the page needs is missing or not of its kind. */
function usageRec(r: Row): UsageRec | null {
  const date = textOf(r.date);
  const host = textOf(r.host);
  const tool = textOf(r.tool);
  const project = textOf(r.project);
  const modelId = textOf(r.model);
  if (
    date === null ||
    !isRealDate(date) ||
    host === null ||
    tool === null ||
    project === null ||
    modelId === null
  )
    return null;
  const basis = textOf(r.cost_basis);
  return {
    date,
    host,
    tool,
    project,
    model: modelId,
    requests: countOf(r.requests),
    input: countOf(r.input),
    output: countOf(r.output),
    cacheRead: countOf(r.cache_read),
    cacheWrite: countOf(r.cache_write),
    unpriced: countOf(r.unpriced_tokens),
    cost: numberOf(r.cost_usd),
    logged: numberOf(r.cost_logged_usd),
    basis: basis !== null && BASIS_LABELS.has(basis) ? (basis as CostBasisLabel) : null,
  };
}

/** Rows merged by host, tool, project and model. */
interface UsageSum {
  host: string;
  tool: string;
  project: string;
  model: string;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  unpriced: number;
  cost: number;
  costKnown: boolean;
  logged: number;
  loggedKnown: boolean;
  bases: Set<CostBasisLabel>;
}

function mergeUsage(recs: UsageRec[]): UsageSum[] {
  const sums = new Map<string, UsageSum>();
  for (const r of recs) {
    const key = [r.host, r.tool, r.project, r.model].join("\u0000");
    let sum = sums.get(key);
    if (sum === undefined) {
      sum = {
        host: r.host,
        tool: r.tool,
        project: r.project,
        model: r.model,
        requests: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        unpriced: 0,
        cost: 0,
        costKnown: false,
        logged: 0,
        loggedKnown: false,
        bases: new Set(),
      };
      sums.set(key, sum);
    }
    sum.requests += r.requests;
    sum.input += r.input;
    sum.output += r.output;
    sum.cacheRead += r.cacheRead;
    sum.cacheWrite += r.cacheWrite;
    sum.unpriced += r.unpriced;
    if (r.cost !== null) {
      sum.cost += r.cost;
      sum.costKnown = true;
    }
    if (r.logged !== null) {
      sum.logged += r.logged;
      sum.loggedKnown = true;
    }
    if (r.basis !== null) sum.bases.add(r.basis);
  }
  return [...sums.entries()].sort(([a], [b]) => ordinal(a, b)).map(([, sum]) => sum);
}

function basisOfSums(sums: UsageSum[]): CostBasisLabel {
  const all = new Set<CostBasisLabel>();
  for (const s of sums) for (const b of s.bases) all.add(b);
  if (all.size === 0) return "logged";
  const [only] = [...all];
  return all.size === 1 && only !== undefined ? only : "mixed";
}

/** Whole cents of the sums, or null when the cost is unknown: nothing was read, or every row of them is unpriced. */
function centsOf(sums: UsageSum[], unknown: boolean, field: "cost" | "logged"): number | null {
  if (unknown) return null;
  const known = field === "cost" ? (s: UsageSum) => s.costKnown : (s: UsageSum) => s.loggedKnown;
  if (sums.length > 0 && sums.every((s) => !known(s))) return null;
  return sums.reduce((a, s) => a + (known(s) ? s[field] : 0), 0);
}

function rowOf(sum: UsageSum, unknown: boolean): PeriodRow {
  const basis = sum.bases.size === 0 ? null : basisOfSums([sum]);
  return {
    host: sum.host,
    tool: sum.tool,
    project: sum.project,
    model: sum.model,
    requests: sum.requests,
    cost_usd: unknown || !sum.costKnown ? null : sum.cost / 100,
    cost_logged_usd: unknown || !sum.loggedKnown ? null : sum.logged / 100,
    input: sum.input,
    output: sum.output,
    cache_read: sum.cacheRead,
    cache_write: sum.cacheWrite,
    unpriced_tokens: sum.unpriced,
    ...(basis === null ? {} : { cost_basis: basis }),
  };
}

interface ActivityDay {
  prompts: number;
  sessions: number | null;
}

interface PromptDay {
  project: Map<string, number>;
  model: Map<string, number>;
}

export function model(data: DashboardData): PageInput {
  const unknown = data.asOf.at === null;
  const skipped: Partial<Record<Slot, number>> = { ...data.skipped };
  const ignore = (slot: Slot): void => {
    skipped[slot] = (skipped[slot] ?? 0) + 1;
  };
  const rowsOf = (slot: Slot): Row[] | undefined =>
    data.refused[slot] === undefined ? data[slot] : undefined;
  const has = Object.fromEntries(SLOTS.map((slot) => [slot, rowsOf(slot) !== undefined])) as Record<
    Slot,
    boolean
  >;

  const usageByDate = new Map<string, UsageRec[]>();
  for (const r of rowsOf("usage") ?? []) {
    const rec = usageRec(r);
    if (rec === null || rec.date > data.today) {
      ignore("usage");
      continue;
    }
    usageByDate.set(rec.date, [...(usageByDate.get(rec.date) ?? []), rec]);
  }

  const activityByDate = new Map<string, ActivityDay>();
  const activityHosts = new Set<string>();
  // the activity table carries the sessions column: some row has a figure (an absent column reads as null cells)
  let activityHasSessions = false;
  for (const r of rowsOf("activity") ?? []) {
    const date = textOf(r.date);
    if (date === null || !isRealDate(date)) {
      ignore("activity");
      continue;
    }
    const host = textOf(r.host);
    if (host !== null) activityHosts.add(host);
    const held = activityByDate.get(date) ?? { prompts: 0, sessions: null };
    const sessions = numberOf(r.sessions);
    if (sessions !== null) activityHasSessions = true;
    activityByDate.set(date, {
      prompts: held.prompts + countOf(r.prompts),
      sessions: sessions === null ? held.sessions : (held.sessions ?? 0) + sessions,
    });
  }

  const promptsByDate = new Map<string, PromptDay>();
  for (const r of rowsOf("prompts") ?? []) {
    const date = textOf(r.date);
    const kind = textOf(r.kind);
    if (date === null || !isRealDate(date) || (kind !== "project" && kind !== "model")) {
      ignore("prompts");
      continue;
    }
    const day = promptsByDate.get(date) ?? { project: new Map(), model: new Map() };
    const name = textOf(r.name) ?? (kind === "model" ? NO_REPLY_KEY : UNKNOWN_HOST);
    const counts = kind === "project" ? day.project : day.model;
    counts.set(name, (counts.get(name) ?? 0) + countOf(r.prompts));
    promptsByDate.set(date, day);
  }

  const hoursByDate = new Map<string, number[]>();
  for (const r of rowsOf("hours") ?? []) {
    const date = textOf(r.date);
    if (date === null || !isRealDate(date)) {
      ignore("hours");
      continue;
    }
    const hours = hoursByDate.get(date) ?? new Array<number>(24).fill(0);
    for (let h = 0; h < 24; h++) hours[h] = (hours[h] ?? 0) + countOf(r[`h${String(h).padStart(2, "0")}`]);
    hoursByDate.set(date, hours);
  }

  const usageHosts = [...new Set([...usageByDate.values()].flat().map((r) => r.host))].sort(ordinal);
  const host = [...activityHosts].sort(ordinal)[0] ?? usageHosts[0] ?? UNKNOWN_HOST;

  // the page's days start at the first day with a usage row; a prompt-only day before it has no cost or request to show
  const known = [...usageByDate.keys()].sort(ordinal);
  const today = data.today;
  const firstDay = known[0] !== undefined && known[0] < today ? known[0] : today;
  // a rolling window counts its prompts from the first day with usage (the rule of `rollup`); without any usage, all of them
  const promptsFrom = (start: string): string =>
    known[0] !== undefined && known[0] > start ? known[0] : start;

  const datesIn = (start: string, end: string): string[] => {
    const dates: string[] = [];
    for (let date = start; date <= end && dates.length < 40_000; date = addDays(date, 1)) dates.push(date);
    return dates;
  };
  const recsIn = (start: string, end: string): UsageRec[] =>
    datesIn(start, end).flatMap((d) => usageByDate.get(d) ?? []);
  const mapsIn = (
    start: string,
    end: string,
  ): { project: Map<string, number>; model: Map<string, number> } => {
    const merged = { project: new Map<string, number>(), model: new Map<string, number>() };
    for (const date of datesIn(start, end)) {
      const day = promptsByDate.get(date);
      if (day === undefined) continue;
      for (const [name, n] of day.project) merged.project.set(name, (merged.project.get(name) ?? 0) + n);
      for (const [name, n] of day.model) merged.model.set(name, (merged.model.get(name) ?? 0) + n);
    }
    return merged;
  };

  const dayViews = new Map<string, PeriodViewDay>();
  const dayView = (date: string): PeriodViewDay => {
    let view = dayViews.get(date);
    if (view === undefined) {
      const sums = mergeUsage(usageByDate.get(date) ?? []);
      const cost = centsOf(sums, unknown, "cost");
      const logged = centsOf(sums, unknown, "logged");
      view = {
        date,
        cost_usd: cost === null ? null : cost / 100,
        cost_logged_usd: logged === null ? null : logged / 100,
        requests: sums.reduce((a, s) => a + s.requests, 0),
        prompts: has.activity ? (activityByDate.get(date)?.prompts ?? 0) : null,
        by_hour: hoursByDate.get(date) ?? new Array<number>(24).fill(0),
        rows: sums.map((s) => rowOf(s, unknown)),
      };
      dayViews.set(date, view);
    }
    return view;
  };
  const isActive = (date: string): boolean =>
    date >= firstDay &&
    (usageByDate.has(date) || (activityByDate.get(date)?.prompts ?? 0) > 0 || hoursByDate.has(date));

  const periodOf = (
    kind: PeriodView["kind"],
    label: string,
    start: string,
    end: string,
    previous: { label: string; start: string; end: string },
  ): PeriodView => {
    const sums = mergeUsage(recsIn(start, end));
    const cost = centsOf(sums, unknown, "cost");
    const logged = centsOf(sums, unknown, "logged");
    const dates = datesIn(start, end);
    // a day without an activity row, in a table that has the sessions column, had no prompt and no session start: 0, not unknown
    const activity = dates.flatMap((d) => {
      const day = activityByDate.get(d);
      if (day !== undefined) return [day];
      return activityHasSessions ? [{ prompts: 0, sessions: 0 }] : [];
    });
    const sessionDays = activity.filter((a) => a.sessions !== null);
    const before = mergeUsage(recsIn(previous.start, previous.end));
    const beforeCost = centsOf(before, unknown, "cost");
    const beforeCents = beforeCost ?? 0;
    const hosts = [...new Set(sums.map((s) => s.host))].sort(ordinal);
    const sources = (
      hosts.length === 0
        ? [host]
        : [host, ...hosts.filter((h) => h !== host)].filter((h) => hosts.includes(h))
    ).map((h) => ({ host: h, tool: "claude_code", coverage: "full" as const }));
    return {
      period: label,
      kind,
      tz: data.tz,
      sources,
      totals: {
        cost_usd: toDollars(cost),
        cost_logged_usd: toDollars(logged),
        cost_basis: basisOfSums(sums),
        requests: sums.reduce((a, s) => a + s.requests, 0),
        prompts: has.activity
          ? datesIn(kind === "last7" || kind === "last30" ? promptsFrom(start) : start, end).reduce(
              (a, d) => a + (activityByDate.get(d)?.prompts ?? 0),
              0,
            )
          : null,
        tokens: {
          input: sums.reduce((a, s) => a + s.input, 0),
          output: sums.reduce((a, s) => a + s.output, 0),
          cache_read: sums.reduce((a, s) => a + s.cacheRead, 0),
          cache_write: sums.reduce((a, s) => a + s.cacheWrite, 0),
        },
        unpriced_tokens: sums.reduce((a, s) => a + s.unpriced, 0),
        sessions:
          has.activity && sessionDays.length > 0 && sessionDays.length === activity.length
            ? sessionDays.reduce((a, d) => a + (d.sessions ?? 0), 0)
            : null,
        projects: new Set(sums.map((s) => s.project)).size,
      },
      rows: sums.map((s) => rowOf(s, unknown)),
      days: dates.filter(isActive).map(dayView),
      trend: {
        previous_period: previous.label,
        cost_usd: toDollars(beforeCost),
        requests: before.reduce((a, s) => a + s.requests, 0),
        // unknown on either side is unknown, never a change against 0 or against days before the first one, and a cost
        // without some requests' price is a part, never a side of a comparison: the rule of
        // `rollup` in src/rollup/rollup.ts (the page cannot import it; the parity test holds the two together)
        cost_change_pct:
          previous.start >= firstDay &&
          cost !== null &&
          beforeCost !== null &&
          beforeCents > 0 &&
          ![...sums, ...before].some((s) => s.unpriced > 0)
            ? Math.round(((cost - beforeCents) / beforeCents) * 1000) / 10
            : null,
      },
      ...(before.some((s) => s.unpriced > 0) ? { beforeUnpriced: true } : {}),
    };
  };

  const windowOf = (view: PeriodView, start: string, end: string): WindowView => {
    const maps = mapsIn(start, end);
    return { period: view, prompts: maps.project, modelPrompts: maps.model };
  };
  const rolling = (kind: "last7" | "last30", length: number): WindowView => {
    const start = addDays(today, 1 - length);
    const previousStart = addDays(start, -length);
    return windowOf(
      periodOf(kind, start, start, today, {
        label: previousStart,
        start: previousStart,
        end: addDays(start, -1),
      }),
      promptsFrom(start),
      today,
    );
  };

  const dayWindow = (date: string): WindowView => {
    const before = addDays(date, -1);
    return windowOf(
      periodOf("day", date, date, date, { label: before, start: before, end: before }),
      date,
      date,
    );
  };
  const days = datesIn(firstDay, today).map(dayWindow);
  const promptDays = [...new Set([...activityByDate.keys(), ...promptsByDate.keys()])]
    .filter((date) => date < firstDay)
    .sort(ordinal)
    .map(dayWindow);

  const firstMonth = monthOf(firstDay);
  const lastMonth = monthOf(today);
  const monthRange = (month: string): { start: string; end: string } => {
    const [y = 0, m = 1] = month.split("-").map(Number);
    const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
    return { start: `${month}-01`, end: addDays(next, -1) };
  };
  const months: PeriodView[] = [];
  for (let i = 11; i >= 0; i--) {
    const at = Number(lastMonth.slice(0, 4)) * 12 + Number(lastMonth.slice(5, 7)) - 1 - i;
    const month = `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}`;
    if (month < firstMonth) continue;
    const previousAt = at - 1;
    const previous = `${Math.floor(previousAt / 12)}-${String((previousAt % 12) + 1).padStart(2, "0")}`;
    months.push(
      periodOf("month", month, monthRange(month).start, monthRange(month).end, {
        label: previous,
        ...monthRange(previous),
      }),
    );
  }

  const limits = has.limitsNow ? limitsOf(rowsOf("limitsNow") ?? [], () => ignore("limitsNow")) : undefined;
  const curves = has.limitCurve
    ? curvesOf(rowsOf("limitCurve") ?? [], () => ignore("limitCurve"))
    : new Map<string, WeekCurve>();
  const limitWeeks = has.limits
    ? weeksOf(rowsOf("limits") ?? [], unknown, curves, () => ignore("limits"))
    : undefined;

  /** The running limit week on a board: the whole days since the reset's day, against the same days a week before. */
  const boardWeek = (): LimitWeekWindow | undefined => {
    const start = runningWeekStart(limitWeeks, limits, data);
    if (start === null) return undefined;
    const previous = { start: addDays(start.day, -7), end: addDays(today, -7) };
    const view = periodOf("last7", start.day, start.day, today, { label: previous.start, ...previous });
    return {
      window: windowOf(view, promptsFrom(start.day), today),
      exact: false,
      startDay: start.day,
      startsAt: start.at,
    };
  };
  const week =
    data.limitWeek !== undefined
      ? exactWeek(data.limitWeek, data.tz, host)
      : data.asOf.source === "board"
        ? boardWeek()
        : undefined;

  const last7 = rolling("last7", 7);
  const last30 = rolling("last30", 30);
  return {
    days,
    ...(promptDays.length === 0 ? {} : { promptDays }),
    last7,
    last30,
    months,
    lastIngestAt: data.asOf.at,
    tz: data.tz,
    host,
    ...(limits === undefined
      ? {}
      : { limits: data.limitIdle === undefined ? limits : { ...limits, idle: data.limitIdle } }),
    ...(limitWeeks === undefined ? {} : { limitWeeks }),
    ...(week === undefined ? {} : { week }),
    has,
    asOf: data.asOf,
    skipped,
    refused: { ...data.refused },
    ...(data.settings === undefined ? {} : { settings: data.settings }),
    ...(data.statusLine === undefined ? {} : { statusLine: data.statusLine }),
    ...(data.boards === undefined ? {} : { boards: data.boards }),
    ...(data.folders === undefined ? {} : { folders: data.folders }),
    ...(data.windows === undefined ? {} : { windows: data.windows }),
  };
}

/** The day and, when known, the instant the running week of the weekly limit started at; null when its reset has passed or none is known. */
function runningWeekStart(
  weeks: readonly WeekView[] | undefined,
  limits: StatusLimits | undefined,
  data: DashboardData,
): { day: string; at: string | null } | null {
  const at = data.asOf.at;
  if (at === null) return null;
  const resetsAt = limits?.windows.find((w) => w.window === "seven_day")?.resetsAt ?? null;
  if (resetsAt !== null) {
    if (windowOver(resetsAt, Date.parse(at))) return null;
    const start = new Date(Date.parse(resetsAt) - 7 * DAY_LENGTH).toISOString();
    return { day: localDay(start, data.tz), at: start };
  }
  const week = runningWeek(limits, weeks, data.tz);
  if (week === null || week.complete || week.weekEnd < data.today) return null;
  return { day: week.weekStart, at: week.startsAt };
}

/** The local page's limit week, counted from the reset: its own rows, merged like every other window's. */
function exactWeek(week: DashboardLimitWeek, tz: string, host: string): LimitWeekWindow {
  const startDay = localDay(week.startsAt, tz);
  const sums = mergeUsage(week.usage.flatMap((r) => usageRec(r) ?? []));
  const cost = centsOf(sums, false, "cost");
  const logged = centsOf(sums, false, "logged");
  const total = (pick: (s: UsageSum) => number): number => sums.reduce((a, s) => a + pick(s), 0);
  const rows = sums.map((s) => rowOf(s, false));
  const requests = total((s) => s.requests);
  const prompts = new Map<string, number>();
  const modelPrompts = new Map<string, number>();
  for (const r of week.prompts) {
    const name = textOf(r.name) ?? NO_REPLY_KEY;
    const counts = textOf(r.kind) === "project" ? prompts : modelPrompts;
    counts.set(name, (counts.get(name) ?? 0) + countOf(r.prompts));
  }
  const before = week.previousCents;
  const day: PeriodViewDay = {
    date: startDay,
    cost_usd: toDollars(cost),
    cost_logged_usd: toDollars(logged),
    requests,
    prompts: week.promptCount,
    by_hour: week.hours,
    rows,
  };
  return {
    exact: true,
    startDay,
    startsAt: week.startsAt,
    window: {
      prompts,
      modelPrompts,
      period: {
        period: startDay,
        kind: "last7",
        tz,
        sources: [{ host, tool: "claude_code", coverage: "full" }],
        totals: {
          cost_usd: toDollars(cost),
          cost_logged_usd: toDollars(logged),
          cost_basis: basisOfSums(sums),
          requests,
          prompts: week.promptCount,
          tokens: {
            input: total((s) => s.input),
            output: total((s) => s.output),
            cache_read: total((s) => s.cacheRead),
            cache_write: total((s) => s.cacheWrite),
          },
          unpriced_tokens: total((s) => s.unpriced),
          sessions: week.sessions,
          projects: new Set(sums.map((s) => s.project)).size,
        },
        rows,
        days: [day],
        trend: {
          previous_period: addDays(startDay, -7),
          cost_usd: toDollars(before),
          requests: 0,
          cost_change_pct:
            cost !== null && before !== null && before > 0 && total((s) => s.unpriced) === 0
              ? Math.round(((cost - before) / before) * 1000) / 10
              : null,
        },
      },
    },
  };
}

/** The windows of the newest fetch, with the product split of the `seven_day` row; `skip` is told of every row it cannot read. */
function limitsOf(rows: Row[], skip: () => void): StatusLimits {
  const readable = rows.flatMap((r) => {
    const window = textOf(r.window);
    const used = numberOf(r.used_pct);
    if (window === null || used === null) {
      skip();
      return [];
    }
    return [{ window, used, row: r }];
  });
  const rank = (window: string): number => {
    const at = LIMIT_WINDOW_ORDER.indexOf(window);
    return at < 0 ? LIMIT_WINDOW_ORDER.length : at;
  };
  readable.sort((a, b) => rank(a.window) - rank(b.window) || ordinal(a.window, b.window));
  const fetchedAt = readable
    .map((w) => textOf(w.row.fetched_at))
    .reduce<string | null>((a, b) => (b !== null && (a === null || b > a) ? b : a), null);
  const withProblem = readable.find((w) => textOf(w.row.problem) !== null);
  const plan = readable.map((w) => textOf(w.row.plan)).find((p) => p !== null);
  const split = readable.find(
    (w) => w.window === "seven_day" && PRODUCT_COLUMNS.some(([, column]) => numberOf(w.row[column]) !== null),
  );
  return {
    fetchedAt,
    windows: readable.map((w) => ({
      window: w.window,
      utilization: w.used,
      resetsAt: textOf(w.row.resets_at),
    })),
    problem:
      withProblem === undefined
        ? null
        : {
            reason: textOf(withProblem.row.problem) ?? "",
            since: textOf(withProblem.row.problem_since) ?? fetchedAt ?? "",
          },
    ...(split === undefined ? {} : { breakdown: breakdownOf(split.row, fetchedAt ?? "") }),
    ...(plan === undefined || plan === null ? {} : { plan, ...originOf(readable) }),
  };
}

function breakdownOf(row: Row, fallbackTime: string): NonNullable<StatusLimits["breakdown"]> {
  const products = PRODUCT_COLUMNS.flatMap(([key, column, displayName]) => {
    const points = numberOf(row[column]);
    return points === null ? [] : [{ key, displayName, points }];
  });
  const total = products.reduce((a, p) => a + p.points, 0);
  const cents = numberOf(row.usd_per_pct);
  const perPoint = cents === null ? null : cents / 100;
  // every product's dollars come from Claude Code's measured dollars, rounded to the cent once (a rounded rate times points drifts)
  const measuredCents = numberOf(row.claude_code_usd);
  const basePoints = products.find((p) => p.key === "claude_code")?.points ?? 0;
  const dollarsOf =
    measuredCents !== null && basePoints > 0
      ? (points: number): number => Math.round((measuredCents * points) / basePoints) / 100
      : perPoint !== null
        ? (points: number): number => Math.round(perPoint * points * 100) / 100
        : null;
  const rows: StatusLimitBreakdownRow[] = products.map((p) => ({
    key: p.key,
    displayName: p.displayName,
    percent: total > 0 ? (p.points * 100) / total : 0,
    percentOfLimit: p.points,
    usd: dollarsOf === null ? null : dollarsOf(p.points),
    basis: p.key === "claude_code" ? "measured" : "estimate",
  }));
  return {
    windowStartedAt: textOf(row.split_from) ?? fallbackTime,
    asOf: textOf(row.split_to) ?? fallbackTime,
    rows,
    usdPerPercent: perPoint,
    limitUsd: dollarsOf === null ? null : dollarsOf(100),
    withheld: textOf(row.usd_withheld),
  };
}

/** The plan's origin of the first row that names one (an older board has no `plan_origin` column: no origin). */
function originOf(readable: { row: Row }[]): Pick<StatusLimits, "planOrigin"> {
  const origin = planOriginOf(readable.map((w) => textOf(w.row.plan_origin)).find((o) => o !== null) ?? null);
  return origin === null ? {} : { planOrigin: origin };
}

/** A published `plan_origin`: one of the two words, anything else (or nothing) null. */
function planOriginOf(value: string | null): PlanOriginWord | null {
  return value === "claude_code" || value === "user" ? value : null;
}

/** A week's curve: its points sorted by hour, and the week's start instant from its first point (`at` − `hour`). */
interface WeekCurve {
  points: WeekCurvePoint[];
  startsAt: string;
}

/** The curve rows by `week_end`, each sorted by hour; `skip` is told of every row it cannot read. */
function curvesOf(rows: Row[], skip: () => void): Map<string, WeekCurve> {
  const byWeek = new Map<string, { hour: number; pct: number; granted: number | null; at: number }[]>();
  for (const r of rows) {
    const weekEnd = textOf(r.week_end);
    const hour = numberOf(r.hour);
    const pct = numberOf(r.used_pct);
    const granted = numberOf(r.granted_pct);
    const atText = textOf(r.at);
    const at = atText === null ? Number.NaN : Date.parse(atText);
    if (weekEnd === null || hour === null || pct === null || Number.isNaN(at)) {
      skip();
      continue;
    }
    byWeek.set(weekEnd, [...(byWeek.get(weekEnd) ?? []), { hour, pct, granted, at }]);
  }
  const curves = new Map<string, WeekCurve>();
  for (const [weekEnd, points] of byWeek) {
    points.sort((a, b) => a.hour - b.hour);
    const first = points[0] as { hour: number; at: number };
    curves.set(weekEnd, {
      points: points.map((p) =>
        p.granted !== null && p.granted > 0
          ? { hour: p.hour, pct: p.pct, granted: p.granted }
          : { hour: p.hour, pct: p.pct },
      ),
      startsAt: new Date(first.at - first.hour * 3_600_000).toISOString(),
    });
  }
  return curves;
}

/** A week's `level_pct` and `granted_pct` as published; each absent on an older board without the column. */
function grantCells(r: Row): Pick<WeekView, "levelPct" | "grantedPct"> {
  const level = numberOf(r.level_pct);
  const granted = numberOf(r.granted_pct);
  return {
    ...(level === null ? {} : { levelPct: level }),
    ...(granted === null ? {} : { grantedPct: granted }),
  };
}

/** The weeks of the weekly limit, oldest first, each with its curve (by `week_end`); `skip` is told of every row it cannot read. */
function weeksOf(
  rows: Row[],
  unread: boolean,
  curves: ReadonlyMap<string, WeekCurve>,
  skip: () => void,
): WeekView[] {
  const weeks = rows.flatMap((r): WeekView[] => {
    const weekEnd = textOf(r.week_end);
    const weekStart = textOf(r.week_start);
    const peak = numberOf(r.used_pct);
    if (weekEnd === null || weekStart === null || peak === null) {
      skip();
      return [];
    }
    return [
      {
        weekEnd,
        weekStart,
        peakPct: peak,
        costUsd: unread ? null : toDollars(numberOf(r.cost_usd)),
        usdPerPct: unread ? null : toDollars(numberOf(r.usd_per_pct)),
        complete: r.complete === true,
        readings: countOf(r.readings),
        lastReadingAt: textOf(r.last_reading_at) ?? "",
        plan: textOf(r.plan),
        firstReadingAt: textOf(r.first_reading_at),
        deltaPct: numberOf(r.delta_pct),
        pacePct: numberOf(r.pace_pct),
        stalenessH: numberOf(r.staleness_h),
        planOrigin: planOriginOf(textOf(r.plan_origin)),
        curve: curves.get(weekEnd)?.points ?? null,
        startsAt: curves.get(weekEnd)?.startsAt ?? null,
        ...grantCells(r),
      },
    ];
  });
  return weeks.sort((a, b) => ordinal(a.weekEnd, b.weekEnd));
}
