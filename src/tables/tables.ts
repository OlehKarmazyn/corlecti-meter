import type { ActivityObject, CostBasisLabel, PeriodObject, PeriodRow } from "../contract/period.js";
import type { StatusLimits } from "../contract/status.js";
import type { LimitWeekView } from "../rollup/limits.js";
import { NO_REPLY } from "../rollup/rollup.js";
import { localDay } from "../rules/day.js";

// The Map data tables (`Usage by day`, `Activity by day` and `Plan limits by week` when `limits.enabled`): their column specs and the pure functions from
// `rollup()`'s contract objects to `{key, values}` rows. No network, no ledger, no hashing: the caller sends them.
//
// ONE-WAY DOOR: a column of a live Map table cannot be dropped or retyped and its id never changes (Map `datasets.md`), so
// the specs below are frozen by `tests/sinks/tables.test.ts` as literals. A new column is a new, nullable one.
//
// Where the rows come from. `usageRows` takes the objects of `rollup(inputs, {kind: "day", tableDays: true, ...})`, one per
// date: a day's cells are rounded within that day only, so they move only when that day's own inputs change. A later hour can
// cause that (a session spanning midnight gains requests on the next day; a reprice): the sender's per-row hash ledger
// re-sends exactly those rows. Rows come unfolded (no top-10 `other` row that would appear and vanish as the day
// runs). `activityRows` takes the one `kind: "activity"` object.
//
// Rounding scope: cents are rounded per day, by largest remainder over the day's rows to the day's total. A
// `period@1` object of a longer period adds up the same cents, so a sum of table cents over its days is its total;
// `cost_logged_usd` likewise.

export const TABLES_VERSION = "1";
export const USAGE_TABLE_TITLE = "Usage by day";
export const ACTIVITY_TABLE_TITLE = "Activity by day";
export const LIMITS_TABLE_TITLE = "Plan limits by week";
export const PROMPTS_TABLE_TITLE = "Prompts by day";
export const HOURS_TABLE_TITLE = "Requests by hour";
export const LIMITS_NOW_TABLE_TITLE = "Plan limits now";
export const LIMIT_CURVE_TABLE_TITLE = "Plan limit by hour of week";

export type TableSlot = "usage" | "activity" | "prompts" | "hours" | "limits" | "limitsNow" | "limitCurve";

/**
 * The chart each table is drawn as on the Map (`update_dataset {view}`; Map's view spec). Meter sets a table's view once per
 * (board, table, VIEWS_VERSION) and never again: a view the owner picks in Map later stays until this version is raised.
 */
export const VIEWS_VERSION = "1";
export const TABLE_VIEWS: Record<TableSlot, Record<string, unknown>> = {
  usage: { kind: "line", x: { col: "date", bucket: "day" }, series: [{ fn: "sum", col: "cost_usd" }] },
  activity: { kind: "line", x: { col: "date", bucket: "day" }, series: [{ fn: "sum", col: "prompts" }] },
  // a line orders the weeks by date (Map draws the newest 60); one row per week, so the sum of a day is the week's figure
  limits: { kind: "line", x: { col: "week_end", bucket: "day" }, series: [{ fn: "sum", col: "used_pct" }] },
  // rows that are read as a table: no chart fits a day-by-kind list, 24 hour columns or a handful of windows
  prompts: { kind: "table" },
  hours: { kind: "table" },
  limitsNow: { kind: "table" },
  // one row per (week, hour with a reading): a list an agent or the page carries forward itself, never a drawn line
  limitCurve: { kind: "table" },
};

/** The adoption label of a table: the `source` of its `create_dataset`; one-way too. */
export function sourceLabel(slot: TableSlot): string {
  return `corlecti-meter:${slot}@${TABLES_VERSION}`;
}

export type ColumnSpec =
  | { id: string; name: string; type: "date" | "text" | "integer" | "number" | "boolean" | "datetime" }
  | { id: string; name: string; type: "money"; currency: "USD" };

export const USAGE_COLUMNS: readonly ColumnSpec[] = [
  { id: "date", name: "Date", type: "date" },
  { id: "host", name: "Host", type: "text" },
  { id: "tool", name: "Tool", type: "text" },
  { id: "project", name: "Project", type: "text" },
  { id: "model", name: "Model", type: "text" },
  { id: "requests", name: "Requests", type: "integer" },
  { id: "input", name: "Input tokens (uncached)", type: "integer" },
  { id: "output", name: "Output tokens", type: "integer" },
  { id: "cache_read", name: "Cache read tokens", type: "integer" },
  { id: "cache_write", name: "Cache write tokens", type: "integer" },
  { id: "unpriced_tokens", name: "Unpriced tokens", type: "integer" },
  { id: "cost_usd", name: "Cost (API-equivalent)", type: "money", currency: "USD" },
  { id: "cost_logged_usd", name: "Logged cost", type: "money", currency: "USD" },
  { id: "cost_basis", name: "Cost basis", type: "text" },
];

export const ACTIVITY_COLUMNS: readonly ColumnSpec[] = [
  { id: "date", name: "Date", type: "date" },
  { id: "host", name: "Host", type: "text" },
  { id: "prompts", name: "Prompts", type: "integer" },
  { id: "requests", name: "Requests", type: "integer" },
  // appended later (nullable): sessions whose first request is on this local day, over the whole store; 0 on a day with none; null on a list target
  { id: "sessions", name: "Sessions started", type: "integer" },
];

/** Prompts per day and host, split by project display name (`kind` project) or by the model that answered (`kind` model). */
export const PROMPTS_COLUMNS: readonly ColumnSpec[] = [
  { id: "date", name: "Date", type: "date" },
  { id: "host", name: "Host", type: "text" },
  { id: "kind", name: "Kind", type: "text" },
  { id: "name", name: "Name", type: "text" },
  { id: "prompts", name: "Prompts", type: "integer" },
];

/** Requests per local clock hour of a day: `h00` is 00:00-00:59. */
export const HOURS_COLUMNS: readonly ColumnSpec[] = [
  { id: "date", name: "Date", type: "date" },
  { id: "host", name: "Host", type: "text" },
  ...Array.from({ length: 24 }, (_, h): ColumnSpec => {
    const hh = String(h).padStart(2, "0");
    return { id: `h${hh}`, name: `${hh}:00`, type: "integer" };
  }),
];

/** The windows of the newest limits fetch, one row each (key: the window); the split columns are on `seven_day` only. */
export const LIMITS_NOW_COLUMNS: readonly ColumnSpec[] = [
  { id: "window", name: "Window", type: "text" },
  { id: "used_pct", name: "Used, %", type: "number" },
  { id: "resets_at", name: "Resets", type: "datetime" },
  { id: "fetched_at", name: "Fetched", type: "datetime" },
  { id: "plan", name: "Plan", type: "text" },
  { id: "problem", name: "Not current because", type: "text" },
  { id: "problem_since", name: "Not current since", type: "datetime" },
  { id: "claude_code_pct", name: "Claude Code, % of limit", type: "number" },
  { id: "cowork_pct", name: "Cowork, % of limit", type: "number" },
  { id: "chat_pct", name: "Chats, % of limit", type: "number" },
  { id: "other_pct", name: "Other, % of limit", type: "number" },
  { id: "usd_per_pct", name: "Cost per 1% (Claude Code measured)", type: "money", currency: "USD" },
  { id: "usd_withheld", name: "No estimate because", type: "text" },
  { id: "split_from", name: "Split from", type: "datetime" },
  { id: "split_to", name: "Split to", type: "datetime" },
  // Claude Code's measured dollars of the split window (unrounded by the rate): every product's dollars derive from it
  {
    id: "claude_code_usd",
    name: "Claude Code measured dollars (split window)",
    type: "money",
    currency: "USD",
  },
  // the origin of the plan shown (`claude_code`: Claude Code's profile; `user`: typed as `limits.plan`); null without a plan
  { id: "plan_origin", name: "Plan from", type: "text" },
];

/**
 * The weekly limit, one row per week of the `seven_day` window (key: the week's end date in the board's zone). `used_pct`
 * is the week's peak reading; `level_pct` what stands at its end (lower than the peak after a grant), `granted_pct` the points
 * given back inside it; the product columns are the split of the week's latest reading that had one; `plan` is the
 * name of the subscription plan at the week's latest reading that had one (appended later, so nullable).
 */
export const LIMITS_COLUMNS: readonly ColumnSpec[] = [
  { id: "week_end", name: "Week ends", type: "date" },
  { id: "week_start", name: "Week starts", type: "date" },
  { id: "used_pct", name: "Weekly limit used, %", type: "number" },
  { id: "cost_usd", name: "Claude Code cost in the week (API-equivalent)", type: "money", currency: "USD" },
  { id: "usd_per_pct", name: "Claude Code cost per 1% of the limit", type: "money", currency: "USD" },
  { id: "claude_code_pct", name: "Claude Code, % of limit", type: "number" },
  { id: "cowork_pct", name: "Cowork, %", type: "number" },
  { id: "chat_pct", name: "Chats, %", type: "number" },
  { id: "other_pct", name: "Other, %", type: "number" },
  { id: "complete", name: "Week finished", type: "boolean" },
  { id: "readings", name: "Readings", type: "integer" },
  { id: "last_reading_at", name: "Last reading", type: "datetime" },
  { id: "plan", name: "Plan", type: "text" },
  // (appended, so nullable): the compare fields of `readLimitWeeksView`, the first reading to the minute, the plan's origin
  { id: "delta_pct", name: "Change from previous week, points", type: "number" },
  { id: "pace_pct", name: "Ahead of previous week at this hour, points", type: "number" },
  { id: "staleness_h", name: "Hours after last reading", type: "number" },
  { id: "first_reading_at", name: "First reading", type: "datetime" },
  { id: "plan_origin", name: "Plan from", type: "text" },
  // (appended, so nullable): the level at the end of the week (or now) and the points given back inside it (grants)
  { id: "level_pct", name: "Weekly limit used at the end, %", type: "number" },
  { id: "granted_pct", name: "Given back in the week, points", type: "number" },
];

/**
 * The curve inside each week: one row per (week, hour of the week) **where a counted reading landed**, the highest reading
 * of that hour after its last grant (`granted_pct`: the points given back in it); an hour without a reading has no row (an agent carries the latest value forward itself, never 0). Key:
 * `<week_end>|<hour>`, `week_end` = the `limits` key. `at` is the start of that hour (`resetsAt − 7 days + hour`, UTC).
 */
export const LIMIT_CURVE_COLUMNS: readonly ColumnSpec[] = [
  { id: "week_end", name: "Week ends", type: "date" },
  { id: "hour", name: "Hour of week", type: "integer" },
  { id: "at", name: "Hour starts", type: "datetime" },
  { id: "used_pct", name: "Weekly limit used, %", type: "number" },
  // (appended, so nullable): the points given back in that hour; no value in an hour without a grant
  { id: "granted_pct", name: "Given back in the hour, points", type: "number" },
];

/**
 * A cell before the wire: integers and money (whole cents) and numbers as numbers, text, dates and datetimes as strings,
 * booleans as booleans, no value as null.
 */
export type Cell = string | number | boolean | null;

export interface TableRow {
  key: string;
  /** every column id of the spec, in spec order; `null` is no value (never omitted, never 0) */
  values: Record<string, Cell>;
}

/** A row that was not built; the table still gets the good rows. `reason` never names a project the target hides. */
export interface RefusedRow {
  date: string;
  project: string;
  model: string;
  reason: string;
}

export interface TableRows {
  rows: TableRow[];
  refused: RefusedRow[];
}

export interface UsageRowsOptions {
  /** overrides every row's `host`; absent: the host the row carries */
  host?: string;
  /** the target's `publish.projects` allowlist: `"all"` or the names that keep their own row; the rest become `other` */
  projects: "all" | string[];
}

/** Map's limits (`datasets.md` § Limits): a row key at most 200 UTF-16 units, a stored row at most 4096 bytes. */
export const MAX_KEY_UNITS = 200;
export const MAX_ROW_BYTES = 4096;

const OTHER = "other";
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const LONE_SURROGATE = /\p{Cs}/u;

/** Injective, so `a|b` + `c` and `a` + `b|c` give different keys. The cells keep the raw text. */
function escapeSegment(segment: string): string {
  return segment.replaceAll("\\", "\\\\").replaceAll("|", "\\|");
}

function keyOf(segments: string[]): string {
  return segments.map(escapeSegment).join("|");
}

const ordinal = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The one path rule of every sink: a slash, a Windows path (`C:\`, `\\server`, `\Users\`) or a transcript slug of a home
 * folder. A lone backslash is legal in a macOS folder name, so it is no path.
 */
export function looksLikePath(name: string): boolean {
  return /\/|^[A-Za-z]:\\|^\\\\[^\\]|\\Users\\/i.test(name) || name.startsWith("-Users-");
}

/** The Map stored form of a row: integer and money as canonical decimal strings, nulls omitted. */
export function storedRowBytes(columns: readonly ColumnSpec[], values: Record<string, Cell>): number {
  const stored: Record<string, string | number | boolean> = {};
  for (const column of columns) {
    const cell = values[column.id];
    if (cell === null || cell === undefined) continue;
    stored[column.id] = column.type === "integer" || column.type === "money" ? String(cell) : cell;
  }
  return new TextEncoder().encode(JSON.stringify(stored)).length;
}

const FIX: Record<string, string> = {
  host: "set hostLabel",
  project: "set an aliases entry for it",
  model: "this value is not publishable and no setting fixes it",
  tool: "this value is not publishable and no setting fixes it",
};

export interface Refusal {
  /** names the field and the rule, never the value: it may reach stderr, a status file or a block */
  reason: string;
  /** the segments whose value the refusal is about; the caller blanks them in `refused` */
  fields: string[];
}

/** Why a row cannot be written, or null. Checked on the post-fold segments: refuse, never shorten. */
export function refusal(
  columns: readonly ColumnSpec[],
  key: string,
  segments: { label: string; text: string }[],
  values: Record<string, Cell>,
): Refusal | null {
  const failing: string[] = [];
  let first: string | null = null;
  for (const { label, text } of segments) {
    const rule = CONTROL.test(text)
      ? "holds a control character"
      : LONE_SURROGATE.test(text)
        ? "holds a lone surrogate"
        : (label === "project" || label === "model") && looksLikePath(text)
          ? "looks like a path"
          : null;
    if (rule === null) continue;
    failing.push(label);
    first ??= `${label} ${rule}; ${FIX[label] ?? FIX.model}`;
  }
  if (first !== null) return { reason: first, fields: failing };
  const all = segments.map((x) => x.label);
  const hint =
    columns === ACTIVITY_COLUMNS || columns === HOURS_COLUMNS
      ? "set a shorter hostLabel"
      : "set an aliases entry for the project or a shorter hostLabel (no setting shortens a model)";
  if (key.length > MAX_KEY_UNITS) {
    return { reason: `the row key is ${key.length} characters, over ${MAX_KEY_UNITS}; ${hint}`, fields: all };
  }
  const bytes = storedRowBytes(columns, values);
  if (bytes > MAX_ROW_BYTES) {
    return { reason: `the stored row is ${bytes} bytes, over ${MAX_ROW_BYTES}; ${hint}`, fields: all };
  }
  return null;
}

/** The reason alone (see `refusal`). */
export function refusalOf(
  columns: readonly ColumnSpec[],
  key: string,
  segments: { label: string; text: string }[],
  values: Record<string, Cell>,
): string | null {
  return refusal(columns, key, segments, values)?.reason ?? null;
}

const cents = (usd: number | null): number | null => (usd === null ? null : Math.round(usd * 100));
const addNullable = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : a + b;

interface Merged {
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
  bases: Set<CostBasisLabel>;
}

/** Folds hidden projects into `other` and merges rows with one key: counts add, cost adds when known, bases agree or mix. */
function mergedUsage(days: PeriodObject[], opts: UsageRowsOptions): Merged[] {
  const shown = opts.projects === "all" ? null : new Set(opts.projects);
  const merged = new Map<string, Merged>();
  for (const object of days) {
    for (const day of object.days) {
      for (const r of day.rows as PeriodRow[]) {
        const project = shown === null || r.project === OTHER || shown.has(r.project) ? r.project : OTHER;
        const host = opts.host ?? r.host;
        const key = JSON.stringify([day.date, host, r.tool, project, r.model]);
        const entry = merged.get(key) ?? {
          date: day.date,
          host,
          tool: r.tool,
          project,
          model: r.model,
          requests: 0,
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          unpriced: 0,
          cost: null,
          logged: null,
          bases: new Set<CostBasisLabel>(),
        };
        entry.requests += r.requests;
        entry.input += r.input;
        entry.output += r.output;
        entry.cacheRead += r.cache_read;
        entry.cacheWrite += r.cache_write;
        entry.unpriced += r.unpriced_tokens;
        entry.cost = addNullable(entry.cost, cents(r.cost_usd));
        entry.logged = addNullable(entry.logged, cents(r.cost_logged_usd));
        if (r.cost_usd !== null && r.cost_basis !== undefined) entry.bases.add(r.cost_basis);
        merged.set(key, entry);
      }
    }
  }
  return [...merged.values()];
}

function basisCell(entry: Merged): string | null {
  if (entry.cost === null || entry.bases.size === 0) return null;
  return entry.bases.size === 1 ? ([...entry.bases][0] as string) : "mixed";
}

/**
 * A programming error, thrown (not refused row by row): the objects were not rolled with `kind: "day"` and `tableDays: true`,
 * so a top-10 `other` row or month-spread cents would reach the table. No value of a row is named.
 */
function assertTableDays(days: PeriodObject[]): void {
  const dates = new Set<string>();
  for (const object of days) {
    if (object.kind !== "day") throw new Error('usageRows needs objects of kind "day" rolled with tableDays');
    for (const day of object.days) {
      if (dates.has(day.date)) throw new Error(`usageRows got the date ${day.date} twice`);
      dates.add(day.date);
      if (day.rows.some((r) => r.cost_basis === undefined)) {
        throw new Error("usageRows needs rows rolled with tableDays: a row has no cost_basis");
      }
    }
  }
}

/**
 * Usage rows from the `kind: "day"` objects rolled with `tableDays: true`, one object per date (a date given twice throws). Rows are sorted by key; an invalid row lands in `refused` and the others are still returned.
 */
export function usageRows(days: PeriodObject[], opts: UsageRowsOptions): TableRows {
  assertTableDays(days);
  const rows: TableRow[] = [];
  const refused: RefusedRow[] = [];
  for (const e of mergedUsage(days, opts)) {
    const values: Record<string, Cell> = {
      date: e.date,
      host: e.host,
      tool: e.tool,
      project: e.project,
      model: e.model,
      requests: e.requests,
      input: e.input,
      output: e.output,
      cache_read: e.cacheRead,
      cache_write: e.cacheWrite,
      unpriced_tokens: e.unpriced,
      cost_usd: e.cost,
      cost_logged_usd: e.logged,
      cost_basis: basisCell(e),
    };
    const key = keyOf([e.date, e.host, e.tool, e.project, e.model]);
    const refusedBy = refusal(
      USAGE_COLUMNS,
      key,
      [
        { label: "host", text: e.host },
        { label: "tool", text: e.tool },
        { label: "project", text: e.project },
        { label: "model", text: e.model },
      ],
      values,
    );
    if (refusedBy !== null) {
      // A refused value stays local and is blanked when the refusal is about it
      const blank = (field: string, value: string): string => (refusedBy.fields.includes(field) ? "" : value);
      refused.push({
        date: e.date,
        project: blank("project", e.project),
        model: blank("model", e.model),
        reason: refusedBy.reason,
      });
    } else rows.push({ key, values });
  }
  rows.sort((a, b) => ordinal(a.key, b.key));
  return { rows, refused };
}

/**
 * Activity rows from the one `kind: "activity"` object; `host` is the publisher's (the object has none). `sessions` is the count of sessions started per day (null: this target does not carry it). `firstRequestDay` is
 * the local day of the store's first recorded request (null: none): `requests` is null before it (unrecorded, not 0) and the
 * object's own count from that day on.
 */
export function activityRows(
  object: ActivityObject,
  host: string,
  firstRequestDay: string | null,
  sessions: ReadonlyMap<string, number> | null = null,
): TableRows {
  const rows: TableRow[] = [];
  const refused: RefusedRow[] = [];
  for (const d of object.days) {
    const values: Record<string, Cell> = {
      date: d.date,
      host,
      prompts: d.prompts,
      requests: firstRequestDay !== null && d.date >= firstRequestDay ? d.requests : null,
      // sessions started that day: a session starts on its first request's day, so a day without one is 0, never unknown; null only when the target may not carry the figure
      sessions: sessions !== null ? (sessions.get(d.date) ?? 0) : null,
    };
    const key = keyOf([d.date, host]);
    const reason = refusalOf(ACTIVITY_COLUMNS, key, [{ label: "host", text: host }], values);
    if (reason !== null) refused.push({ date: d.date, project: "", model: "", reason });
    else rows.push({ key, values });
  }
  rows.sort((a, b) => ordinal(a.key, b.key));
  return { rows, refused };
}

/** The product keys that have a column of their own; any other key is added into `other_pct`. */
const PRODUCT_COLUMNS: Record<string, string> = {
  claude_code: "claude_code_pct",
  cowork: "cowork_pct",
  chat: "chat_pct",
  other: "other_pct",
};

/** A sum of percentages without the float tail (0.1 + 0.2). */
const tidy = (n: number): number => Math.round(n * 1e6) / 1e6;

export interface LimitsRows extends TableRows {
  /** the distinct product keys of this build's unknown list that were added into `other_pct` */
  unknownProducts: number;
}

/**
 * Plan-limit rows, one per week of `readLimitWeeksView` (rolled in the same `tz`, so one week per local end day); the key
 * and both dates are local days in `tz` (the zone of the other tables). Money is whole cents.
 */
export function limitsRows(weeks: LimitWeekView[], tz: string): LimitsRows {
  const unknown = new Set<string>();
  const built = weeks.map((week) => {
    const products: Record<string, number | null> = {
      claude_code_pct: null,
      cowork_pct: null,
      chat_pct: null,
      other_pct: null,
    };
    for (const [key, points] of Object.entries(week.products ?? {})) {
      const column = PRODUCT_COLUMNS[key] ?? "other_pct";
      if (PRODUCT_COLUMNS[key] === undefined) unknown.add(key);
      products[column] = tidy((products[column] ?? 0) + points);
    }
    const values: Record<string, Cell> = {
      week_end: localDay(week.resetsAt, tz),
      week_start: localDay(week.startsAt, tz),
      used_pct: week.peakPct,
      cost_usd: cents(week.costUsd),
      usd_per_pct: cents(week.usdPerPct),
      ...products,
      complete: week.complete,
      readings: week.readings,
      last_reading_at: week.lastReadingAt,
      plan: week.plan ?? null,
      delta_pct: week.deltaPct ?? null,
      pace_pct: week.pacePct ?? null,
      staleness_h: week.stalenessH ?? null,
      first_reading_at: nearestMinute(week.firstReadingAt),
      plan_origin: week.plan === undefined ? null : (week.planOrigin ?? null),
      level_pct: week.levelPct ?? week.peakPct,
      granted_pct: week.grantedPct ?? 0,
    };
    return { key: String(values.week_end), values };
  });
  const rows: TableRow[] = [];
  const refused: RefusedRow[] = [];
  const keys = new Set<string>();
  for (const row of built) {
    // readLimitWeeksView makes one week per local end day in the same zone; two here is a programming error
    if (keys.has(row.key)) throw new Error(`limitsRows got the week ending ${row.key} twice`);
    keys.add(row.key);
    const reason = refusalOf(LIMITS_COLUMNS, row.key, [], row.values);
    if (reason !== null) refused.push({ date: row.key, project: "", model: "", reason });
    else rows.push(row);
  }
  rows.sort((a, b) => ordinal(a.key, b.key));
  return { rows, refused, unknownProducts: unknown.size };
}

export interface PromptsDay {
  date: string;
  /** prompts per project display name (`promptsByProject`) */
  byProject: ReadonlyMap<string, number>;
  /** prompts per published model id (`promptsByModel`); `NO_REPLY` for prompts no request answered */
  byModel: ReadonlyMap<string, number>;
}

/**
 * Prompt rows, one per (date, kind, name) with at least one prompt. Projects fold like usage rows (a name that is neither
 * listed nor `other` becomes `other`, counts add); models go as they are, `NO_REPLY` as a null name.
 */
export function promptsRows(days: PromptsDay[], host: string, projects: "all" | string[]): TableRows {
  const shown = projects === "all" ? null : new Set(projects);
  const rows: TableRow[] = [];
  const refused: RefusedRow[] = [];
  for (const d of days) {
    const projectCounts = new Map<string, number>();
    for (const [name, count] of d.byProject) {
      const folded = shown === null || name === OTHER || shown.has(name) ? name : OTHER;
      projectCounts.set(folded, (projectCounts.get(folded) ?? 0) + count);
    }
    for (const [kind, counts] of [
      ["project", projectCounts],
      ["model", d.byModel],
    ] as const) {
      for (const [text, count] of counts) {
        if (!(count > 0)) continue;
        const name = kind === "model" && text === NO_REPLY ? null : text;
        const values: Record<string, Cell> = { date: d.date, host, kind, name, prompts: count };
        const key = keyOf([d.date, host, kind, name ?? ""]);
        const refusedBy = refusal(
          PROMPTS_COLUMNS,
          key,
          [
            { label: "host", text: host },
            { label: kind, text },
          ],
          values,
        );
        if (refusedBy !== null) {
          const blank = (field: string, value: string): string =>
            refusedBy.fields.includes(field) ? "" : value;
          refused.push({
            date: d.date,
            project: kind === "project" ? blank("project", text) : "",
            model: kind === "model" ? blank("model", text) : "",
            reason: refusedBy.reason,
          });
        } else rows.push({ key, values });
      }
    }
  }
  rows.sort((a, b) => ordinal(a.key, b.key));
  return { rows, refused };
}

/**
 * Hour rows from the `kind: "day"` objects: one per local day from `firstRequestDay` on whose 24 counts add up to more than
 * 0. Counts only; the hour is the clock hour of the board's zone, never a minute.
 */
export function hoursRows(days: PeriodObject[], host: string, firstRequestDay: string | null): TableRows {
  const rows: TableRow[] = [];
  const refused: RefusedRow[] = [];
  if (firstRequestDay === null) return { rows, refused };
  for (const object of days) {
    for (const d of object.days) {
      const byHour = d.by_hour ?? [];
      if (d.date < firstRequestDay || !(byHour.reduce((a, n) => a + n, 0) > 0)) continue;
      const values: Record<string, Cell> = { date: d.date, host };
      for (const [h, count] of Array.from({ length: 24 }, (_, i) => [i, byHour[i] ?? 0] as const)) {
        values[`h${String(h).padStart(2, "0")}`] = count;
      }
      const key = keyOf([d.date, host]);
      const reason = refusalOf(HOURS_COLUMNS, key, [{ label: "host", text: host }], values);
      if (reason !== null) refused.push({ date: d.date, project: "", model: "", reason });
      else rows.push({ key, values });
    }
  }
  rows.sort((a, b) => ordinal(a.key, b.key));
  return { rows, refused };
}

/**
 * Every reason the limits module records or reads (`stale`: the running week's newest reading is over a day old and no
 * endpoint is being asked), written out here on purpose: a board holds only these words, never an error text.
 * `tests/sinks/tables-new.test.ts` pins the first two to the constants of `src/sources/limits` and `src/cli/limits.ts`.
 */
const PROBLEM_REASONS: ReadonlySet<string> = new Set([
  "token expired \u2014 open Claude Code",
  "stage failed",
  "sign-in not read",
  "endpoint unreachable",
  "unexpected answer",
  "no Claude Code sign-in in the Keychain",
  "Keychain refused",
  "the Claude Code sign-in is not in the expected form",
  "stale",
]);

function problemCell(reason: string): string {
  return PROBLEM_REASONS.has(reason) || /^HTTP \d{3}$/.test(reason) ? reason : "unknown";
}

/** The endpoint sends `19:59:59.589`; a floor to the minute would read 19:59 where claude.ai shows 20:00 (as the page's rule). */
function nearestMinute(iso: string): string {
  return new Date(Math.round(Date.parse(iso) / 60_000) * 60_000).toISOString();
}

/**
 * One row per window as it stands now (`readLimitsView`); none before the first reading. Key: the window. Built from named
 * columns only: a window's `source` never reaches a row; the plan's origin does, as `plan_origin`.
 */
export function limitsNowRows(view: StatusLimits): LimitsRows {
  const rows: TableRow[] = [];
  const refused: RefusedRow[] = [];
  const unknown = new Set<string>();
  if (view.fetchedAt === null) return { rows, refused, unknownProducts: 0 };
  const fetchedAt = nearestMinute(view.fetchedAt);
  for (const w of view.windows) {
    const products: Record<string, number | null> = {
      claude_code_pct: null,
      cowork_pct: null,
      chat_pct: null,
      other_pct: null,
    };
    const split = w.window === "seven_day" ? view.breakdown : undefined;
    for (const r of split?.rows ?? []) {
      const column = PRODUCT_COLUMNS[r.key] ?? "other_pct";
      if (PRODUCT_COLUMNS[r.key] === undefined) unknown.add(r.key);
      products[column] = tidy((products[column] ?? 0) + r.percentOfLimit);
    }
    const values: Record<string, Cell> = {
      window: w.window,
      used_pct: w.utilization,
      resets_at: w.resetsAt === null ? null : nearestMinute(w.resetsAt),
      fetched_at: fetchedAt,
      plan: view.plan ?? null,
      problem: view.problem === null ? null : problemCell(view.problem.reason),
      problem_since: view.problem === null ? null : nearestMinute(view.problem.since),
      ...products,
      usd_per_pct: split === undefined ? null : cents(split.usdPerPercent),
      usd_withheld: split?.withheld ?? null,
      split_from: split === undefined ? null : nearestMinute(split.windowStartedAt),
      split_to: split === undefined ? null : nearestMinute(split.asOf),
      claude_code_usd: cents(split?.rows.find((r) => r.key === "claude_code")?.usd ?? null),
      plan_origin: view.plan === undefined ? null : (view.planOrigin ?? null),
    };
    const reason = refusalOf(LIMITS_NOW_COLUMNS, w.window, [], values);
    if (reason !== null) refused.push({ date: "current", project: "", model: "", reason });
    else rows.push({ key: w.window, values });
  }
  rows.sort((a, b) => ordinal(a.key, b.key));
  return { rows, refused, unknownProducts: unknown.size };
}

/** How many weeks of the curve a target keeps: 8 × 168 = 1 344 rows at most, inside a Free table's 2 000. */
export const LIMIT_CURVE_WEEKS = 8;

/**
 * The curve rows of the newest LIMIT_CURVE_WEEKS weeks of `readLimitWeeksView` (rolled in the same `tz`): one per hour a
 * reading landed in (`curve`), never a carried hour. Built from named columns only: a week or a point is never spread.
 */
export function limitCurveRows(weeks: LimitWeekView[], tz: string): TableRows {
  const rows: TableRow[] = [];
  const refused: RefusedRow[] = [];
  const kept = [...weeks].sort((a, b) => ordinal(a.resetsAt, b.resetsAt)).slice(-LIMIT_CURVE_WEEKS);
  for (const week of kept) {
    const weekEnd = localDay(week.resetsAt, tz);
    const start = Date.parse(week.resetsAt) - 7 * 24 * 3_600_000;
    for (const point of week.curve ?? []) {
      const key = `${weekEnd}|${point.hour}`;
      const values: Record<string, Cell> = {
        week_end: weekEnd,
        hour: point.hour,
        at: new Date(start + point.hour * 3_600_000).toISOString(),
        used_pct: point.pct,
        granted_pct: point.granted ?? null,
      };
      const reason = refusalOf(LIMIT_CURVE_COLUMNS, key, [], values);
      if (reason !== null) refused.push({ date: weekEnd, project: "", model: "", reason });
      else rows.push({ key, values });
    }
  }
  rows.sort((a, b) => ordinal(a.key, b.key));
  return { rows, refused };
}

/** Every table slot, in the order a run takes them (and a `file` target writes them); `limitCurve` last: a daily write cap hits it last. */
export const TABLE_SLOTS: readonly TableSlot[] = [
  "usage",
  "activity",
  "prompts",
  "hours",
  "limits",
  "limitsNow",
  "limitCurve",
];

/** The title and the frozen columns of every slot: what each sink names and lays out a table by. */
export const TABLE_SPECS: Record<TableSlot, { title: string; columns: readonly ColumnSpec[] }> = {
  usage: { title: USAGE_TABLE_TITLE, columns: USAGE_COLUMNS },
  activity: { title: ACTIVITY_TABLE_TITLE, columns: ACTIVITY_COLUMNS },
  prompts: { title: PROMPTS_TABLE_TITLE, columns: PROMPTS_COLUMNS },
  hours: { title: HOURS_TABLE_TITLE, columns: HOURS_COLUMNS },
  limits: { title: LIMITS_TABLE_TITLE, columns: LIMITS_COLUMNS },
  limitsNow: { title: LIMITS_NOW_TABLE_TITLE, columns: LIMITS_NOW_COLUMNS },
  limitCurve: { title: LIMIT_CURVE_TABLE_TITLE, columns: LIMIT_CURVE_COLUMNS },
};
