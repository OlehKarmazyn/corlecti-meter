import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import {
  assertNotGone,
  type CopySeams,
  changeFormat,
  copyBeforeMigration,
  MigrationCopyError,
  NewFormatError,
} from "./backup.js";
import { compact, isCompactDue } from "./compact.js";
import { assertStoreOrEmpty, rollback } from "./migrate.js";
import { REQUEST_SUMS, REQUEST_TEXTS, textColumn } from "./schema.js";
import { readHosts, refreshSessions } from "./summary.js";
import { cleanRemote, forgetTexts, limited, TEXT_LIMITS, textId } from "./texts.js";

export interface Store {
  db: DatabaseSync;
  hostId: string;
  path: string;
  close(): void;
}

export interface StoreReport {
  schemaVersion: number | null;
  hostId: string | null;
  journalMode: string | null;
  tables: Record<string, number>;
  /** old rows are still in the file, or more than half of its pages hold nothing: a full sync gives the space back when it can */
  halfFree: boolean;
  /** source files the last ingest run left unread because a folder they name may not be read; 0 when none */
  blockedFiles: number;
}

/** `meta` key of that count: written by a real ingest run (absent when it is 0), read by `meter status` and `meter doctor`. */
export const BLOCKED_FILES_META = "blocked_files";

/** The count of a `blocked_files` row: anything that is not a positive whole number is 0 (no row, a 0, a damaged value). */
export function blockedFilesOf(value: string | null): number {
  const count = Number(value);
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

export interface RequestInput {
  tsUtc: string;
  tool: string;
  sessionId: string;
  model: string;
  messageId: string;
  requestKey: string;
  agentId?: string | null;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheW5m?: number;
  cacheW1h?: number;
  thinking?: number;
  serviceTier?: string | null;
  speed?: string | null;
  ccVersion?: string | null;
  srcFile?: string | null;
  cwd?: string | null;
  projectRoot?: string | null;
  gitRemote?: string | null;
  gitBranch?: string | null;
  attributionAgent?: string | null;
  attributionSkill?: string | null;
  attributionMcp?: string | null;
  effort?: string | null;
  entrypoint?: string | null;
  usageRest?: string | null;
}

export interface EventInput {
  type: string;
  tsUtc: string;
  sessionId?: string;
  payload: unknown;
}

export interface PromptInput {
  tsUtc: string;
  tool: string;
  sessionId?: string;
  projectRoot?: string | null;
  chars: number;
  isSlashCommand: boolean;
}

export interface SessionInput {
  sessionId: string;
  tool: string;
  projectRoot?: string | null;
  firstTs?: string | null;
  lastTs?: string | null;
  ccCostUsd?: number | null;
  ccModelUsage?: string | null;
  linesAdded?: number | null;
  linesRemoved?: number | null;
  apiMs?: number | null;
  toolMs?: number | null;
}

function inTransaction<T>(store: Store, fn: () => T): T {
  store.db.exec("BEGIN");
  try {
    const result = fn();
    store.db.exec("COMMIT");
    return result;
  } catch (error) {
    forgetTexts(store.db);
    rollback(store.db);
    throw error;
  }
}

export function getMeta(store: Pick<Store, "db">, key: string): string | null {
  const row = store.db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
  return row ? String(row.value) : null;
}

export function setMeta(store: Store, key: string, value: string): void {
  store.db
    .prepare(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    )
    .run(key, value);
}

/** Write `meta.timezone` when the store has none; a pinned zone is never overwritten here. */
export function pinTimezone(store: Store, zone: string): void {
  store.db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('timezone', ?)").run(zone);
}

function isBusy(error: unknown): boolean {
  // a copy that was refused is not tried again at once, whatever the reason
  if (error instanceof MigrationCopyError || error instanceof NewFormatError) return false;
  return error instanceof Error && /database is locked|SQLITE_BUSY/i.test(error.message);
}

/**
 * The history is for the owner of the account alone (0600), also one that an older version left readable by others. SQLite gives
 * the files it makes beside a database the mode of the database. A file whose mode may not be changed is used as it is.
 */
function closeToOthers(path: string): void {
  for (const file of [path, `${path}-wal`, `${path}-shm`]) {
    try {
      if ((statSync(file).mode & 0o077) !== 0) chmodSync(file, 0o600);
    } catch {
      // not there, or not ours to change
    }
  }
}

function openOnce(path: string, seams: CopySeams | undefined): Store {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    assertStoreOrEmpty(db, path); // before any pragma that writes: a foreign file is never touched
    closeToOthers(path);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA foreign_keys = ON");
    // the change of format and the VACUUM after it sort and copy on disk: in memory they would hold the whole history
    db.exec("PRAGMA temp_store = FILE");
    copyBeforeMigration(db, path, seams);
    if (changeFormat(db, path, seams)) compact(db);
    // The rollup groups every request on file: SQLite would spill each of those sorts to a temp file, gigabytes a day.
    db.exec("PRAGMA temp_store = MEMORY");
    const store: Store = { db, hostId: "", path, close: () => db.close() };
    store.hostId = getMeta(store, "host_id") ?? "";
    if (store.hostId === "") throw new Error("store meta.host_id is missing after migrate");
    return store;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * Open (creating the directory and file if needed), set pragmas, migrate. Refuses a newer schema, a store that is gone while
 * copies of it are there (`StoreGoneError`), and to migrate an older store it cannot copy first (`MigrationCopyError`). Several
 * processes may open a fresh DB at once: switching to WAL can report SQLITE_BUSY despite busy_timeout, so a busy
 * open is retried (twice, 100 ms apart).
 */
export function openStore(path: string, seams?: CopySeams): Store {
  assertNotGone(path);
  mkdirSync(dirname(path), { recursive: true });
  if (!existsSync(path)) closeSync(openSync(path, "a", 0o600));
  for (let attempt = 1; ; attempt++) {
    try {
      return openOnce(path, seams);
    } catch (error) {
      if (attempt >= 3 || !isBusy(error)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

/** SQLite's plain result code of an error (an extended one carries it in its low byte); null when it is no error of SQLite. */
export function sqliteCode(error: unknown): number | null {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return typeof code === "number" ? code & 0xff : null;
}

const SQLITE_CORRUPT = 11;

/**
 * Looks at a database with `read`, without leaving a file behind. The rule is the `-wal` file beside it. None: no process
 * has the store open and every page is in the one file, so it is opened as immutable, which takes no lock and makes no file (a
 * plain read-only open of a WAL database leaves `-wal` and `-shm`). One is there: a run is writing now, or one was cut off, and
 * immutable would miss the pages in it; then the open is a plain read-only one, and SQLite keeps its reader marks in `-shm`
 * (and makes that file when only the `-wal` is there).
 *
 * An immutable look has no lock, so a run may write under it, and the pages it then reads do not fit together: SQLite calls that
 * damaged. So `read` is called once more on a plain read-only open before that is believed; this second look may leave the two
 * files, which the next run takes away.
 */
export function look<T>(path: string, read: (db: DatabaseSync) => T): T {
  const once = (immutable: boolean): T => {
    const url = pathToFileURL(path);
    if (immutable) url.searchParams.set("immutable", "1");
    const db = new DatabaseSync(url, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 500");
      return read(db);
    } finally {
      db.close();
    }
  };
  if (existsSync(`${path}-wal`)) return once(false);
  try {
    return once(true);
  } catch (error) {
    if (sqliteCode(error) !== SQLITE_CORRUPT) throw error;
    return once(false);
  }
}

/**
 * The hosts whose requests a database of the meter holds; null when the file is not one (any other file, a damaged one
 * included).
 */
export function storeHosts(path: string): string[] | null {
  if (!existsSync(path)) return null;
  try {
    return look(path, (db) => {
      const found = report(db);
      if (found.schemaVersion === null || found.hostId === null) return null;
      return readHosts(db);
    });
  } catch {
    return null;
  }
}

function report(db: DatabaseSync): StoreReport {
  const names = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => String(row.name));
  const counted = names.map((name): [string, number] => [
    // the requests of format 11 are counted under the name they have in every format
    name === "request_rows" ? "requests" : name,
    Number(db.prepare(`SELECT count(*) AS n FROM "${name}"`).get()?.n),
  ]);
  const tables = Object.fromEntries(counted.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const meta = (key: string): string | null => {
    if (!names.includes("meta")) return null;
    const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    return row ? String(row.value) : null;
  };
  const version = meta("schema_version");
  return {
    schemaVersion: version === null ? null : Number(version),
    hostId: meta("host_id"),
    journalMode: String(db.prepare("PRAGMA journal_mode").get()?.journal_mode),
    tables,
    halfFree: isCompactDue(db),
    blockedFiles: blockedFilesOf(meta(BLOCKED_FILES_META)),
  };
}

function isWal(path: string): boolean {
  const file = openSync(path, "r");
  try {
    const header = Buffer.alloc(19);
    readSync(file, header, 0, 19, 0);
    return header[18] === 2;
  } finally {
    closeSync(file);
  }
}

export function describeStore(store: Store): StoreReport {
  return report(store.db);
}

/** Read-only look at an existing DB (`look`): no creation, no migration. Null when the file does not exist. */
export function inspectStore(path: string): StoreReport | null {
  if (!existsSync(path)) return null;
  const found = look(path, report);
  // an immutable open says another mode whatever the file is; byte 18 of the header is 2 in a WAL database
  return isWal(path) ? { ...found, journalMode: "wal" } : found;
}

/** A record the store refuses (bad timestamp, empty key). `index` is the row's position in the batch. */
export class InvalidRecordError extends Error {
  constructor(
    message: string,
    readonly index: number,
  ) {
    super(message);
    this.name = "InvalidRecordError";
  }
}

const REQUEST_NUMBERS = ["input", "output", "cacheRead", "cacheW5m", "cacheW1h", "thinking"] as const;
const REQUEST_ATTRIBUTION = ["attribution_agent", "attribution_skill", "attribution_mcp"] as const;
const REQUEST_KEEP_FIRST = [
  "tool",
  "session_id",
  "model",
  "service_tier",
  "speed",
  "cc_version",
  "cwd",
  "project_root",
  "git_remote",
  "git_branch",
  "effort",
  "entrypoint",
] as const;

type TextName = (typeof REQUEST_TEXTS)[number];

// A smaller-than rule compares the texts, never their ids.
const textOf = (id: string): string => `(SELECT text FROM texts WHERE id = ${id})`;
const smaller = (column: string): string =>
  `${textOf(`excluded.${column}`)} < ${textOf(`request_rows.${column}`)}`;

/** An `agent_id` that comes before the one the row has: its copy's attribution counts. */
const AGENT_WINS = `excluded.agent_text IS NOT NULL AND (request_rows.agent_text IS NULL OR ${smaller("agent_text")})`;

/** What a column of a stored row becomes when another copy of its request comes. */
const MERGE: readonly (readonly [string, string])[] = [
  ...REQUEST_SUMS.map((column) => [column, `max(request_rows.${column}, excluded.${column})`] as const),
  ["ts_utc", "min(request_rows.ts_utc, excluded.ts_utc)"],
  ["agent_text", `CASE WHEN ${AGENT_WINS} THEN excluded.agent_text ELSE request_rows.agent_text END`],
  ...REQUEST_ATTRIBUTION.map((name) => {
    const c = textColumn(name);
    return [
      c,
      `CASE WHEN ${AGENT_WINS} THEN COALESCE(excluded.${c}, request_rows.${c}) ELSE COALESCE(request_rows.${c}, excluded.${c}) END`,
    ] as const;
  }),
  // the remainder of the usage follows the copy with the greatest output, one that has none included
  [
    "usage_rest_text",
    `CASE
      WHEN excluded.output > request_rows.output THEN excluded.usage_rest_text
      WHEN excluded.output < request_rows.output THEN request_rows.usage_rest_text
      WHEN request_rows.usage_rest_text IS NULL THEN excluded.usage_rest_text
      WHEN excluded.usage_rest_text IS NULL THEN request_rows.usage_rest_text
      WHEN ${smaller("usage_rest_text")} THEN excluded.usage_rest_text
      ELSE request_rows.usage_rest_text END`,
  ],
  [
    "src_file_text",
    `CASE
      WHEN request_rows.src_file_text IS NULL THEN excluded.src_file_text
      WHEN excluded.src_file_text IS NULL THEN request_rows.src_file_text
      WHEN excluded.output > request_rows.output THEN excluded.src_file_text
      WHEN excluded.output = request_rows.output AND ${smaller("src_file_text")} THEN excluded.src_file_text
      ELSE request_rows.src_file_text END`,
  ],
  ...REQUEST_KEEP_FIRST.map((name) => {
    const c = textColumn(name);
    return [c, `COALESCE(request_rows.${c}, excluded.${c})`] as const;
  }),
];

const REQUEST_COLUMNS = [
  "message_id",
  "request_key",
  "ts_utc",
  ...REQUEST_SUMS,
  ...REQUEST_TEXTS.map(textColumn),
];

// Re-reads and streamed copies of one response, merged the same way in any read order: numbers keep the max
// (transcript output is a placeholder until the last copy); ts_utc is the earliest; the remainder of the usage and src_file
// follow the copy with the greatest output; agent_id is the smallest one seen and attribution follows the copy that carries
// it, a copy without an agent_id only fills NULLs; every other descriptive field keeps the first non-null. A row that would
// not change is not written, and RETURNING gives nothing for it: it names the sessions whose summary is to be built again.
const UPSERT_REQUEST = `INSERT INTO request_rows (${REQUEST_COLUMNS.join(", ")})
VALUES (${REQUEST_COLUMNS.map(() => "?").join(", ")})
ON CONFLICT (message_id, request_key) DO UPDATE SET
  ${MERGE.map(([column, value]) => `${column} = ${value}`).join(",\n  ")}
WHERE (${MERGE.map(([, value]) => value).join(",\n  ")})
  IS NOT (${MERGE.map(([column]) => `request_rows.${column}`).join(", ")})
RETURNING session_text`;

/** A text of a request as it is kept: the remote without its secrets, nothing over its limit. */
function textsOf(row: RequestInput, hostId: string): Record<TextName, string | null> {
  return {
    host_id: hostId,
    tool: row.tool,
    session_id: row.sessionId,
    model: row.model,
    agent_id: row.agentId === "" ? null : (row.agentId ?? null),
    service_tier: limited(row.serviceTier ?? null, TEXT_LIMITS.serviceTier),
    speed: limited(row.speed ?? null, TEXT_LIMITS.speed),
    cc_version: limited(row.ccVersion ?? null, TEXT_LIMITS.ccVersion),
    src_file: limited(row.srcFile ?? null, TEXT_LIMITS.srcFile),
    cwd: limited(row.cwd ?? null, TEXT_LIMITS.cwd),
    project_root: limited(row.projectRoot ?? null, TEXT_LIMITS.projectRoot),
    git_remote: cleanRemote(row.gitRemote ?? null),
    git_branch: limited(row.gitBranch ?? null, TEXT_LIMITS.gitBranch),
    attribution_agent: limited(row.attributionAgent ?? null, TEXT_LIMITS.attributionAgent),
    attribution_skill: limited(row.attributionSkill ?? null, TEXT_LIMITS.attributionSkill),
    attribution_mcp: limited(row.attributionMcp ?? null, TEXT_LIMITS.attributionMcp),
    effort: limited(row.effort ?? null, TEXT_LIMITS.effort),
    entrypoint: limited(row.entrypoint ?? null, TEXT_LIMITS.entrypoint),
    usage_rest: row.usageRest ?? null,
  };
}

const TS_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

// One fixed shape (ISO-8601 UTC, milliseconds, Z) keeps period queries on ts_utc plain lexical ranges.
function checkTs(value: string, field: string, index: number): void {
  if (!TS_PATTERN.test(value) || Number.isNaN(Date.parse(value))) {
    throw new InvalidRecordError(
      `${field} must be ISO-8601 UTC like 2026-10-01T10:00:00.000Z, got "${value}"`,
      index,
    );
  }
}

/** `hostId` (default: the store's own) is the host the rows belong to; a pulled remote writes `remote:<label>`. */
export function upsertRequests(store: Store, rows: RequestInput[], hostId: string = store.hostId): void {
  rows.forEach((row, index) => {
    checkTs(row.tsUtc, "ts_utc", index);
    if (row.messageId === "") throw new InvalidRecordError("message_id must not be empty", index);
    if (row.requestKey === "") throw new InvalidRecordError("request_key must not be empty", index);
  });
  const statement = store.db.prepare(UPSERT_REQUEST);
  inTransaction(store, () => {
    const touched = new Set<number>();
    for (const row of rows) {
      const texts = textsOf(row, hostId);
      const written = statement.get(
        row.messageId,
        row.requestKey,
        row.tsUtc,
        ...REQUEST_NUMBERS.map((field) => row[field] ?? 0),
        ...REQUEST_TEXTS.map((name) => {
          const text = texts[name];
          return text === null ? null : textId(store.db, text);
        }),
      );
      if (written !== undefined) touched.add(Number(written.session_text));
    }
    refreshSessions(store.db, touched);
  });
}

export function insertEvents(store: Store, rows: EventInput[], hostId: string = store.hostId): number {
  rows.forEach((row, index) => {
    checkTs(row.tsUtc, "ts_utc", index);
  });
  const statement = store.db.prepare(
    `INSERT OR IGNORE INTO events (host_id, type, ts_utc, session_id, payload, payload_hash)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  return inTransaction(store, () => {
    let inserted = 0;
    for (const row of rows) {
      const payload = JSON.stringify(row.payload);
      const hash = createHash("sha256").update(payload).digest("hex");
      inserted += Number(
        statement.run(hostId, row.type, row.tsUtc, row.sessionId ?? "", payload, hash).changes,
      );
    }
    return inserted;
  });
}

export function insertPrompts(store: Store, rows: PromptInput[], hostId: string = store.hostId): number {
  rows.forEach((row, index) => {
    checkTs(row.tsUtc, "ts_utc", index);
  });
  const statement = store.db.prepare(
    `INSERT OR IGNORE INTO prompts (host_id, ts_utc, tool, session_id, project_root, chars, is_slash_command)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  return inTransaction(store, () => {
    let inserted = 0;
    for (const row of rows) {
      inserted += Number(
        statement.run(
          hostId,
          row.tsUtc,
          row.tool,
          row.sessionId ?? "",
          row.projectRoot ?? null,
          row.chars,
          row.isSlashCommand ? 1 : 0,
        ).changes,
      );
    }
    return inserted;
  });
}

// cost-state is the complete session figure and is cumulative across `--resume`: the copy with the greatest cost
// provides cost, model usage, lines and durations together, whichever order the files are read in (equal costs:
// the copy with the longer API duration), and a row without a cost never touches them. Never summed. The time range
// only widens. project_root: a null never erases a stored root, a path (a resolved git root) beats a bare transcript
// slug, and two roots of the same kind keep the smaller one, so the result does not depend on read order.
const TAKE_FIGURE = `excluded.cc_cost_usd IS NOT NULL AND (sessions.cc_cost_usd IS NULL
  OR excluded.cc_cost_usd > sessions.cc_cost_usd
  OR (excluded.cc_cost_usd = sessions.cc_cost_usd AND COALESCE(excluded.api_ms, -1) > COALESCE(sessions.api_ms, -1)))`;

function figure(column: string): string {
  return `${column} = CASE WHEN ${TAKE_FIGURE} THEN excluded.${column} ELSE sessions.${column} END`;
}

export function upsertSession(store: Store, row: SessionInput, hostId: string = store.hostId): void {
  store.db
    .prepare(
      `INSERT INTO sessions (host_id, session_id, tool, project_root, first_ts, last_ts, cc_cost_usd, cc_model_usage,
         lines_added, lines_removed, api_ms, tool_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (host_id, session_id) DO UPDATE SET
         project_root = CASE
           WHEN sessions.project_root IS NULL THEN excluded.project_root
           WHEN excluded.project_root IS NULL THEN sessions.project_root
           WHEN substr(excluded.project_root, 1, 1) = '/' AND substr(sessions.project_root, 1, 1) <> '/' THEN excluded.project_root
           WHEN substr(sessions.project_root, 1, 1) = '/' AND substr(excluded.project_root, 1, 1) <> '/' THEN sessions.project_root
           WHEN excluded.project_root < sessions.project_root THEN excluded.project_root
           ELSE sessions.project_root END,
         first_ts = CASE WHEN sessions.first_ts IS NULL OR excluded.first_ts < sessions.first_ts
           THEN COALESCE(excluded.first_ts, sessions.first_ts) ELSE sessions.first_ts END,
         last_ts = CASE WHEN sessions.last_ts IS NULL OR excluded.last_ts > sessions.last_ts
           THEN COALESCE(excluded.last_ts, sessions.last_ts) ELSE sessions.last_ts END,
         ${["cc_cost_usd", "cc_model_usage", "lines_added", "lines_removed", "api_ms", "tool_ms"].map(figure).join(",\n         ")}`,
    )
    .run(
      hostId,
      row.sessionId,
      row.tool,
      row.projectRoot ?? null,
      row.firstTs ?? null,
      row.lastTs ?? null,
      row.ccCostUsd ?? null,
      row.ccModelUsage ?? null,
      row.linesAdded ?? null,
      row.linesRemoved ?? null,
      row.apiMs ?? null,
      row.toolMs ?? null,
    );
}
