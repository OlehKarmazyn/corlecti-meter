import { type PricedTokens, priceChanges } from "../pricing/cost.js";
import { BLOCKED_FILES_META, blockedFilesOf } from "./index.js";
import { addUse, type TokenSums } from "./pricing.js";
import { remoteLabelOf } from "./remotes.js";
import type { Reader } from "./sources.js";
import { readUse } from "./summary.js";

// The read queries of the rollup and the status file. SQL stays in src/store/. Timestamps are folded to UTC quarter hours or
// minutes here and to local days and hours in src/rollup/ (a UTC hour can straddle local midnight, a quarter hour cannot).

/**
 * Requests per start of a quarter hour of UTC (`YYYY-MM-DDTHH:mm`), oldest first; every zone's offset is a whole number of
 * quarter hours, so a quarter lies in one local hour and day. With a `range` (`ts_utc` in [from, to)) a quarter that an end of
 * it lies inside of is told by the minute.
 */
export function readRequestQuarters(
  reader: Reader,
  range?: { from: string; to: string },
): { minute: string; requests: number }[] {
  return readUse(reader, { keys: ["at"], ...range })
    .map((r) => ({ minute: String(r.at), requests: r.requests }))
    .sort((a, b) => compare(a.minute, b.minute));
}

/** Prompts per UTC minute, slash commands left out. */
export function readPromptMinutes(reader: Reader): { minute: string; prompts: number }[] {
  return reader.db
    .prepare(
      `SELECT substr(ts_utc, 1, 16) AS minute, count(*) AS prompts FROM prompts
       WHERE is_slash_command = 0 GROUP BY minute ORDER BY minute`,
    )
    .all()
    .map((r) => ({ minute: String(r.minute), prompts: Number(r.prompts) }));
}

/** Prompts per UTC minute and project root, slash commands left out. */
export function readPromptRootMinutes(
  reader: Reader,
): { minute: string; root: string | null; prompts: number }[] {
  return reader.db
    .prepare(
      `SELECT substr(ts_utc, 1, 16) AS minute, project_root, count(*) AS prompts FROM prompts
       WHERE is_slash_command = 0 GROUP BY minute, project_root ORDER BY minute, project_root`,
    )
    .all()
    .map((r) => ({
      minute: String(r.minute),
      root: r.project_root === null ? null : String(r.project_root),
      prompts: Number(r.prompts),
    }));
}

/**
 * Prompts per UTC minute and the model that answered them: the first main-thread request (no agent id) of the same
 * session at or after the prompt. Null when no request followed (an interrupted or the last prompt). Slash commands left out.
 */
export function readPromptModelMinutes(
  reader: Reader,
): { minute: string; model: string | null; prompts: number }[] {
  return reader.db
    .prepare(
      `SELECT minute, model, count(*) AS prompts FROM (
         SELECT substr(p.ts_utc, 1, 16) AS minute,
           (SELECT r.model FROM requests r
             WHERE r.host_id = p.host_id AND r.session_id = p.session_id AND r.ts_utc >= p.ts_utc AND r.agent_id IS NULL
             ORDER BY r.ts_utc, r.id LIMIT 1) AS model
         FROM prompts p WHERE p.is_slash_command = 0)
       GROUP BY minute, model ORDER BY minute, model`,
    )
    .all()
    .map((r) => ({
      minute: String(r.minute),
      model: r.model === null ? null : String(r.model),
      prompts: Number(r.prompts),
    }));
}

/** The 429 events, oldest first; `resetsAt` is epoch seconds as the log gave it, or null. */
export function readRateLimitHits(reader: Reader): { tsUtc: string; resetsAt: number | null }[] {
  return reader.db
    .prepare(
      `SELECT ts_utc, json_extract(payload, '$.resetsAt') AS resets_at FROM events
       WHERE type = 'rate_limit_429' ORDER BY ts_utc, id`,
    )
    .all()
    .map((r) => ({
      tsUtc: String(r.ts_utc),
      resetsAt: typeof r.resets_at === "number" && Number.isFinite(r.resets_at) ? r.resets_at : null,
    }));
}

/**
 * The cwds of requests whose project root is a transcript slug (not an absolute path), counted per root and cwd:
 * the only way to give such a project a readable name.
 */
export function readProjectCwds(reader: Reader): { root: string; cwd: string; count: number }[] {
  return readUse(reader, { keys: ["project", "cwd"] })
    .flatMap((r) => {
      const { project_root: root, cwd } = r;
      return typeof root === "string" && typeof cwd === "string" && !root.startsWith("/")
        ? [{ root, cwd, count: r.requests }]
        : [];
    })
    .sort((a, b) => compare(a.root, b.root) || compare(a.cwd, b.cwd));
}

/** Requests of one session folded to (local day, project, model, cwd): `readSessionRows` keyed one step finer. */
export interface CwdRow extends TokenSums {
  sessionId: string;
  /** the remote label of a pulled host's rows (`host_id` `remote:<label>`); absent for this computer's rows */
  remote?: string;
  day: string;
  projectRoot: string | null;
  model: string;
  cwd: string | null;
  requests: number;
  /** as on a `SessionRow`: what a price asks of the time of its tokens */
  at: string;
  byPrice?: PricedTokens[];
}

/**
 * Token sums per (session, local day, project, model, cwd), the folder split's only read, folded from quarter hours by
 * `dayOf` exactly as `readSessionRows` folds, so each row of that read finds its own cwd rows. `range` keeps requests with
 * `ts_utc` in [from, to). Sorted by session, day, project, model, remote, cwd (null first).
 */
export function readCwdRows(
  reader: Reader,
  dayOf: (tsUtc: string) => string,
  range?: { from: string; to: string },
): CwdRow[] {
  const folded = new Map<string, CwdRow>();
  const keys = ["host", "session", "project", "model", "cwd", "at"] as const;
  for (const r of readUse(reader, { keys, changes: priceChanges(), ...range })) {
    const sessionId = String(r.session_id);
    const remote = remoteLabelOf(String(r.host_id));
    const projectRoot = r.project_root ?? null;
    const model = String(r.model);
    const cwd = r.cwd ?? null;
    const day = dayOf(`${String(r.at)}:00.000Z`);
    const key = JSON.stringify([sessionId, remote, day, projectRoot, model, cwd]);
    const at = r.since ?? "";
    const row: CwdRow = folded.get(key) ?? {
      sessionId,
      ...(remote === null ? {} : { remote }),
      day,
      projectRoot,
      model,
      cwd,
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
      compare(a.remote ?? null, b.remote ?? null) ||
      compare(a.cwd, b.cwd),
  );
}

function compare(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a < b ? -1 : 1;
}

/** `meta.last_ingest_at`: the last real ingest run, quiet or not. */
export function readLastIngestAt(reader: Reader): string | null {
  const row = reader.db.prepare("SELECT value FROM meta WHERE key = 'last_ingest_at'").get();
  return row === undefined ? null : String(row.value);
}

/** The time of the newest request of any computer; null without one. */
export function readNewestRequestAt(reader: Reader): string | null {
  const row = reader.db.prepare("SELECT max(ts_utc) AS at FROM requests").get();
  return row?.at == null ? null : String(row.at);
}

/** Whether any computer made a request of this model at this time or after it. */
export function hasRequestSince(reader: Reader, model: string, from: string): boolean {
  const row = reader.db
    .prepare("SELECT EXISTS (SELECT 1 FROM requests WHERE model = ? AND ts_utc >= ?) AS found")
    .get(model, from);
  return Number(row?.found) === 1;
}

/** The meta key of the start of the newest full sync (ingest, publish): the scheduled job's clock. */
export const LAST_SYNC_KEY = "last_sync_at";

/** The start of the newest full `meter sync`; null before the first. */
export function readLastSyncAt(reader: Reader): string | null {
  const row = reader.db.prepare("SELECT value FROM meta WHERE key = ?").get(LAST_SYNC_KEY);
  return row === undefined ? null : String(row.value);
}

/** The meta key of the start of the newest sync that published: the clock of the scheduled publish. */
export const LAST_PUBLISH_ROUND_KEY = "last_publish_round_at";

/** The start of the newest sync that ran the publish stage, whatever came of it; null before the first. */
export function readLastPublishRoundAt(reader: Reader): string | null {
  const row = reader.db.prepare("SELECT value FROM meta WHERE key = ?").get(LAST_PUBLISH_ROUND_KEY);
  return row === undefined ? null : String(row.value);
}

/** The number of source files the last ingest run left unread because a folder they name may not be read; 0 when none. */
export function readBlockedFiles(reader: Reader): number {
  const row = reader.db.prepare("SELECT value FROM meta WHERE key = ?").get(BLOCKED_FILES_META);
  return row === undefined ? 0 : blockedFilesOf(String(row.value));
}

/** The newest `sync_state.synced_at` of one sink (`corlecti-map:<boardId>`); null until that sink has published. */
export function readLastPublishAt(reader: Reader, sink: string): string | null {
  const row = reader.db.prepare("SELECT max(synced_at) AS at FROM sync_state WHERE sink = ?").get(sink);
  return row === undefined || row.at === null ? null : String(row.at);
}

/** `meta.timezone`: the zone pinned at the first ingest; null for a store that never was pinned. */
export function readPinnedTimezone(reader: Reader): string | null {
  const row = reader.db.prepare("SELECT value FROM meta WHERE key = 'timezone'").get();
  return row === undefined ? null : String(row.value);
}
