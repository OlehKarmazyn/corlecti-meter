import type { Config } from "../config/index.js";
import type { ActivityObject, PeriodObject } from "../contract/period.js";
import { type AllocatedRow, allocateSessionCost } from "../pricing/allocate.js";
import {
  type Calibration,
  type CalibrationSource,
  calibrationFactor,
  calibrationSource,
} from "../pricing/calibration.js";
import { pricingTable } from "../pricing/cost.js";
import { assertPricingCurrent } from "../pricing/version.js";
import { addDays, localDay } from "../rules/day.js";
import {
  readFirstRequestAt,
  readSessionIdsBetween,
  readSessionModelTokens,
  readSessionRows,
  readSessionsForCost,
  type SessionRow,
  type StoredSession,
} from "../store/pricing.js";
import {
  type CwdRow,
  readCwdRows,
  readProjectCwds,
  readPromptMinutes,
  readPromptRootMinutes,
  readRateLimitHits,
  readRequestQuarters,
} from "../store/rollup.js";
import type { Reader } from "../store/sources.js";
import { folderRow, foldersByProject, orderFolders, type ProjectFolders } from "./folders.js";
import { type RollupInputs, rollup } from "./rollup.js";
import {
  calibrationWindow,
  PeriodError,
  type PeriodWindow,
  parsePeriod,
  periodWindow,
  zonedDayStartUtc,
} from "./time.js";
import { groupRows } from "./view.js";

// The read path shared by query, report, status and (05) sync: store -> price guard -> calibration -> allocation ->
// rollup inputs. It is the only place that wires the pieces, so every number comes the same way (SSOT).

/** What the cost of a window bounded by timestamps needs (`windowCost`); its requests are read by the window. */
export interface CostSnapshot {
  timezone: string;
  sessions: StoredSession[];
  calibrationSource: CalibrationSource;
  /** calibration per local day (the 30 days ending at that day's end), filled on demand and shared by every period */
  dayCalibrations: Map<string, Calibration>;
}

export interface Snapshot extends CostSnapshot {
  rows: SessionRow[];
  /** requests per quarter hour of UTC */
  requestQuarters: RollupInputs["requestMinutes"];
  promptMinutes: RollupInputs["promptMinutes"];
  promptRootMinutes?: RollupInputs["promptRootMinutes"];
  rateLimitHits: RollupInputs["rateLimitHits"];
  projectCwds: RollupInputs["projectCwds"];
}

/** The part of `readSnapshot` that a cost needs, by the same guard: for a run that shows no usage figure. */
export function readCostSnapshot(
  reader: Reader,
  timezone: string,
  options: { assumeEmbeddedPrices?: boolean } = {},
): CostSnapshot {
  if (options.assumeEmbeddedPrices !== true) assertPricingCurrent(reader);
  const sessions = readSessionsForCost(reader);
  return {
    timezone,
    sessions,
    calibrationSource: calibrationSource(sessions, readSessionModelTokens(reader)),
    dayCalibrations: new Map(),
  };
}

/**
 * Everything the store holds that a rollup needs. Refuses (PricingVersionMismatchError) before any cost read, unless
 * `assumeEmbeddedPrices`: a dry run that previews what a reprice would publish reads the history at the embedded prices
 * (costs are computed on read, so nothing is written for it).
 */
export function readSnapshot(
  reader: Reader,
  timezone: string,
  options: { assumeEmbeddedPrices?: boolean } = {},
): Snapshot {
  return {
    ...readCostSnapshot(reader, timezone, options),
    rows: readSessionRows(reader, (tsUtc) => localDay(tsUtc, timezone)),
    requestQuarters: readRequestQuarters(reader),
    promptMinutes: readPromptMinutes(reader),
    promptRootMinutes: readPromptRootMinutes(reader),
    rateLimitHits: readRateLimitHits(reader),
    projectCwds: readProjectCwds(reader),
  };
}

/**
 * The snapshot with every computer's rows as this one's: for a target that names one host for all of them. The rows of one day,
 * project and model then add up into one row, and no label of a second computer is left in it.
 */
export function asOneHost(snapshot: Snapshot): Snapshot {
  const plain = <T extends { remote?: string }>(rows: readonly T[]): T[] =>
    rows.map(({ remote: _remote, ...row }) => row as T);
  return { ...snapshot, sessions: plain(snapshot.sessions), rows: plain(snapshot.rows) };
}

function dayCalibration(snapshot: CostSnapshot, day: string): Calibration {
  let found = snapshot.dayCalibrations.get(day);
  if (found === undefined) {
    found = calibrationFactor(snapshot.calibrationSource, {
      from: zonedDayStartUtc(addDays(day, -29), snapshot.timezone),
      to: zonedDayStartUtc(addDays(day, 1), snapshot.timezone),
    });
    snapshot.dayCalibrations.set(day, found);
  }
  return found;
}

/**
 * The first local day of the whole store's usage: every request day, and the day of a cost figure without requests (those
 * sessions are in `rows` whatever the window). It is the first `date` of the local page's usage table; a published table starts
 * at the first request or prompt, so there a cost figure older than both has no row.
 */
function firstUsageDay(snapshot: Snapshot, rows: readonly AllocatedRow[]): string | null {
  let first: string | null = null;
  for (const { day } of [...snapshot.rows, ...rows]) if (first === null || day < first) first = day;
  return first;
}

/**
 * Rollup inputs for one period. Every session is allocated with its rows together, unrounded (the rollup rounds).
 * A session without cost-state is priced at the calibration of the 30 days ending at the end of ITS last local
 * day, so one day costs the same in every object (month, today, last7, status.json); the `calibration` block
 * handed on is the one of the period's own end, and is informational. Sessions without cost-state that have no row
 * between `fromDay` (default: the start of the previous period) and the window's end are skipped: nothing of them
 * would be read. A caller that rolls several windows up from one input passes the earliest day it needs.
 */
export function rollupInputs(
  snapshot: Snapshot,
  window: PeriodWindow,
  fromDay: string = window.previous.start,
): RollupInputs {
  const calibration = calibrationFactor(
    snapshot.calibrationSource,
    calibrationWindow(window, snapshot.timezone),
  );
  const relevant = (rows: SessionRow[]): boolean => rows.some((r) => r.day >= fromDay && r.day <= window.end);
  const rowsBySession = new Map<string, SessionRow[]>();
  for (const row of snapshot.rows) {
    const list = rowsBySession.get(row.sessionId) ?? [];
    list.push(row);
    rowsBySession.set(row.sessionId, list);
  }
  const sessions = [...snapshot.sessions];
  const known = new Set(sessions.map((s) => s.sessionId));
  for (const sessionId of rowsBySession.keys()) {
    if (!known.has(sessionId)) {
      sessions.push({ sessionId, projectRoot: null, lastTs: null, ccCostUsd: null, ccModelUsage: {} });
    }
  }
  const rows: AllocatedRow[] = [];
  // a session with a cost figure that the allocation could not place (no request, no timestamp) would vanish from every
  // total; it is counted here and named in the warnings instead (without its id: only counts and costs leave the machine)
  let unplaced = 0;
  let unplacedCents = 0;
  for (const session of sessions) {
    const own = rowsBySession.get(session.sessionId) ?? [];
    if (session.ccCostUsd === null && !relevant(own)) continue;
    const lastDay =
      session.lastTs !== null
        ? localDay(session.lastTs, snapshot.timezone)
        : own.reduce((latest, r) => (r.day > latest ? r.day : latest), "");
    const allocation = allocateSessionCost(session, own, {
      timezone: snapshot.timezone,
      calibration: session.ccCostUsd === null && lastDay !== "" ? dayCalibration(snapshot, lastDay) : null,
    });
    rows.push(...allocation.rows);
    if (session.ccCostUsd !== null && allocation.rows.length === 0) {
      unplaced += 1;
      unplacedCents += Math.round(session.ccCostUsd * 100);
    }
  }
  const warnings =
    unplaced === 0
      ? []
      : [
          `cost figure of ${unplaced} session${unplaced === 1 ? "" : "s"} ($${(unplacedCents / 100).toFixed(2)} in total) has no requests and no timestamp; that cost is not placed in any period`,
        ];
  return {
    rows,
    requestMinutes: snapshot.requestQuarters,
    promptMinutes: snapshot.promptMinutes,
    promptRootMinutes: snapshot.promptRootMinutes,
    rateLimitHits: snapshot.rateLimitHits,
    projectCwds: snapshot.projectCwds,
    calibration: { overall: calibration.overall, window: calibration.window, byModel: calibration.byModel },
    pricingVersion: pricingTable().version,
    firstDay: firstUsageDay(snapshot, rows),
    warnings,
  };
}

/** The API-equivalent cost of a window bounded by timestamps, with what says whether it covers the window whole. */
export interface WindowCost {
  /** unrounded */
  costUsd: number;
  /** the store's first request on any host; null when it has none */
  firstRequestAt: string | null;
  /** tokens inside the window of a model without a price and without a cost-state to cover it (their cost is 0) */
  unpricedTokens: number;
}

const MINUTE_MS = 60_000;

function minuteStart(iso: string): string {
  return new Date(Math.floor(Date.parse(iso) / MINUTE_MS) * MINUTE_MS).toISOString();
}

/** Where a row of `windowRows` lies: before the window's first minute, inside it, or after its last one. */
export type WindowPart = "before" | "in" | "after";

/** The whole minutes a window bounded by timestamps covers: the minute of `from` and the minute of `to` both count. */
export function windowMinutes(window: { from: string; to: string }): { lo: string; hi: string } {
  return {
    lo: minuteStart(window.from),
    hi: new Date(Date.parse(minuteStart(window.to)) + MINUTE_MS).toISOString(),
  };
}

/**
 * The allocated rows of every session with a request in `[from, to)`, on every host, by the path `rollupInputs` takes
 * (allocation of each session over all its rows, the same calibration), cut by timestamps instead of local days: a quarter
 * hour that an edge of the window lies inside of is read by the minute, so the window is exact to the minute. A row's `part`
 * says where it lies; `day` is its local day.
 */
export function windowRows(
  reader: Reader,
  snapshot: CostSnapshot,
  window: { from: string; to: string },
): (AllocatedRow & { part: WindowPart })[] {
  const { lo, hi } = windowMinutes(window);
  const ids = readSessionIdsBetween(reader, lo, hi);
  const partOf = (tsUtc: string): WindowPart => (tsUtc < lo ? "before" : tsUtc < hi ? "in" : "after");
  // the fold key carries the local day (for the calibration) and where the minute lies
  const rows =
    ids.length === 0
      ? []
      : readSessionRows(reader, (tsUtc) => `${localDay(tsUtc, snapshot.timezone)}|${partOf(tsUtc)}`, ids, [
          lo,
          hi,
        ]);
  const rowsBySession = new Map<string, SessionRow[]>();
  for (const row of rows) {
    const list = rowsBySession.get(row.sessionId) ?? [];
    list.push(row);
    rowsBySession.set(row.sessionId, list);
  }
  const sessionOf = new Map(snapshot.sessions.map((s) => [s.sessionId, s]));
  const found: (AllocatedRow & { part: WindowPart })[] = [];
  for (const [sessionId, own] of rowsBySession) {
    const session: StoredSession = sessionOf.get(sessionId) ?? {
      sessionId,
      projectRoot: null,
      lastTs: null,
      ccCostUsd: null,
      ccModelUsage: {},
    };
    const lastDay =
      session.lastTs !== null
        ? localDay(session.lastTs, snapshot.timezone)
        : own.reduce((latest, r) => (r.day.slice(0, 10) > latest ? r.day.slice(0, 10) : latest), "");
    const allocation = allocateSessionCost(session, own, {
      timezone: snapshot.timezone,
      calibration: session.ccCostUsd === null && lastDay !== "" ? dayCalibration(snapshot, lastDay) : null,
    });
    for (const row of allocation.rows) {
      found.push({ ...row, day: row.day.slice(0, 10), part: row.day.slice(11) as WindowPart });
    }
  }
  return found;
}

/** The cost of `[from, to)` on every host: the rows of `windowRows` inside the window, summed. */
export function windowCost(
  reader: Reader,
  snapshot: CostSnapshot,
  window: { from: string; to: string },
): WindowCost {
  let costUsd = 0;
  let unpricedTokens = 0;
  for (const row of windowRows(reader, snapshot, window)) {
    if (row.part !== "in") continue;
    costUsd += row.costUsd;
    if (row.costBasis !== "cc_allocated") unpricedTokens += row.unpricedTokens;
  }
  return { costUsd, firstRequestAt: readFirstRequestAt(reader), unpricedTokens };
}

/** A `--period` argument (default: the month of `now`), validated against the zone. Throws PeriodError. */
export function resolvePeriod(
  arg: string | undefined,
  timezone: string,
  now: string,
): { kind: ReturnType<typeof parsePeriod>["kind"]; period?: string } {
  const spec = parsePeriod(arg ?? localDay(now, timezone).slice(0, 7));
  if (spec.kind !== "activity") periodWindow({ kind: spec.kind, period: spec.period, tz: timezone }, now);
  return spec;
}

type RollupConfig = Pick<Config, "timezone" | "hostLabel" | "aliases" | "groups">;

/** One contract object for a `--period` argument, read from the store. */
export function periodObject(
  reader: Reader,
  config: RollupConfig,
  arg: string | undefined,
  context: { now: string; home: string },
): PeriodObject | ActivityObject {
  const { now, home } = context;
  const spec = resolvePeriod(arg, config.timezone, now);
  const snapshot = readSnapshot(reader, config.timezone);
  const dims = {
    period: spec.period,
    tz: config.timezone,
    host: config.hostLabel,
    aliases: config.aliases,
    groups: config.groups,
    home,
  };
  if (spec.kind === "activity") {
    const window = periodWindow({ kind: "today", tz: config.timezone }, now);
    return rollup(rollupInputs(snapshot, window), { ...dims, kind: "activity" }, { now });
  }
  const window = periodWindow({ kind: spec.kind, period: spec.period, tz: config.timezone }, now);
  return rollup(rollupInputs(snapshot, window), { ...dims, kind: spec.kind }, { now });
}

/** display name -> its cents as `query --by project` shows them (n/a -> 0) */
function projectCentsOf(period: PeriodObject): Map<string, number> {
  return new Map(
    groupRows(period, "project").map((g) => [g.name, g.cost === null ? 0 : Math.round(g.cost * 100)]),
  );
}

/**
 * One usage period and its folder split, for `query --by folder`: the folders of each project sum to the cents
 * `query --by project` shows for it. The cwd read is bounded by the period's window and never rides the snapshot, so the
 * split never reaches the publishing path. Throws PeriodError for `activity`.
 */
export function periodFolders(
  reader: Reader,
  config: RollupConfig,
  arg: string | undefined,
  context: { now: string; home: string },
): { period: PeriodObject; folders: ProjectFolders[] } {
  const { now, home } = context;
  const tz = config.timezone;
  const spec = resolvePeriod(arg, tz, now);
  if (spec.kind === "activity") throw new PeriodError("--by folder needs a usage period, not activity");
  const snapshot = readSnapshot(reader, tz);
  const window = periodWindow({ kind: spec.kind, period: spec.period, tz }, now);
  const inputs = rollupInputs(snapshot, window);
  const naming = { aliases: config.aliases, groups: config.groups };
  const period = rollup(
    inputs,
    { kind: spec.kind, period: spec.period, tz, host: config.hostLabel, ...naming, home },
    { now },
  );
  const cwdRows = readCwdRows(reader, (ts) => localDay(ts, tz), { from: window.startUtc, to: window.endUtc });
  const rows = inputs.rows.filter((r) => r.day >= window.start && r.day <= window.end);
  const folders = foldersByProject(
    { rows, cwdRows, projectCwds: inputs.projectCwds, projectCents: projectCentsOf(period) },
    naming,
    home,
  );
  return { period, folders };
}

/**
 * The folder split per named range of local days (inclusive), for the local dashboard. Each local day is split against
 * its own cents (as the `day` period shows them), and a range sums its days' folders in whole cents, so a range's folders
 * sum to the project figure summed from the day rows over the same days. One snapshot, one cwd read.
 */
export function rangeFolders(
  reader: Reader,
  config: RollupConfig,
  ranges: Record<string, { start: string; end: string }>,
  context: { now: string; home: string; snapshot?: Snapshot },
): Record<string, ProjectFolders[]> {
  const { now, home } = context;
  const tz = config.timezone;
  const named = Object.entries(ranges);
  if (named.length === 0) return {};
  const earliest = named.reduce((a, [, r]) => (r.start < a ? r.start : a), named[0]?.[1].start ?? "");
  const latest = named.reduce((a, [, r]) => (r.end > a ? r.end : a), named[0]?.[1].end ?? "");
  const snapshot = context.snapshot ?? readSnapshot(reader, tz);
  const inputs = rollupInputs(snapshot, periodWindow({ kind: "day", period: latest, tz }, now), earliest);
  const naming = { aliases: config.aliases, groups: config.groups };
  const cwdRows = readCwdRows(reader, (ts) => localDay(ts, tz), {
    from: zonedDayStartUtc(earliest, tz),
    to: zonedDayStartUtc(addDays(latest, 1), tz),
  });
  const rowsByDay = new Map<string, AllocatedRow[]>();
  for (const row of inputs.rows) {
    if (row.day < earliest || row.day > latest) continue;
    const list = rowsByDay.get(row.day) ?? [];
    list.push(row);
    rowsByDay.set(row.day, list);
  }
  const cwdByDay = new Map<string, CwdRow[]>();
  for (const row of cwdRows) {
    const list = cwdByDay.get(row.day) ?? [];
    list.push(row);
    cwdByDay.set(row.day, list);
  }
  const byDay = new Map<string, ProjectFolders[]>();
  for (const [day, rows] of rowsByDay) {
    const period = rollup(
      { ...inputs, rows },
      { kind: "day", period: day, tz, host: config.hostLabel, ...naming, home },
      { now },
    );
    byDay.set(
      day,
      foldersByProject(
        {
          rows,
          cwdRows: cwdByDay.get(day) ?? [],
          projectCwds: inputs.projectCwds,
          projectCents: projectCentsOf(period),
        },
        naming,
        home,
      ),
    );
  }
  const result: Record<string, ProjectFolders[]> = {};
  for (const [name, range] of named) {
    const sums = new Map<
      string,
      Map<string, { cents: number; unpricedTokens: number; tokens: number; requests: number }>
    >();
    for (const [day, projects] of byDay) {
      if (day < range.start || day > range.end) continue;
      for (const { project, folders } of projects) {
        const into = sums.get(project) ?? new Map();
        for (const f of folders) {
          const t = into.get(f.folder) ?? { cents: 0, unpricedTokens: 0, tokens: 0, requests: 0 };
          t.cents += f.cost === null ? 0 : Math.round(f.cost * 100);
          t.unpricedTokens += f.unpricedTokens;
          t.tokens += f.tokens;
          t.requests += f.requests;
          into.set(f.folder, t);
        }
        sums.set(project, into);
      }
    }
    result[name] = orderFolders(
      [...sums].map(([project, folders]) => {
        const rows = [...folders].map(([folder, t]) => ({
          cents: t.cents,
          row: folderRow(folder, t.cents, t),
        }));
        return { project, cents: rows.reduce((a, f) => a + f.cents, 0), folders: rows };
      }),
    );
  }
  return result;
}
