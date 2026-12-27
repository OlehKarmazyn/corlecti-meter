import type { AllocatedRow } from "../../src/pricing/allocate.js";
import { allocateSessionCost } from "../../src/pricing/allocate.js";
import { type Calibration, calibrationFactor } from "../../src/pricing/calibration.js";
import type { CostSnapshot, WindowPart } from "../../src/rollup/read.js";
import { zonedDayStartUtc } from "../../src/rollup/time.js";
import { addDays, localDay } from "../../src/rules/day.js";
import type { SessionModelTokens, SessionRow, StoredSession } from "../../src/store/pricing.js";
import { remoteLabelOf } from "../../src/store/remotes.js";
import type { CwdRow } from "../../src/store/rollup.js";
import type { Reader } from "../../src/store/sources.js";

// The readers as they were before the summary of the quarter hours: they group `requests` by the minute. They are the measure
// the readers of the program are held to (`summary-reference.test.ts`) and are never changed after they were copied here.

const IDS_PER_QUERY = 500;

function compare(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a < b ? -1 : 1;
}

/**
 * Request aggregates of sessions (all sessions when `sessionIds` is omitted) folded to (session, local day, project,
 * model), sorted by that key. SQL groups by UTC minute and `dayOf` folds minutes to days, so any time zone is exact
 * (offsets are whole minutes). Cost is linear per model, so aggregates price exactly.
 */
export function readSessionRows(
  reader: Reader,
  dayOf: (tsUtc: string) => string,
  sessionIds?: readonly string[],
): SessionRow[] {
  const folded = new Map<string, SessionRow>();
  const fold = (rows: Record<string, unknown>[]): void => {
    for (const r of rows) {
      const sessionId = String(r.session_id);
      const remote = remoteLabelOf(String(r.host_id));
      const projectRoot = r.project_root === null ? null : String(r.project_root);
      const model = String(r.model);
      const day = dayOf(`${String(r.minute)}:00.000Z`);
      const key = JSON.stringify([sessionId, remote, day, projectRoot, model]);
      const row: SessionRow = folded.get(key) ?? {
        sessionId,
        ...(remote === null ? {} : { remote }),
        day,
        projectRoot,
        model,
        at: "",
        requests: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheW5m: 0,
        cacheW1h: 0,
      };
      row.requests += Number(r.requests);
      row.input += Number(r.input);
      row.output += Number(r.output);
      row.cacheRead += Number(r.cache_read);
      row.cacheW5m += Number(r.cache_w5m);
      row.cacheW1h += Number(r.cache_w1h);
      folded.set(key, row);
    }
  };
  const select = `SELECT host_id, session_id, project_root, model, substr(ts_utc, 1, 16) AS minute, count(*) AS requests,
      sum(input) AS input, sum(output) AS output, sum(cache_read) AS cache_read, sum(cache_w5m) AS cache_w5m,
      sum(cache_w1h) AS cache_w1h FROM requests`;
  const group = "GROUP BY host_id, session_id, project_root, model, minute";
  if (sessionIds === undefined) {
    fold(reader.db.prepare(`${select} ${group}`).all());
  } else {
    for (let start = 0; start < sessionIds.length; start += IDS_PER_QUERY) {
      const slice = sessionIds.slice(start, start + IDS_PER_QUERY);
      const where = `WHERE session_id IN (${slice.map(() => "?").join(", ")})`;
      fold(reader.db.prepare(`${select} ${where} ${group}`).all(...slice));
    }
  }
  return [...folded.values()].sort(
    (a, b) =>
      compare(a.sessionId, b.sessionId) ||
      compare(a.day, b.day) ||
      compare(a.projectRoot, b.projectRoot) ||
      compare(a.model, b.model) ||
      compare(a.remote ?? null, b.remote ?? null),
  );
}

/** The sessions with a request at or after `from` and before `to` (ISO, compared as stored), sorted; every host. */
export function readSessionIdsBetween(reader: Reader, from: string, to: string): string[] {
  return reader.db
    .prepare("SELECT DISTINCT session_id FROM requests WHERE ts_utc >= ? AND ts_utc < ? ORDER BY session_id")
    .all(from, to)
    .map((r) => String(r.session_id));
}

/** Token sums per (session, model), for the calibration. */
export function readSessionModelTokens(reader: Reader): SessionModelTokens[] {
  return reader.db
    .prepare(
      `SELECT session_id, model, sum(input) AS input, sum(output) AS output, sum(cache_read) AS cache_read,
         sum(cache_w5m) AS cache_w5m, sum(cache_w1h) AS cache_w1h
       FROM requests GROUP BY session_id, model`,
    )
    .all()
    .map((r) => ({
      sessionId: String(r.session_id),
      model: String(r.model),
      at: "",
      input: Number(r.input),
      output: Number(r.output),
      cacheRead: Number(r.cache_read),
      cacheW5m: Number(r.cache_w5m),
      cacheW1h: Number(r.cache_w1h),
    }));
}

/** Requests per UTC minute (`YYYY-MM-DDTHH:mm`), oldest first. */
export function readRequestMinutes(reader: Reader): { minute: string; requests: number }[] {
  return reader.db
    .prepare(
      "SELECT substr(ts_utc, 1, 16) AS minute, count(*) AS requests FROM requests GROUP BY minute ORDER BY minute",
    )
    .all()
    .map((r) => ({ minute: String(r.minute), requests: Number(r.requests) }));
}

/**
 * The cwds of requests whose project root is a transcript slug (not an absolute path), counted per root and cwd:
 * the only way to give such a project a readable name.
 */
export function readProjectCwds(reader: Reader): { root: string; cwd: string; count: number }[] {
  return reader.db
    .prepare(
      `SELECT project_root, cwd, count(*) AS n FROM requests
       WHERE project_root IS NOT NULL AND cwd IS NOT NULL AND substr(project_root, 1, 1) <> '/'
       GROUP BY project_root, cwd`,
    )
    .all()
    .map((r) => ({ root: String(r.project_root), cwd: String(r.cwd), count: Number(r.n) }));
}

/**
 * Token sums per (session, local day, project, model, cwd), the folder split's only read. SQL groups by UTC minute and
 * `dayOf` folds minutes to days, exactly as `readSessionRows` folds, so each row of that read finds its own cwd rows.
 * `range` keeps requests with `ts_utc` in [from, to), compared as stored. Sorted by session, day, project, model, remote,
 * cwd (null first).
 */
export function readCwdRows(
  reader: Reader,
  dayOf: (tsUtc: string) => string,
  range?: { from: string; to: string },
): CwdRow[] {
  const select = `SELECT host_id, session_id, project_root, model, cwd, substr(ts_utc, 1, 16) AS minute, count(*) AS requests,
      sum(input) AS input, sum(output) AS output, sum(cache_read) AS cache_read, sum(cache_w5m) AS cache_w5m,
      sum(cache_w1h) AS cache_w1h FROM requests`;
  const group = "GROUP BY host_id, session_id, project_root, model, minute, cwd";
  const rows =
    range === undefined
      ? reader.db.prepare(`${select} ${group}`).all()
      : reader.db.prepare(`${select} WHERE ts_utc >= ? AND ts_utc < ? ${group}`).all(range.from, range.to);
  const folded = new Map<string, CwdRow>();
  for (const r of rows) {
    const sessionId = String(r.session_id);
    const remote = remoteLabelOf(String(r.host_id));
    const projectRoot = r.project_root === null ? null : String(r.project_root);
    const model = String(r.model);
    const cwd = r.cwd === null ? null : String(r.cwd);
    const day = dayOf(`${String(r.minute)}:00.000Z`);
    const key = JSON.stringify([sessionId, remote, day, projectRoot, model, cwd]);
    const row: CwdRow = folded.get(key) ?? {
      sessionId,
      ...(remote === null ? {} : { remote }),
      day,
      projectRoot,
      model,
      cwd,
      at: "",
      requests: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheW5m: 0,
      cacheW1h: 0,
    };
    row.requests += Number(r.requests);
    row.input += Number(r.input);
    row.output += Number(r.output);
    row.cacheRead += Number(r.cache_read);
    row.cacheW5m += Number(r.cache_w5m);
    row.cacheW1h += Number(r.cache_w1h);
    folded.set(key, row);
  }
  return [...folded.values()].sort(
    (a, b) =>
      compare(a.sessionId, b.sessionId) ||
      compare(a.day, b.day) ||
      compare(a.projectRoot, b.projectRoot) ||
      compare(a.model, b.model) ||
      compare(a.remote ?? null, b.remote ?? null) ||
      compare(a.cwd, b.cwd),
  );
}

/**
 * Every distinct project root the store knows, from its requests and its sessions (`null`: usage with no root, the project
 * `unknown`). The display names come from `projectNames` in `src/rollup/`, which also reads the cwds this store holds.
 */
export function readProjectRoots(reader: Reader): (string | null)[] {
  return reader.db
    .prepare("SELECT project_root FROM requests UNION SELECT project_root FROM sessions")
    .all()
    .map((r) => (r.project_root === null ? null : String(r.project_root)));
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

const MINUTE_MS = 60_000;

function minuteStart(iso: string): string {
  return new Date(Math.floor(Date.parse(iso) / MINUTE_MS) * MINUTE_MS).toISOString();
}

/** The whole minutes a window bounded by timestamps covers: the minute of `from` and the minute of `to` both count. */
function windowMinutes(window: { from: string; to: string }): { lo: string; hi: string } {
  return {
    lo: minuteStart(window.from),
    hi: new Date(Date.parse(minuteStart(window.to)) + MINUTE_MS).toISOString(),
  };
}

/**
 * The allocated rows of every session with a request in `[from, to)`, on every host, by the path `rollupInputs` takes
 * (allocation of each session over all its rows, the same calibration), cut by timestamps instead of local days: the rows
 * are folded per minute, so the window is exact to the minute. A row's `part` says where it lies; `day` is its local day.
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
      : readSessionRows(reader, (tsUtc) => `${localDay(tsUtc, snapshot.timezone)}|${partOf(tsUtc)}`, ids);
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
