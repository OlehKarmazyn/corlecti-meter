import type { DatabaseSync } from "node:sqlite";

// The summary of the requests per session and quarter hour of UTC (`usage_quarters`): the one file that names the table. It is
// derived: whoever writes requests builds the rows of the sessions it touched again, in the same transaction.

const KEYS = "session_text, quarter, host_text, project_root_text, model_text, cwd_text";
const SUMS = "requests, input, output, cache_read, cache_w5m, cache_w1h";

/** `2026-10-01T10:15` for every time from 10:15:00.000 to 10:29:59.999: the start of the quarter hour. */
const QUARTER = "substr(ts_utc, 1, 14) || printf('%02d', CAST(substr(ts_utc, 15, 2) AS INTEGER) / 15 * 15)";

const FRESH = `SELECT session_text, ${QUARTER} AS quarter, host_text, project_root_text, model_text, cwd_text,
  count(*) AS requests, sum(input) AS input, sum(output) AS output, sum(cache_read) AS cache_read,
  sum(cache_w5m) AS cache_w5m, sum(cache_w1h) AS cache_w1h FROM request_rows`;
const GROUP = "GROUP BY 1, 2, 3, 4, 5, 6";

export const SUMMARY_TABLE: readonly string[] = [
  `CREATE TABLE usage_quarters (
    session_text INTEGER NOT NULL,
    quarter TEXT NOT NULL,
    host_text INTEGER NOT NULL,
    project_root_text INTEGER,
    model_text INTEGER NOT NULL,
    cwd_text INTEGER,
    requests INTEGER NOT NULL,
    input INTEGER NOT NULL,
    output INTEGER NOT NULL,
    cache_read INTEGER NOT NULL,
    cache_w5m INTEGER NOT NULL,
    cache_w1h INTEGER NOT NULL
  )`,
  "CREATE INDEX usage_quarters_session ON usage_quarters (session_text)",
];

/** Builds the rows of these sessions again from their requests. Call inside the transaction that changed them. */
export function refreshSessions(db: DatabaseSync, sessions: Iterable<number>): void {
  const clear = db.prepare("DELETE FROM usage_quarters WHERE session_text = ?");
  const build = db.prepare(
    `INSERT INTO usage_quarters (${KEYS}, ${SUMS}) ${FRESH} WHERE session_text = ? ${GROUP}`,
  );
  for (const session of sessions) {
    clear.run(session);
    build.run(session);
  }
}

/** Builds the whole summary again. Call inside a transaction. */
export function buildSummary(db: DatabaseSync): void {
  db.exec("DELETE FROM usage_quarters");
  db.exec(`INSERT INTO usage_quarters (${KEYS}, ${SUMS}) ${FRESH} ${GROUP}`);
}

/**
 * How many rows of the summary differ from the requests they are made of: 0 when it is right. A row that is there twice counts,
 * and totals that differ count as one at least. One statement, so a run that writes in the meantime cannot make a difference up.
 */
export function compareSummary(db: DatabaseSync): number {
  const totals = (table: string, requests: string): string =>
    `SELECT ${requests} || ' ' || total(input) || ' ' || total(output) || ' ' || total(cache_read) || ' ' ||
       total(cache_w5m) || ' ' || total(cache_w1h) FROM ${table}`;
  const row = db
    .prepare(
      `WITH fresh AS MATERIALIZED (${FRESH} ${GROUP}),
       stored AS MATERIALIZED (SELECT ${KEYS}, ${SUMS} FROM usage_quarters),
       differing AS (
         SELECT ${KEYS} FROM (SELECT * FROM fresh EXCEPT SELECT * FROM stored)
         UNION SELECT ${KEYS} FROM (SELECT * FROM stored EXCEPT SELECT * FROM fresh)
         UNION SELECT ${KEYS} FROM stored GROUP BY ${KEYS} HAVING count(*) > 1)
       SELECT (SELECT count(*) FROM differing) AS rows,
         (${totals("request_rows", "count(*)")}) AS kept, (${totals("stored", "CAST(total(requests) AS INTEGER)")}) AS summed`,
    )
    .get();
  const rows = Number(row?.rows);
  return rows === 0 && row?.kept !== row?.summed ? 1 : rows;
}

/** A read of a figure on a store that has no summary yet: it is brought to the new format by the next run that writes. */
export class StoreTooOldError extends Error {
  constructor(busy = false) {
    super(
      busy
        ? "the history is being brought up to date. Run this again in a minute"
        : "the history has the format of an older version of Meter. Run `meter sync` once: it makes a copy of it first, then brings it up to date",
    );
    this.name = "StoreTooOldError";
  }
}

export function hasSummary(db: DatabaseSync): boolean {
  return (
    db
      .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'usage_quarters'")
      .get() !== undefined
  );
}

/** What a read of the summary can be grouped by; `at` is the start of a quarter hour, or of a minute in a quarter that is cut. */
export type UseKey = "session" | "host" | "project" | "model" | "cwd" | "at";

export interface UseRead {
  keys: readonly UseKey[];
  /**
   * instants the caller divides at (ISO). A quarter hour that one of them lies inside of is read from the requests, by the
   * minute; every other quarter is on one side of all of them
   */
  cut?: readonly string[];
  /**
   * starts of quarter hours (`YYYY-MM-DDTHH:mm`, oldest first) at which something changes, a price: the rows are divided there
   * too, also without `at` among the keys, and each says with `since` which of them it follows
   */
  changes?: readonly string[];
  /** only these sessions */
  sessionIds?: readonly string[];
  /** only requests with `ts_utc` in [from, to) */
  from?: string;
  to?: string;
}

export interface UseRow {
  /** the columns of `keys` that were asked for; the others are not there */
  session_id?: string;
  host_id?: string;
  project_root?: string | null;
  model?: string;
  cwd?: string | null;
  at?: string;
  /** only with `changes`: the last of them that its requests do not lie before; "" before the first */
  since?: string;
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheW5m: number;
  cacheW1h: number;
}

const COLUMNS: Record<Exclude<UseKey, "at">, { id: string; name: string; alias: string }> = {
  session: { id: "session_text", name: "session_id", alias: "s" },
  host: { id: "host_text", name: "host_id", alias: "h" },
  project: { id: "project_root_text", name: "project_root", alias: "p" },
  model: { id: "model_text", name: "model", alias: "m" },
  cwd: { id: "cwd_text", name: "cwd", alias: "c" },
};

const QUARTER_MS = 15 * 60 * 1000;
const IDS_PER_QUERY = 500;

/** The start of the quarter hour of an instant, as `usage_quarters.quarter` has it. */
export function quarterOf(instant: string | number): string {
  const ms = typeof instant === "string" ? Date.parse(instant) : instant;
  return new Date(Math.floor(ms / QUARTER_MS) * QUARTER_MS).toISOString().slice(0, 16);
}

const startOfQuarter = (quarter: string): number => Date.parse(`${quarter}:00.000Z`);

/** The sums of the requests, by `keys`, from the summary and, for the quarters that are cut, from the requests themselves. */
export function readUse(reader: { db: DatabaseSync }, asked: UseRead): UseRow[] {
  const { db } = reader;
  if (!hasSummary(db)) throw new StoreTooOldError();
  const { keys, sessionIds, from, to } = asked;
  const edges = [...(asked.cut ?? []), from, to].filter((edge) => edge !== undefined);
  // the quarters that an edge lies inside of
  const cut = [
    ...new Set(edges.filter((edge) => Date.parse(edge) % QUARTER_MS !== 0).map((edge) => quarterOf(edge))),
  ];
  const named = keys.filter((key) => key !== "at").map((key) => COLUMNS[key]);
  const byTime = keys.includes("at");
  const joins = named.map((c) => `LEFT JOIN texts ${c.alias} ON ${c.alias}.id = u.${c.id}`).join(" ");
  // the newest first: the first one a time does not lie before is the one it follows
  const changes = [...(asked.changes ?? [])].reverse();
  const divided = changes.length > 0;
  const since = (at: string): string =>
    `CASE ${changes.map(() => `WHEN ${at} >= ? THEN ?`).join(" ")} ELSE '' END AS since`;
  const sinceValues = changes.flatMap((change) => [change, change]);
  const select = (at: string, sums: string): string =>
    [
      ...named.map((c) => `${c.alias}.text AS ${c.name}`),
      ...(byTime ? [`${at} AS at`] : []),
      ...(divided ? [since(at)] : []),
      sums,
    ].join(", ");
  const groupBy = (at: string): string => {
    const columns = [
      ...named.map((c) => `u.${c.id}`),
      ...(byTime ? [at] : []),
      ...(divided ? ["since"] : []),
    ];
    return columns.length === 0 ? "" : ` GROUP BY ${columns.join(", ")}`;
  };

  const rows: UseRow[] = [];
  const read = (sql: string, values: (string | number)[]): void => {
    const run = (ids: readonly string[] | null): void => {
      const where =
        ids === null
          ? ""
          : ` AND u.session_text IN (SELECT id FROM texts WHERE text IN (${ids.map(() => "?").join(", ")}))`;
      const bound = [...sinceValues, ...values, ...(ids ?? [])];
      for (const r of db.prepare(sql.replace("$SESSIONS", where)).all(...bound)) {
        // a sum over no row at all is one row of nothing
        if (r.requests === null || Number(r.requests) === 0) continue;
        const row: UseRow = {
          requests: Number(r.requests),
          input: Number(r.input),
          output: Number(r.output),
          cacheRead: Number(r.cache_read),
          cacheW5m: Number(r.cache_w5m),
          cacheW1h: Number(r.cache_w1h),
        };
        if (r.session_id !== undefined) row.session_id = String(r.session_id);
        if (r.host_id !== undefined) row.host_id = String(r.host_id);
        if (r.project_root !== undefined)
          row.project_root = r.project_root === null ? null : String(r.project_root);
        if (r.model !== undefined) row.model = String(r.model);
        if (r.cwd !== undefined) row.cwd = r.cwd === null ? null : String(r.cwd);
        if (r.at !== undefined) row.at = String(r.at);
        if (r.since !== undefined) row.since = String(r.since);
        rows.push(row);
      }
    };
    if (sessionIds === undefined) run(null);
    else {
      for (let start = 0; start < sessionIds.length; start += IDS_PER_QUERY) {
        run(sessionIds.slice(start, start + IDS_PER_QUERY));
      }
    }
  };

  // the whole quarters inside [from, to) that are not cut
  const bounds: string[] = [];
  const values: string[] = [];
  if (from !== undefined) {
    bounds.push("u.quarter >= ?");
    values.push(quarterOf(Math.ceil(Date.parse(from) / QUARTER_MS) * QUARTER_MS));
  }
  if (to !== undefined) {
    bounds.push("u.quarter < ?");
    values.push(quarterOf(to));
  }
  if (cut.length > 0) {
    bounds.push(`u.quarter NOT IN (${cut.map(() => "?").join(", ")})`);
    values.push(...cut);
  }
  read(
    `SELECT ${select("u.quarter", "sum(u.requests) AS requests, sum(u.input) AS input, sum(u.output) AS output, sum(u.cache_read) AS cache_read, sum(u.cache_w5m) AS cache_w5m, sum(u.cache_w1h) AS cache_w1h")}
     FROM usage_quarters u ${joins} WHERE ${bounds.length === 0 ? "1" : bounds.join(" AND ")}$SESSIONS${groupBy("u.quarter")}`,
    values,
  );

  const minute = "substr(u.ts_utc, 1, 16)";
  for (const quarter of cut) {
    const start = new Date(startOfQuarter(quarter)).toISOString();
    const end = new Date(startOfQuarter(quarter) + QUARTER_MS).toISOString();
    read(
      `SELECT ${select(minute, "count(*) AS requests, sum(u.input) AS input, sum(u.output) AS output, sum(u.cache_read) AS cache_read, sum(u.cache_w5m) AS cache_w5m, sum(u.cache_w1h) AS cache_w1h")}
       FROM request_rows u ${joins} WHERE u.ts_utc >= ? AND u.ts_utc < ?$SESSIONS${groupBy(minute)}`,
      [from !== undefined && from > start ? from : start, to !== undefined && to < end ? to : end],
    );
  }
  return rows;
}

/** The hosts of the requests, sorted; from the summary where there is one. */
export function readHosts(db: DatabaseSync): string[] {
  const rows = hasSummary(db)
    ? db.prepare(
        "SELECT text AS host_id FROM texts WHERE id IN (SELECT host_text FROM usage_quarters) ORDER BY text",
      )
    : db.prepare("SELECT DISTINCT host_id FROM requests ORDER BY host_id");
  return rows.all().map((row) => String(row.host_id));
}

/** The ids of sessions with a request that begin with these letters; sessions of the summary only. */
export function sessionsBeginning(db: DatabaseSync, beginning: string): string[] {
  if (!hasSummary(db)) throw new StoreTooOldError();
  return db
    .prepare(
      `SELECT text AS session_id FROM texts
       WHERE substr(text, 1, length(?)) = ? AND id IN (SELECT session_text FROM usage_quarters)`,
    )
    .all(beginning, beginning)
    .map((row) => String(row.session_id));
}

/**
 * The models of the requests from the quarter hour of `from` (ISO) on, sorted. A store of an older format is read request by
 * request, from `from` itself.
 */
export function readModelsFrom(db: DatabaseSync, from: string): string[] {
  const rows = hasSummary(db)
    ? db
        .prepare(
          "SELECT text AS model FROM texts WHERE id IN (SELECT model_text FROM usage_quarters WHERE quarter >= ?) ORDER BY text",
        )
        .all(quarterOf(from))
    : db.prepare("SELECT DISTINCT model FROM requests WHERE ts_utc >= ? ORDER BY model").all(from);
  return rows.map((row) => String(row.model));
}
