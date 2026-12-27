import { GRANT_MIN_DROP } from "../rules/grant.js";
import { OLD_AFTER } from "../rules/reading-age.js";
import { sameReset, sameWindow, windowOver } from "../rules/reset.js";
import { getMeta, type Store, setMeta } from "./index.js";
import type { Reader } from "./sources.js";

// The subscription's limit use (config `limits`): the snapshots of the usage endpoint and the record of a run that could
// not get one. SQL stays in src/store/.

/** What the account profile says about the plan: each field a non-empty string or null. */
export interface PlanProfile {
  /** the raw `organizationRateLimitTier` */
  tier: string | null;
  /** Anthropic's own `planDisplayName` */
  name: string | null;
}

/** One window of the subscription as the endpoint reported it. */
export interface LimitWindow {
  /** the endpoint's key: `five_hour`, `seven_day`, ... */
  window: string;
  /** percent of the window's limit used, 0-100 */
  utilization: number;
  /** ISO time the window resets; null when the endpoint named none */
  resetsAt: string | null;
}

/** One product's part of the week, as the endpoint reported it (`seven_day_breakdown.rows`). */
export interface LimitBreakdownRow {
  /** the endpoint's key: `claude_code`, `chat`, `cowork`, `other`, or one this build does not know */
  key: string;
  /** the endpoint's name for it (the key when it sent none) */
  displayName: string;
  /** the product's share of the week's use, 0-100 (the rows sum to about 100) */
  percent: number;
  /** the same in points of the weekly limit (the rows sum to `seven_day`'s utilization) */
  percentOfLimit: number;
}

/** The week's split by product, with the endpoint's own bounds of the window it covers. */
export interface LimitBreakdown {
  /** ISO start of the 7-day window the split covers */
  windowStartedAt: string;
  /** ISO time the endpoint computed the split */
  asOf: string;
  rows: LimitBreakdownRow[];
}

/** Why the newest run has no fresh figures, and since when (the first such run after the last success). */
export interface LimitsProblem {
  reason: string;
  since: string;
}

/** Where a reading came from: Claude Code's status line, a reading typed with `meter limits record`, or the endpoint. */
export type LimitSource = "statusline" | "manual" | "oauth";

/** Where a reading's plan came from: Claude Code's profile, or the config's `limits.plan`. */
export type PlanOrigin = "claude_code" | "user";

/** The plan stamped on a reading: the profile's two fields, or a typed name (`tier` null), and where it came from. */
export interface PlanStamp extends PlanProfile {
  /** null when neither field names anything */
  origin: PlanOrigin | null;
}

/** One reading of a window from a source other than the endpoint: the status-line spool or `meter limits record`. */
export interface LimitReading extends LimitWindow {
  /** ISO time of the reading (stored as `fetched_at`) */
  at: string;
  source: "statusline" | "manual";
}

/** One window as it stands now, with the source of its newest reading (local only: never published). */
export interface NowWindow extends LimitWindow {
  source: LimitSource;
}

/** A grant of one running window: part of its limit given back before its reset (local only: never published as such). */
export interface WindowGrant extends LimitGrant {
  window: string;
}

export interface LimitsState {
  /** the time of the newest shown reading; null when no window is shown */
  fetchedAt: string | null;
  /** one per window, by window key */
  windows: NowWindow[];
  problem: LimitsProblem | null;
  /** the grants of the shown windows, by window then time; absent when there is none */
  grants?: WindowGrant[];
}

/**
 * `LimitsState` with the time of each window's own newest counted reading (`fetchedAt` is the newest of them all) and every
 * reading of the window with that reset, oldest first, counted or not.
 */
export interface DatedLimits extends LimitsState {
  windows: (NowWindow & { at: string; readings: SegmentReading[] })[];
}

/** A reading of a 5-hour window that counts: the level after it, and the points given back when it says so. */
export interface FiveHourMark {
  at: string;
  source: LimitSource;
  level: number;
  grant: LimitGrant | null;
}

/**
 * The readings of one 5-hour window that count, oldest first. Five hours are short and many sessions write the status line, so
 * a rule of its own beside `segmentReadings`:
 * - a status line below the level is a session that has not asked for a while: it does not count;
 * - only a typed reading, or the endpoint against its own figure before, gives points back (an endpoint that says less than a
 *   newer status line is late, not generous);
 * - after points were given back, a status line that jumps to a figure of before is an idle session's, and any other jump counts once
 *   a later figure bears it out; a step of a few points always counts.
 */
export function fiveHourMarks(readings: readonly SegmentReading[]): FiveHourMark[] {
  const marks: FiveHourMark[] = [];
  let level: number | null = null;
  let endpoint: number | null = null;
  const seen = new Set<number>();
  let before: ReadonlySet<number> = new Set();
  readings.forEach(({ at, pct, source = "oauth" }, i) => {
    const mark = (next: number, grant: LimitGrant | null = null): void => {
      level = next;
      marks.push({ at, source, level: next, grant });
    };
    const held: number = level ?? pct;
    const base = source === "manual" ? held : source === "oauth" ? endpoint : null;
    if (source === "oauth") endpoint = pct;
    seen.add(Math.round(pct));
    if (base !== null && pct <= base - GRANT_MIN_DROP && pct <= held - GRANT_MIN_DROP) {
      before = new Set(seen);
      mark(pct, { at, beforePct: held, afterPct: pct });
      return;
    }
    if (source === "statusline") {
      const idle = (figure: number): boolean =>
        figure < held || (figure >= held + GRANT_MIN_DROP && before.has(Math.round(figure)));
      if (idle(pct)) return;
      if (before.size > 0 && pct >= held + GRANT_MIN_DROP) {
        const later = readings
          .slice(i + 1)
          .find((r) => r.pct !== pct && !(r.source === "statusline" && idle(r.pct)));
        if (later === undefined || later.pct < pct) return;
      }
    }
    mark(Math.max(held, pct));
  });
  return marks;
}

interface ReadLimitsOptions {
  now?: string;
  oauthUsage?: boolean;
  weeks?: readonly LimitWeek[];
}

const PROBLEM_KEY = "limits_problem";

/** The meta key of the newest time the usage endpoint was asked, whatever came back. */
const ASKED_KEY = "limits_asked_at";

/** Notes that the usage endpoint is being asked now (the scheduled job waits on it after a failure as after a success). */
export function recordLimitsAsked(store: Store, at: string): void {
  setMeta(store, ASKED_KEY, at);
}

/** The newest time the usage endpoint was asked, whatever came back; null when never (or by an older build). */
export function lastLimitsAskedAt(reader: Reader): string | null {
  const row = reader.db.prepare("SELECT value FROM meta WHERE key = ?").get(ASKED_KEY);
  return row === undefined ? null : String(row.value);
}

/** The reason shown when the running week's newest reading is older than `STALE_AFTER_MS` and no endpoint is being asked. */
export const STALE = "stale";
export const STALE_AFTER_MS = OLD_AFTER;

/** A profile's plan as a stamp: `claude_code` when it named anything. */
function stampOf(plan: PlanProfile | PlanStamp): PlanStamp {
  if ("origin" in plan) return plan;
  return { ...plan, origin: plan.tier === null && plan.name === null ? null : "claude_code" };
}

/**
 * Stores one successful fetch of the endpoint (one row per window, source `oauth`, one per product of its breakdown, the plan
 * with its origin on every window row) and clears a recorded problem.
 */
export function writeLimitSnapshot(
  store: Store,
  fetchedAt: string,
  windows: readonly LimitWindow[],
  breakdown: LimitBreakdown | null = null,
  plan: PlanProfile | PlanStamp = { tier: null, name: null },
): void {
  const stamp = stampOf(plan);
  const insert = store.db.prepare(
    `INSERT OR REPLACE INTO limit_snapshots (fetched_at, window, utilization, resets_at, plan, plan_name, source, plan_origin)
     VALUES (?, ?, ?, ?, ?, ?, 'oauth', ?)`,
  );
  const insertRow = store.db.prepare(
    `INSERT OR REPLACE INTO limit_breakdown (fetched_at, key, display_name, percent, percent_of_limit, window_started_at, as_of)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  store.db.exec("BEGIN");
  try {
    for (const w of windows) {
      insert.run(fetchedAt, w.window, w.utilization, w.resetsAt, stamp.tier, stamp.name, stamp.origin);
    }
    if (breakdown !== null) {
      const { windowStartedAt, asOf } = breakdown;
      for (const r of breakdown.rows) {
        insertRow.run(fetchedAt, r.key, r.displayName, r.percent, r.percentOfLimit, windowStartedAt, asOf);
      }
    }
    store.db.prepare("DELETE FROM meta WHERE key = ?").run(PROBLEM_KEY);
    store.db.exec("COMMIT");
  } catch (error) {
    store.db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * Stores readings of the status line or typed by hand, in one transaction, each stamped with its source and the plan; a
 * reading whose time and window are already stored is ignored (a spool file read twice adds nothing). Returns how many were
 * inserted. A recorded problem of the endpoint is left as it is: the readers decide what it means.
 */
export function writeLimitReadings(store: Store, readings: readonly LimitReading[], plan: PlanStamp): number {
  const insert = store.db.prepare(
    `INSERT OR IGNORE INTO limit_snapshots (fetched_at, window, utilization, resets_at, plan, plan_name, source, plan_origin)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let inserted = 0;
  store.db.exec("BEGIN");
  try {
    for (const r of readings) {
      const result = insert.run(
        r.at,
        r.window,
        r.utilization,
        r.resetsAt,
        plan.tier,
        plan.name,
        r.source,
        plan.origin,
      );
      inserted += Number(result.changes);
    }
    store.db.exec("COMMIT");
  } catch (error) {
    store.db.exec("ROLLBACK");
    throw error;
  }
  return inserted;
}

function parseProblem(value: string | null): LimitsProblem | null {
  if (value === null) return null;
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    if (typeof parsed.reason === "string" && typeof parsed.since === "string") {
      return { reason: parsed.reason, since: parsed.since };
    }
  } catch {
    // fall through: a damaged row is still a problem (Fail-Closed)
  }
  return { reason: "unknown", since: "" };
}

/**
 * A run without fresh figures: the reason and the time of its first run in a row. Another reason starts its own `since`,
 * so the time shown is never older than the reason shown.
 */
export function recordLimitsProblem(store: Store, reason: string, at: string): void {
  const before = parseProblem(getMeta(store, PROBLEM_KEY));
  const since = before !== null && before.reason === reason && before.since !== "" ? before.since : at;
  setMeta(store, PROBLEM_KEY, JSON.stringify({ reason, since }));
}

/** A read-only reader on a store of an older build (no migration) has no table yet: it reads as "never fetched". */
function hasTable(reader: Reader, name = "limit_snapshots"): boolean {
  return (
    reader.db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  );
}

/** A read-only reader on a store of an older build lacks the later columns: each reads as NULL. */
function hasColumn(reader: Reader, table: string, column: string): boolean {
  return reader.db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .some((c) => c.name === column);
}

/** A column of `limit_snapshots` as an SQL expression: `NULL` on a store that predates it. */
function sqlValue(reader: Reader, name: string): string {
  return hasColumn(reader, "limit_snapshots", name) ? name : "NULL";
}

/** A column of `limit_snapshots` to select: `NULL AS <name>` on a store that predates it. */
function column(reader: Reader, name: string): string {
  return hasColumn(reader, "limit_snapshots", name) ? name : `NULL AS ${name}`;
}

/** The rows of the endpoint: `source` NULL (a row of an older build) or `oauth`. */
function oauthOnly(reader: Reader): string {
  return hasColumn(reader, "limit_snapshots", "source") ? "(source IS NULL OR source = 'oauth')" : "1";
}

/** The time of the newest successful fetch of the endpoint (status-line and manual readings are not fetches); null when none. */
export function lastLimitsFetchAt(reader: Reader): string | null {
  if (!hasTable(reader)) return null;
  const row = reader.db
    .prepare(`SELECT max(fetched_at) AS at FROM limit_snapshots WHERE ${oauthOnly(reader)}`)
    .get();
  return row?.at === null || row?.at === undefined ? null : String(row.at);
}

/** The time of the newest reading of any source and any window, past its reset or not; null when none was ever stored. */
export function newestReadingAt(reader: Reader): string | null {
  if (!hasTable(reader)) return null;
  const row = reader.db.prepare("SELECT max(fetched_at) AS at FROM limit_snapshots").get();
  return row?.at === null || row?.at === undefined ? null : String(row.at);
}

/** The two plan columns as SQL: a column an older store lacks reads as NULL. */
function planColumns(reader: Reader): string {
  return `${column(reader, "plan")}, ${column(reader, "plan_name")}`;
}

/** The plan as shown: Anthropic's (or the typed) name when the reading had one, else the raw tier as it is, else null. */
function shownPlan(row: { plan?: unknown; plan_name?: unknown } | undefined): string | null {
  if (row === undefined) return null;
  if (row.plan_name !== null && row.plan_name !== undefined) return String(row.plan_name);
  return row.plan === null || row.plan === undefined ? null : String(row.plan);
}

/**
 * The plan of the newest reading of any source, with its origin (NULL with a plan reads as `claude_code`); null when that
 * reading had none (an older reading's plan is never shown as the current one) or nothing was ever stored. Every reading is
 * stamped when it is written, so a status-line reading carries the plan as well as a fetch.
 */
export function readLimitPlanShown(reader: Reader): { plan: string; origin: PlanOrigin } | null {
  if (!hasTable(reader)) return null;
  // one fetch's rows share a time: prefer the one with a plan, so the order of rows within a fetch cannot hide it
  const named = `(${sqlValue(reader, "plan")} IS NOT NULL OR ${sqlValue(reader, "plan_name")} IS NOT NULL)`;
  const row = reader.db
    .prepare(
      `SELECT ${planColumns(reader)}, ${column(reader, "plan_origin")} FROM limit_snapshots
       ORDER BY fetched_at DESC, ${named} DESC LIMIT 1`,
    )
    .get();
  const plan = shownPlan(row);
  if (plan === null || row === undefined) return null;
  return { plan, origin: row.plan_origin === "user" ? "user" : "claude_code" };
}

/** The plan of the newest reading as shown; null when it had none (or none was ever stored). */
export function readLimitPlan(reader: Reader): string | null {
  return readLimitPlanShown(reader)?.plan ?? null;
}

const MINUTE_MS = 60_000;

/** A part of a window's limit given back before its reset (the reset stays): the level before it and the reading after. */
export interface LimitGrant {
  /** ISO time of the reading that showed the lower figure */
  at: string;
  /** the level before: the highest counted reading since the window's previous grant (or its start) */
  beforePct: number;
  /** the reading after the grant */
  afterPct: number;
}

/** One reading of a window as the grant rule reads it; no `source` reads as the endpoint's (a row of an older build). */
export interface SegmentReading {
  at: string;
  pct: number;
  source?: LimitSource;
  /** an idle session repeats a week the limit has left (`followResets`): it says nothing, so it is never counted */
  idle?: boolean;
  /** the first reading of a moved reset: no idle session can print it, so it needs no confirming */
  moved?: boolean;
}

export interface Segments {
  /** the level of the newest segment: the highest counted reading since the last grant; null without readings */
  level: number | null;
  /** every grant, oldest first */
  grants: LimitGrant[];
  /** per reading, in the order given: false for a status-line reading the rule ignores */
  counted: boolean[];
}

/** So many different figures, each a small step over the one before it, are a climb. */
const CLIMB_FIGURES = 5;
/** A climb takes at least this long: a person who looks at several old sessions in a row is done in minutes. */
const CLIMB_MS = 60 * 60_000;

/** Whole percents: the endpoint's 79.6 and the status line's 80 are one figure. */
const figureOf = (reading: SegmentReading): number => Math.round(reading.pct);

/**
 * Whether the status line's figure at `from` is the first of a climb, the one thing idle sessions cannot print: each of them
 * repeats one old figure, so together they jump up and down, while a session at work shows one new figure after another.
 * `CLIMB_FIGURES` different figures over `CLIMB_MS`, with no other figure between them, are one; the same figure again is
 * passed over, and so is one a point lower. `agrees`: the figures that are on this side of the old level; one that is not ends the climb, and the endpoint's or a
 * typed one that is decides at once.
 */
function climbFrom(
  readings: readonly SegmentReading[],
  from: number,
  agrees: (pct: number) => boolean,
): { end: number; top: number } | null {
  const first = readings[from] as SegmentReading;
  let top = first.pct;
  let figures = 1;
  for (let i = from + 1; i < readings.length; i++) {
    const next = readings[i] as SegmentReading;
    if (next.idle === true) continue;
    if (!agrees(next.pct)) return null;
    if (next.source !== "statusline") return { end: i, top: next.pct };
    if (next.pct === top) continue;
    // two sessions at work at once: the answer that began earlier prints the figure of before
    if (next.pct < top && next.pct >= top - 1) continue;
    if (next.pct < top || next.pct >= top + GRANT_MIN_DROP) return null;
    top = next.pct;
    figures++;
    if (figures >= CLIMB_FIGURES && Date.parse(next.at) - Date.parse(first.at) >= CLIMB_MS)
      return { end: i, top };
  }
  return null;
}

/**
 * Whether the status line's figure at `from`, far under the level `held`, shows points given back: a climb starts there, and
 * nothing after it goes on from the old level. A figure just over that level, or one of the endpoint near it, before the climb
 * has come near itself is the proof that the limit was never lower.
 */
function isGivenBack(readings: readonly SegmentReading[], from: number, held: number): boolean {
  const climb = climbFrom(readings, from, (pct) => pct <= held - GRANT_MIN_DROP);
  if (climb === null) return false;
  let { top } = climb;
  for (const next of readings.slice(climb.end + 1)) {
    if (top > held - GRANT_MIN_DROP) return true;
    if (next.idle === true) continue;
    if (next.pct >= top && next.pct < top + GRANT_MIN_DROP) top = next.pct;
    else if (next.pct < held + GRANT_MIN_DROP) {
      const over = next.source === "statusline" ? next.pct > held : next.pct > held - GRANT_MIN_DROP;
      if (over) return false;
    }
  }
  return true;
}

/**
 * The grant rule, over the readings of one window and one reset (`sameReset`), oldest first. The level L is the highest
 * reading since the segment began. An endpoint or typed reading at least `GRANT_MIN_DROP` under L is a grant at its time and
 * starts a new segment (L = that reading). A status-line reading that far under L is an idle session's older figure, unless a
 * climb starts there or the endpoint or a typed reading comes next and is that far under L too (`isGivenBack`): then it is a
 * grant at that reading. A real grant can so be seen late, or not at all, on a Mac that has only the status line; one that
 * nobody gave is not shown. After a grant, a status-line reading at least `GRANT_MIN_DROP` over L can be an idle session's
 * figure from before it: one that the window has shown before the grant counts only as the start of a climb, a new one once
 * a later figure bears it out. Before any grant a figure can only be stale by being lower, so a rise counts at once. A
 * smaller move is the max, as ever. A reading marked `idle` is passed over, and one marked `moved` needs no confirming.
 */
export function segmentReadings(readings: readonly SegmentReading[]): Segments {
  let level: number | null = null;
  const grants: LimitGrant[] = [];
  const counted: boolean[] = [];
  const seen = new Set<number>();
  /** the figures the window had shown when points were last given back */
  let before: ReadonlySet<number> = new Set();
  /** whether a status-line jump over `held` after a grant is borne out */
  const isRise = (reading: SegmentReading, i: number, held: number): boolean => {
    const over = (pct: number): boolean => pct >= held + GRANT_MIN_DROP;
    const old = (r: SegmentReading): boolean =>
      r.source === "statusline" && over(r.pct) && before.has(figureOf(r));
    if (!old(reading)) {
      const later = readings
        .slice(i + 1)
        .find((r) => r.idle !== true && !(r.source === "statusline" && r.pct === reading.pct) && !old(r));
      if (later !== undefined && over(later.pct)) return true;
    }
    return climbFrom(readings, i, over) !== null;
  };
  readings.forEach((reading, i) => {
    if (reading.idle === true) {
      counted.push(false);
      return;
    }
    if (level === null) {
      level = reading.pct;
      seen.add(figureOf(reading));
      counted.push(true);
      return;
    }
    const held: number = level;
    const drop = reading.pct <= held - GRANT_MIN_DROP;
    const rise = reading.pct >= held + GRANT_MIN_DROP;
    const unsure = reading.source === "statusline" && reading.moved !== true;
    const ignored =
      unsure &&
      ((drop && !isGivenBack(readings, i, held)) || (rise && grants.length > 0 && !isRise(reading, i, held)));
    if (drop && !ignored) before = new Set(seen);
    seen.add(figureOf(reading));
    counted.push(!ignored);
    if (ignored) return;
    if (drop) {
      grants.push({ at: reading.at, beforePct: held, afterPct: reading.pct });
      level = reading.pct;
    } else level = Math.max(held, reading.pct);
  });
  return { level, grants, counted };
}

/**
 * The limits as they stand. Per window, the newest reading of any source among those whose
 * reset is still ahead of `now` (a window with none is not shown; nor, with the endpoint off, a
 * day-old one that only the endpoint reports); its figure is the level of the newest segment of that window's readings
 * with the same reset (`sameReset`, `segmentReadings`): a grant lowers it, an idle session's older figure does not.
 * `five_hour` goes by the rule of its own window, as `meter window` does (`fiveHourMarks`, resets under an hour apart).
 * `seven_day` is the running week (`runningWeekOf`) of `weeks`: its reset, its level, its newest counted reading and its
 * grants; `weeks` are the weeks as the caller cuts them (`readLimitWeeks` when absent). The problem: the one recorded by the
 * endpoint, only with `oauthUsage` and while no endpoint reading is newer than its `since`; else, with `now`, `stale` when the running week's newest
 * `seven_day` reading is over a day old and is not the endpoint's, or the endpoint is off. Without options: nothing hidden, the recorded problem as stored.
 */
export function readLimits(reader: Reader, options: ReadLimitsOptions = {}): LimitsState {
  const dated = readDatedLimits(reader, options);
  return { ...dated, windows: dated.windows.map(({ at: _at, readings: _readings, ...w }) => w) };
}

/** `readLimits`, each window with the time of its newest counted reading and with its readings. */
export function readDatedLimits(reader: Reader, options: ReadLimitsOptions = {}): DatedLimits {
  const problemRow = reader.db.prepare("SELECT value FROM meta WHERE key = ?").get(PROBLEM_KEY);
  const recorded = parseProblem(problemRow === undefined ? null : String(problemRow.value));
  if (!hasTable(reader)) {
    return { fetchedAt: null, windows: [], problem: options.oauthUsage === false ? null : recorded };
  }
  const rows = reader.db
    .prepare(
      `SELECT fetched_at, window, utilization, resets_at, ${column(reader, "source")} FROM limit_snapshots
       ORDER BY window, fetched_at DESC`,
    )
    .all();
  const now = options.now === undefined ? null : Date.parse(options.now);
  // a reading whose reset has passed belongs to a closed window: it is never "now" (an idle session's last line cannot
  // hide the running window's newer-reset reading, whatever its time)
  const ahead = (resetsAt: string | null): boolean => now === null || !windowOver(resetsAt, now);
  const week = runningWeekOf(options.weeks ?? readLimitWeeks(reader), options.now);
  const shown: (NowWindow & { at: string; readings: SegmentReading[] })[] = [];
  let newestOauth: string | null = null;
  for (const row of rows) {
    const at = String(row.fetched_at);
    const source: LimitSource = row.source === "statusline" || row.source === "manual" ? row.source : "oauth";
    if (source === "oauth" && (newestOauth === null || at > newestOauth)) newestOauth = at;
    const window = String(row.window);
    const resetsAt = row.resets_at === null ? null : String(row.resets_at);
    if (!ahead(resetsAt)) continue;
    // with the endpoint off nothing refreshes a window only it reports: a day-old one is dropped, not shown as current
    const orphan =
      options.oauthUsage === false && source === "oauth" && window !== "seven_day" && window !== "five_hour";
    if (orphan && now !== null && now - Date.parse(at) > STALE_AFTER_MS) continue;
    const held = shown.at(-1);
    const reading: SegmentReading = { at, pct: Number(row.utilization), source };
    if (window === "seven_day" && resetsAt !== null) {
      // the reading that names the running week brings all of that week's; a newer one without a reset names no week and
      // is shown as it is
      if (held?.window === window || week?.named?.at !== at) continue;
      shown.push({
        window,
        utilization: reading.pct,
        resetsAt,
        source,
        at,
        readings: [...(week.points ?? [])].reverse(),
      });
      continue;
    }
    if (held !== undefined && held.window === window) {
      // an older reading of a window already held: it counts only with the same reset
      if (sameWindow(window, resetsAt, held.resetsAt)) held.readings.push(reading);
      continue;
    }
    shown.push({ window, utilization: reading.pct, resetsAt, source, at, readings: [reading] });
  }
  // the figure is the level of the window's newest segment: a grant lowers it, an idle session's older figure does not
  const grants: WindowGrant[] = [];
  for (const w of shown) {
    const oldestFirst = w.readings.reverse();
    if (w.window === "five_hour" && w.resetsAt !== null) {
      const marks = fiveHourMarks(oldestFirst);
      const last = marks.at(-1);
      if (last !== undefined) {
        w.utilization = last.level;
        w.source = last.source;
        w.at = last.at;
      }
      for (const { grant } of marks) if (grant !== null) grants.push({ window: w.window, ...grant });
      continue;
    }
    const segments = segmentReadings(oldestFirst);
    w.utilization = segments.level ?? w.utilization;
    // the source and time shown are the newest reading the rule counted, never one it ignored
    const newest = oldestFirst[segments.counted.lastIndexOf(true)];
    if (newest !== undefined) {
      w.source = newest.source ?? "oauth";
      w.at = newest.at;
    }
    for (const grant of segments.grants) grants.push({ window: w.window, ...grant });
  }
  let problem: LimitsProblem | null = null;
  if (options.oauthUsage !== false && recorded !== null) {
    // only a newer reading of the endpoint clears its failure: the split it qualifies is the endpoint's alone
    if (recorded.since === "" || newestOauth === null || !(newestOauth > recorded.since)) problem = recorded;
  }
  const weekly = shown.find((w) => w.window === "seven_day");
  if (problem === null && now !== null && weekly !== undefined) {
    // an endpoint reading ages the same way once the endpoint is off: nothing will replace it
    const live = weekly.source === "oauth" && options.oauthUsage !== false;
    if (!live && now - Date.parse(weekly.at) > STALE_AFTER_MS) problem = { reason: STALE, since: weekly.at };
  }
  const fetchedAt = shown.reduce<string | null>((a, w) => (a === null || w.at > a ? w.at : a), null);
  return {
    fetchedAt,
    windows: shown,
    problem,
    ...(grants.length === 0 ? {} : { grants }),
  };
}

/**
 * The reset of a window that is still ahead of `now`: for `seven_day` the running week's (`runningWeekOf`), for another
 * window the one of its newest reading that has one; else null.
 */
export function readNextReset(reader: Reader, window: string, now: string): string | null {
  if (!hasTable(reader)) return null;
  if (window === "seven_day") {
    const named = runningWeekOf(readLimitWeeks(reader), now)?.named;
    return named === undefined ? null : new Date(Date.parse(named.resetsAt)).toISOString();
  }
  const at = Date.parse(now);
  for (const row of reader.db
    .prepare(
      "SELECT resets_at FROM limit_snapshots WHERE window = ? AND resets_at IS NOT NULL ORDER BY fetched_at DESC",
    )
    .all(window)) {
    const reset = Date.parse(String(row.resets_at));
    if (Number.isFinite(reset) && reset > at) return new Date(reset).toISOString();
  }
  return null;
}

/** One week of the `seven_day` window, from every fetch that named its reset. */
export interface LimitWeek {
  /** the week's reset, rounded to the nearest minute (ISO) */
  resetsAt: string;
  /** resetsAt − 7 days (ISO) */
  startsAt: string;
  /** the highest utilization any reading of the week reported, 0-100 (a grant does not lower it: see `levelPct`) */
  peakPct: number;
  /** how many fetches reported the week */
  readings: number;
  firstReadingAt: string;
  lastReadingAt: string;
  /** the split of the week's latest fetch that had one: product key → points of the weekly limit; null when none had */
  products: Record<string, number> | null;
  /** with `products`: the endpoint's own bounds of that split (`window_started_at`, `as_of`); absent without a split */
  splitWindow?: { from: string; to: string };
  /** the plan as shown (Anthropic's name, else the raw tier) of the week's latest reading that had one; absent when none had (`planAt` is that reading's time) */
  plan?: string;
  planAt?: string;
  /** with `plan`: where that reading's plan came from (NULL with a plan reads as `claude_code`); absent without a plan */
  planOrigin?: PlanOrigin;
  /** every reading of the week, oldest first: its time, its utilization, 0-100, and its source (always set by
   * `readLimitWeeks`; optional only so a week built by hand elsewhere stays one; a point without a source reads as oauth) */
  points?: SegmentReading[];
  /** the newest reading that says the limit is in this week (`followResets`): its time and the reset as it named it; absent when none does */
  named?: { at: string; resetsAt: string };
  // The three below are always set by `readLimitWeeks` (`withGrants`); optional only so a week built by hand stays one
  // (absent: `peakPct`, 0, none).
  /** the level of the week's last segment (`segmentReadings`): `peakPct` until a grant, then what is left of it */
  levelPct?: number;
  /** points of the limit given back inside the week: the sum of `beforePct − afterPct` of its grants; 0 when none */
  grantedPct?: number;
  /** the week's grants, oldest first */
  grants?: LimitGrant[];
}

/** A difference of percentages without the float tail (66 − 18.7). */
const tidyPct = (n: number): number => Math.round(n * 1e6) / 1e6;

/** A week with its level, its points given back and its grants, from its points (`segmentReadings`). */
export function withGrants(week: LimitWeek): LimitWeek {
  const { level, grants } = segmentReadings(week.points ?? []);
  return {
    ...week,
    levelPct: level ?? week.peakPct,
    grantedPct: tidyPct(grants.reduce((sum, g) => sum + g.beforePct - g.afterPct, 0)),
    grants,
  };
}

const WEEK_MS = 7 * 24 * 60 * MINUTE_MS;

/**
 * Which week the limit is in, reading by reading: every week learns the newest reading that names it (`named`), and
 * `runningWeekOf` takes the week named last. A reset can move while the week goes on, and then an idle session still prints
 * the week left behind. So a status-line reading of another week than the last one named counts only when it says something
 * new: the first reading of that reset, a figure over that week's level, or a grant in it, and never a figure it already had.
 * One that says nothing new is `idle`. A reading of the endpoint or a typed one names its week always; one taken after its own
 * reset never does.
 */
function followResets(weeks: readonly (LimitWeek & { resets: Map<string, string> })[]): void {
  const walk = weeks.flatMap((week) => {
    const points = week.points ?? [];
    const { grants, counted } = segmentReadings(points);
    const state = { week, level: Number.NEGATIVE_INFINITY, had: new Set<number>() };
    return points.map((point, i) => ({
      state,
      point,
      first: i === 0,
      counted: counted[i] === true,
      grant: grants.some((g) => g.at === point.at),
    }));
  });
  walk.sort((a, b) => (a.point.at < b.point.at ? -1 : a.point.at > b.point.at ? 1 : 0));
  let current: LimitWeek | null = null;
  for (const { state, point, first, counted, grant } of walk) {
    const { week, level, had } = state;
    // whole percents: the endpoint's 79.6 and the status line's 80 are one figure
    const figure = Math.round(point.pct);
    const news = first || (counted && !had.has(figure) && (grant || figure > Math.round(level)));
    if (counted) state.level = grant ? point.pct : Math.max(level, point.pct);
    had.add(figure);
    const at = Date.parse(point.at);
    if (at >= Date.parse(week.resetsAt)) continue;
    if (week !== current && point.source === "statusline" && !news) {
      point.idle = true;
      continue;
    }
    if (first && current !== null && at < Date.parse(current.resetsAt)) point.moved = true;
    current = week;
    week.named = { at: point.at, resetsAt: week.resets.get(point.at) ?? week.resetsAt };
  }
}

/**
 * The week the limit is in at `now`, the one answer every surface takes its start, its reset and its newest counted reading
 * from: the week named last (`followResets`), while its reset is ahead. When that reset has passed there is none: a week left
 * behind by a moved reset does not come back, though its own reset may still be ahead. Without `now` the reset is not asked.
 */
export function runningWeekOf<T extends Pick<LimitWeek, "resetsAt" | "named">>(
  weeks: readonly T[],
  now?: string,
): T | undefined {
  const last = weeks.reduce<T | undefined>(
    (a, week) => ((week.named?.at ?? "") > (a?.named?.at ?? "") ? week : a),
    undefined,
  );
  if (last === undefined || (now !== undefined && Date.parse(now) >= Date.parse(last.resetsAt)))
    return undefined;
  return last;
}

/**
 * The weeks of the `seven_day` window, oldest first. A week is identified by its reset rounded to the nearest minute (the
 * endpoint's reset jitters by about a second around the hour, and `sameReset` keeps a jitter across the half minute in one
 * week); a fetch that named no reset names no week.
 */
export function readLimitWeeks(reader: Reader): LimitWeek[] {
  if (!hasTable(reader)) return [];
  const readings = reader.db
    .prepare(
      `SELECT fetched_at, utilization, resets_at, ${planColumns(reader)}, ${column(reader, "plan_origin")},
       ${column(reader, "source")} FROM limit_snapshots
       WHERE window = 'seven_day' AND resets_at IS NOT NULL ORDER BY fetched_at`,
    )
    .all();
  const splits = new Map<
    string,
    { products: Record<string, number>; window: { from: string; to: string } }
  >();
  if (hasTable(reader, "limit_breakdown")) {
    for (const row of reader.db
      .prepare(
        "SELECT fetched_at, key, percent_of_limit, window_started_at, as_of FROM limit_breakdown ORDER BY rowid",
      )
      .all()) {
      const at = String(row.fetched_at);
      const split = splits.get(at) ?? {
        products: {},
        window: { from: String(row.window_started_at), to: String(row.as_of) },
      };
      split.products[String(row.key)] = Number(row.percent_of_limit);
      splits.set(at, split);
    }
  }
  // `resets`: the reset as each reading named it, by the reading's time
  const weeks: (LimitWeek & { resets: Map<string, string> })[] = [];
  for (const row of readings) {
    const fetchedAt = String(row.fetched_at);
    const utilization = Number(row.utilization);
    const source: LimitSource = row.source === "statusline" || row.source === "manual" ? row.source : "oauth";
    const reset = Math.round(Date.parse(String(row.resets_at)) / MINUTE_MS) * MINUTE_MS;
    if (!Number.isFinite(reset)) continue;
    const resetsAt = new Date(reset).toISOString();
    const named = String(row.resets_at);
    const week =
      weeks.find((w) => w.resetsAt === resetsAt) ?? weeks.find((w) => sameReset(named, w.resetsAt));
    // rows come oldest first, so the last fetch with a split wins
    const split = splits.get(fetchedAt) ?? null;
    const plan = shownPlan(row);
    const planOrigin: PlanOrigin = row.plan_origin === "user" ? "user" : "claude_code";
    if (week === undefined) {
      weeks.push({
        resets: new Map([[fetchedAt, named]]),
        resetsAt,
        startsAt: new Date(reset - WEEK_MS).toISOString(),
        peakPct: utilization,
        readings: 1,
        firstReadingAt: fetchedAt,
        lastReadingAt: fetchedAt,
        points: [{ at: fetchedAt, pct: utilization, source }],
        products: split === null ? null : split.products,
        ...(split === null ? {} : { splitWindow: split.window }),
        ...(plan === null ? {} : { plan, planAt: fetchedAt, planOrigin }),
      });
      continue;
    }
    week.peakPct = Math.max(week.peakPct, utilization);
    week.readings += 1;
    week.lastReadingAt = fetchedAt;
    week.points?.push({ at: fetchedAt, pct: utilization, source });
    week.resets.set(fetchedAt, named);
    if (split !== null) {
      week.products = split.products;
      week.splitWindow = split.window;
    }
    if (plan !== null) {
      week.plan = plan;
      week.planAt = fetchedAt;
      week.planOrigin = planOrigin;
    }
  }
  followResets(weeks);
  return weeks
    .map(({ resets: _resets, ...week }) => withGrants(week))
    .sort((a, b) => (a.resetsAt < b.resetsAt ? -1 : a.resetsAt > b.resetsAt ? 1 : 0));
}

/**
 * The breakdown of the newest successful fetch; null when that fetch had none (an older fetch's split is never shown as
 * the current one) or the store predates the table.
 */
export function readLimitBreakdown(reader: Reader): LimitBreakdown | null {
  const fetchedAt = lastLimitsFetchAt(reader);
  if (fetchedAt === null || !hasTable(reader, "limit_breakdown")) return null;
  const rows = reader.db
    .prepare(
      `SELECT key, display_name, percent, percent_of_limit, window_started_at, as_of FROM limit_breakdown
       WHERE fetched_at = ? ORDER BY rowid`,
    )
    .all(fetchedAt);
  const first = rows[0];
  if (first === undefined) return null;
  return {
    windowStartedAt: String(first.window_started_at),
    asOf: String(first.as_of),
    rows: rows.map((row) => ({
      key: String(row.key),
      displayName: String(row.display_name),
      percent: Number(row.percent),
      percentOfLimit: Number(row.percent_of_limit),
    })),
  };
}
