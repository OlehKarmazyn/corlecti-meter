import { type DatedPrice, type PricedTokens, priceChanges } from "../pricing/cost.js";
import { readForks, readPredecessors } from "./forks.js";
import { type Store, setMeta } from "./index.js";
import { remoteLabelOf } from "./remotes.js";
import type { Reader } from "./sources.js";
import { readModelsFrom, readUse } from "./summary.js";

// The pricing-side queries: session reads with continuation netting, request aggregates for allocation and
// calibration, and the stored price version. SQL stays here; the cost arithmetic lives in src/pricing/.

export interface TokenSums {
  input: number;
  output: number;
  cacheRead: number;
  cacheW5m: number;
  cacheW1h: number;
}

/** model -> Claude Code's own cost figure for it, as stored in `sessions.cc_model_usage` */
export type ModelUsage = Record<string, { costUSD: number }>;

export interface StoredSession {
  sessionId: string;
  /** the remote label of a pulled host's session (`host_id` `remote:<label>`); absent for this computer's sessions */
  remote?: string;
  projectRoot: string | null;
  lastTs: string | null;
  /** null when the session has no cost-state; a successor's figure is already netted of its predecessor's */
  ccCostUsd: number | null;
  ccModelUsage: ModelUsage;
}

/** Requests of one session folded to (local day, project, model). */
export interface SessionRow extends TokenSums {
  sessionId: string;
  /** the remote label of a pulled host's rows (`host_id` `remote:<label>`); absent for this computer's rows */
  remote?: string;
  day: string;
  projectRoot: string | null;
  model: string;
  requests: number;
  /** when its tokens were used, as far as a price asks: "" from the beginning, else the latest price change before them */
  at: string;
  /** only on a row with tokens on both sides of a price change: the tokens of each side */
  byPrice?: PricedTokens[];
}

export interface SessionModelTokens extends TokenSums {
  sessionId: string;
  model: string;
  at: string;
  byPrice?: PricedTokens[];
}

/** A row of a read that keeps what a price asks of the time of its tokens. */
type TimedRow = TokenSums & { at: string; byPrice?: PricedTokens[] };

const tokensOf = ({ input, output, cacheRead, cacheW5m, cacheW1h }: TokenSums): TokenSums => ({
  input,
  output,
  cacheRead,
  cacheW5m,
  cacheW1h,
});

function addTokens(into: TokenSums, more: TokenSums): void {
  into.input += more.input;
  into.output += more.output;
  into.cacheRead += more.cacheRead;
  into.cacheW5m += more.cacheW5m;
  into.cacheW1h += more.cacheW1h;
}

/**
 * Adds the tokens of one read to a row, `at` being the price change they follow. The row stays one; once it holds tokens of two
 * sides of a change it keeps those of each side apart too (`byPrice`), so that each is priced by its own time.
 */
export function addUse(row: TimedRow, use: TokenSums, at: string): void {
  if (row.byPrice === undefined && at !== row.at) row.byPrice = [{ at: row.at, ...tokensOf(row) }];
  if (row.byPrice !== undefined) {
    const side = row.byPrice.find((part) => part.at === at);
    if (side === undefined) row.byPrice.push({ at, ...tokensOf(use) });
    else addTokens(side, use);
  }
  addTokens(row, use);
}

function finiteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

// Keys are model ids from log data: Object.fromEntries defines own properties, so "__proto__" stays a plain key.
function parseModelUsage(json: unknown): ModelUsage {
  if (typeof json !== "string") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  const entries: [string, { costUSD: number }][] = [];
  for (const [model, usage] of Object.entries(parsed)) {
    const cost = (usage as { costUSD?: unknown } | null)?.costUSD;
    if (finiteNonNegative(cost)) entries.push([model, { costUSD: cost }]);
  }
  return Object.fromEntries(entries);
}

function cost(usage: ModelUsage, model: string): number {
  return Object.hasOwn(usage, model) ? (usage[model]?.costUSD ?? 0) : 0;
}

/**
 * Sessions with their Claude Code cost figure. A continued session's cost-state is cumulative (it restores the
 * predecessor's figure), so the successor's own cost is its figure minus its immediate predecessor's raw figure, per
 * model too, floored at 0; a predecessor with no row or no cost-state subtracts nothing. A fork's figure restores its
 * source's in the same way, but the source goes on after the fork, so there is nothing sure to subtract: a fork counts as a
 * session without a figure and is priced from its own requests (`readForks`). Netting lives only here, so allocation and
 * calibration both see net figures.
 */
export function readSessionsForCost(reader: Reader): StoredSession[] {
  const raw = new Map<string, StoredSession>();
  for (const r of reader.db
    .prepare(
      "SELECT host_id, session_id, project_root, last_ts, cc_cost_usd, cc_model_usage FROM sessions ORDER BY session_id, host_id",
    )
    .all()) {
    const remote = remoteLabelOf(String(r.host_id));
    raw.set(String(r.session_id), {
      sessionId: String(r.session_id),
      ...(remote === null ? {} : { remote }),
      projectRoot: r.project_root === null ? null : String(r.project_root),
      lastTs: r.last_ts === null ? null : String(r.last_ts),
      ccCostUsd: r.cc_cost_usd === null ? null : Number(r.cc_cost_usd),
      ccModelUsage: parseModelUsage(r.cc_model_usage),
    });
  }
  const predecessorOf = readPredecessors(reader);
  const { copies } = readForks(reader);
  const sessions: StoredSession[] = [];
  for (const own of raw.values()) {
    if (copies.has(own.sessionId)) {
      sessions.push({ ...own, ccCostUsd: null, ccModelUsage: {} });
      continue;
    }
    const predecessor = raw.get(predecessorOf.get(own.sessionId) ?? "");
    let net = own;
    if (predecessor !== undefined && predecessor.ccCostUsd !== null && own.ccCostUsd !== null) {
      const usage = Object.fromEntries(
        Object.entries(own.ccModelUsage).map(([model, u]) => [
          model,
          { costUSD: Math.max(0, u.costUSD - cost(predecessor.ccModelUsage, model)) },
        ]),
      );
      net = { ...own, ccCostUsd: Math.max(0, own.ccCostUsd - predecessor.ccCostUsd), ccModelUsage: usage };
    }
    sessions.push(net);
  }
  return sessions;
}

function compare(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a < b ? -1 : 1;
}

/**
 * Request aggregates of sessions (all sessions when `sessionIds` is omitted) folded to (session, local day, project,
 * model), sorted by that key. They are read by the quarter hour and `dayOf` folds those to days, so any time zone is exact
 * (offsets are whole quarter hours). `cut` names the instants that `dayOf` divides at beside midnight: a quarter hour that one
 * lies inside of is read by the minute. Cost is linear per model, so aggregates price exactly.
 */
export function readSessionRows(
  reader: Reader,
  dayOf: (tsUtc: string) => string,
  sessionIds?: readonly string[],
  cut?: readonly string[],
): SessionRow[] {
  const folded = new Map<string, SessionRow>();
  const keys = ["host", "session", "project", "model", "at"] as const;
  for (const r of readUse(reader, {
    keys,
    changes: priceChanges(),
    ...(sessionIds === undefined ? {} : { sessionIds }),
    ...(cut === undefined ? {} : { cut }),
  })) {
    const sessionId = String(r.session_id);
    const remote = remoteLabelOf(String(r.host_id));
    const projectRoot = r.project_root ?? null;
    const model = String(r.model);
    const day = dayOf(`${String(r.at)}:00.000Z`);
    const key = JSON.stringify([sessionId, remote, day, projectRoot, model]);
    const at = r.since ?? "";
    const row: SessionRow = folded.get(key) ?? {
      sessionId,
      ...(remote === null ? {} : { remote }),
      day,
      projectRoot,
      model,
      at,
      requests: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheW5m: 0,
      cacheW1h: 0,
    };
    row.requests += r.requests;
    addUse(row, r, at);
    folded.set(key, row);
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

/** The sessions with a request at or after `from` and before `to` (ISO), sorted; every host. */
export function readSessionIdsBetween(reader: Reader, from: string, to: string): string[] {
  const ids = readUse(reader, { keys: ["session"], from, to }).map((r) => String(r.session_id));
  return [...new Set(ids)].sort();
}

/** The time of the store's first request on any host; null when it has none. */
export function readFirstRequestAt(reader: Reader): string | null {
  const row = reader.db.prepare("SELECT min(ts_utc) AS at FROM requests").get();
  return row === undefined || row.at === null ? null : String(row.at);
}

/** The models of the requests since `from` (ISO UTC), sorted; it begins at the quarter hour of `from`. */
export function readModelsSince(reader: Reader, from: string): string[] {
  return readModelsFrom(reader.db, from);
}

/** Token sums per (session, model), for the calibration. */
export function readSessionModelTokens(reader: Reader): SessionModelTokens[] {
  const folded = new Map<string, SessionModelTokens>();
  for (const r of readUse(reader, { keys: ["session", "model"], changes: priceChanges() })) {
    const key = JSON.stringify([r.session_id, r.model]);
    const at = r.since ?? "";
    const row = folded.get(key);
    if (row === undefined) {
      folded.set(key, { sessionId: String(r.session_id), model: String(r.model), at, ...tokensOf(r) });
    } else addUse(row, r, at);
  }
  return [...folded.values()];
}

/** meta.pricing_version; null while the store has never been stamped (the migration seeds an empty string). */
export function readStoredPricingVersion(reader: Reader): string | null {
  const row = reader.db.prepare("SELECT value FROM meta WHERE key = 'pricing_version'").get();
  return row === undefined || String(row.value) === "" ? null : String(row.value);
}

/** The prices of a table by model, each with the time it holds from ("" from the beginning), as `pricing` keeps them. */
export interface PriceRows {
  version: string;
  models: Record<string, readonly DatedPrice[]>;
}

/** The `pricing` rows: the prices the store was last stamped with, per model oldest first. */
export function readStoredPrices(reader: Reader): PriceRows["models"] {
  const models = new Map<string, DatedPrice[]>();
  // a store of an older format has no `valid_from`: each of its prices holds from the beginning
  for (const r of reader.db.prepare("SELECT * FROM pricing").all()) {
    const prices = models.get(String(r.model)) ?? [];
    prices.push({
      from: String(r.valid_from ?? ""),
      input: Number(r.input),
      output: Number(r.output),
      cacheRead: Number(r.cache_read),
      cacheW5m: Number(r.cache_w5m),
      cacheW1h: Number(r.cache_w1h),
    });
    models.set(String(r.model), prices);
  }
  for (const prices of models.values()) prices.sort((a, b) => compare(a.from, b.from));
  return Object.fromEntries(models);
}

/** Replaces the `pricing` rows and `meta.pricing_version`; `republish` also sets `meta.republish_pending`. */
export function writePricing(store: Store, table: PriceRows, options: { republish: boolean }): void {
  const insert = store.db.prepare(
    `INSERT INTO pricing (model, valid_from, input, output, cache_read, cache_w5m, cache_w1h, version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  store.db.exec("BEGIN IMMEDIATE");
  try {
    store.db.exec("DELETE FROM pricing");
    for (const [model, prices] of Object.entries(table.models)) {
      for (const p of prices) {
        insert.run(model, p.from, p.input, p.output, p.cacheRead, p.cacheW5m, p.cacheW1h, table.version);
      }
    }
    setMeta(store, "pricing_version", table.version);
    if (options.republish) setMeta(store, "republish_pending", table.version);
    store.db.exec("COMMIT");
  } catch (error) {
    store.db.exec("ROLLBACK");
    throw error;
  }
}
