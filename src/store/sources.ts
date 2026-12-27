import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { assertNotGone } from "./backup.js";
import { readForks } from "./forks.js";
import { BLOCKED_FILES_META, look, type Store, setMeta } from "./index.js";
import { assertStoreOrEmpty, SchemaTooNewError } from "./migrate.js";
import { SCHEMA_VERSION } from "./schema.js";
import { refreshSessions } from "./summary.js";
import { cleanRemote, forgetTexts, textId } from "./texts.js";

// The ingest-side queries: the skip-list of source files and the look at request rows a run needs to count what
// it inserts and updates. SQL stays here.

/** Anything with a `db` can be read: a writable Store or the read-only opener below. */
export interface Reader {
  db: DatabaseSync;
}

export interface FileState {
  size: number;
  mtime: number;
}

export interface RequestNumbers {
  input: number;
  output: number;
  cacheRead: number;
  cacheW5m: number;
  cacheW1h: number;
  thinking: number;
}

export const REQUEST_NUMBER_FIELDS = [
  "input",
  "output",
  "cacheRead",
  "cacheW5m",
  "cacheW1h",
  "thinking",
] as const;

/** The store in an open database: null when it holds none yet; a foreign SQLite file throws NotAStoreError. */
function storeIn(db: DatabaseSync, path: string): Reader | null {
  assertStoreOrEmpty(db, path);
  const meta = db
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'meta'")
    .get();
  return meta === undefined ? null : { db };
}

/**
 * Read-only look at an existing store for a dry run: no creation, no migration. Null when the file does not exist
 * or holds no store yet; a foreign SQLite file throws NotAStoreError, a store of a newer schema SchemaTooNewError, as a
 * writer does: the background job of an old copy must not write a fresh `status.json` from a store it can no longer fill.
 * The same for a store that is gone while copies of it are there (`StoreGoneError`): null would be read as "no history yet".
 */
export function openReader(path: string): (Reader & { close(): void }) | null {
  assertNotGone(path);
  if (!existsSync(path)) return null;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA temp_store = MEMORY"); // as openStore: no sort of the rollup goes to a temp file
    if (storeIn(db, path) === null) {
      db.close();
      return null;
    }
    const found = readSchemaVersion({ db });
    if (found !== null && found > SCHEMA_VERSION) throw new SchemaTooNewError(found, SCHEMA_VERSION);
    return { db, close: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}

/** What `read` finds in a store by a short look that leaves no file beside it (`look`): `read` may be called twice. A newer store is not refused: `meter doctor` explains it. */
export function lookAt<T>(path: string, read: (reader: Reader | null) => T): T {
  return existsSync(path) ? look(path, (db) => read(storeIn(db, path))) : read(null);
}

/** The schema the store was last brought to; null when it does not say. */
export function readSchemaVersion(reader: Reader): number | null {
  const row = reader.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
  const version = Number(row?.value);
  return row !== undefined && Number.isInteger(version) ? version : null;
}

/** Which parser reads now: the source, and `Source.parserVersion`. */
export interface Parser {
  source: string;
  version: number;
}

const versionKey = (parser: Parser): string => `parser_version:${parser.source}`;
const readAtKey = (parser: Parser): string => `parser_read_at:${parser.source}`;
const doneKey = (parser: Parser): string => `parser_done:${parser.source}`;

/**
 * The files another program read and this one has to read again, as a condition on `files.last_ingested`: all of them when the
 * newest parser that took this store is an older one, else those recorded after its own last run (a copy of the program that is
 * older, such as a background job not updated yet, may have left something out). Null: this program is the older one, and
 * leaves the store to the newer.
 */
function readByOthers(reader: Reader, parser: Parser): string | null {
  const value = (key: string): unknown =>
    reader.db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value;
  const taken = Number(value(versionKey(parser)) ?? 0);
  if (taken > parser.version) return null;
  return taken < parser.version ? "" : String(value(readAtKey(parser)) ?? "");
}

/** The skip-list: path -> size and mtime as of the last complete ingest of that file by this parser. */
export function readFileStates(reader: Reader, parser: Parser): Map<string, FileState> {
  const after = readByOthers(reader, parser);
  const states = new Map<string, FileState>();
  for (const row of reader.db.prepare("SELECT path, size, mtime, last_ingested FROM files").all()) {
    if (after !== null && String(row.last_ingested) > after) continue;
    states.set(String(row.path), { size: Number(row.size), mtime: Number(row.mtime) });
  }
  return states;
}

/**
 * Before a run: the files another program read, of every host, are marked as changed until a run has read them again, so a run
 * that is cut off goes on where it stopped. Their rows stay, as they also say that this store was read (`hasIngestedFiles`).
 * False: a newer parser has the store, and this run leaves it so.
 */
export function takeParser(store: Store, parser: Parser): boolean {
  const after = readByOthers(store, parser);
  if (after === null) return false;
  store.db.exec("BEGIN");
  try {
    store.db.prepare("UPDATE files SET mtime = -1 WHERE last_ingested > ?").run(after);
    setMeta(store, versionKey(parser), String(parser.version));
    setMeta(store, readAtKey(parser), new Date().toISOString());
    store.db.exec("COMMIT");
    return true;
  } catch (error) {
    store.db.exec("ROLLBACK");
    throw error;
  }
}

/** After a run: what is recorded up to now was read by this parser, unless a newer one has the store. */
export function keepParser(store: Store, parser: Parser): void {
  if (readByOthers(store, parser) === null) return;
  setMeta(store, readAtKey(parser), new Date().toISOString());
  setMeta(store, doneKey(parser), String(parser.version));
}

/** Whether files were read into this store, and no run of this parser or a newer one has come to its end since. */
export function isParserBehind(reader: Reader, parser: Parser): boolean {
  if (!hasIngestedFiles(reader)) return false;
  const row = reader.db.prepare("SELECT value FROM meta WHERE key = ?").get(doneKey(parser));
  return Number(row?.value ?? 0) < parser.version;
}

/** True once any ingest has recorded a source file: the store holds data an ingest wrote, whatever the last run's outcome. */
export function hasIngestedFiles(reader: Reader): boolean {
  return reader.db.prepare("SELECT 1 AS found FROM files LIMIT 1").get() !== undefined;
}

/** How many files and folders the ingest run just finished left unread (see `BLOCKED_FILES_META`): overwritten by every real run, the row is removed at 0. */
export function writeBlockedFiles(store: Store, count: number): void {
  if (count > 0) setMeta(store, BLOCKED_FILES_META, String(count));
  else store.db.prepare("DELETE FROM meta WHERE key = ?").run(BLOCKED_FILES_META);
}

/** `meta` key of the newest read that met records of a format it does not know. */
const NOT_UNDERSTOOD_META = "not_understood";

/** What that read left out: the start of the read, how many records, the version of the tool that wrote them (null: not said). */
export interface UnknownRecords {
  at: string;
  records: number;
  version: string | null;
  /** `Parser.version` of the read; null in the row of a program that did not say it yet */
  parser: number | null;
}

/** Kept by a run that met such records: when it meets them, so that a run that is cut off has said it, and once more at its end. */
export function writeNotUnderstood(store: Store, found: UnknownRecords & { parser: number }): void {
  const { at, records, version } = found;
  // an older copy of the program beside this one must not make the note its own: the newer one would then take it away unread
  const parser = Math.max(found.parser, readNotUnderstood(store)?.parser ?? 0);
  setMeta(store, NOT_UNDERSTOOD_META, JSON.stringify({ at, records, version, parser }));
}

/**
 * At the end of a run that met none and left nothing unread. The row goes only when an older parser wrote it: a newer one has
 * read every file again by now (`takeParser`). The same parser does not read an unchanged file twice, so its clean run proves
 * nothing, and the row ages instead (`meter doctor` and `meter status` stop showing it).
 */
export function forgetNotUnderstood(store: Store, parser: Parser): void {
  const by = readNotUnderstood(store)?.parser ?? null;
  if (by === null || by >= parser.version) return;
  store.db.prepare("DELETE FROM meta WHERE key = ?").run(NOT_UNDERSTOOD_META);
}

/** Null: no run met one, or the row is not one this program wrote. */
export function readNotUnderstood(reader: Reader): UnknownRecords | null {
  const row = reader.db.prepare("SELECT value FROM meta WHERE key = ?").get(NOT_UNDERSTOOD_META);
  try {
    const { at, records, version, parser } = JSON.parse(String(row?.value)) as Record<string, unknown>;
    if (typeof at !== "string" || Number.isNaN(Date.parse(at)) || !Number.isSafeInteger(records)) return null;
    return {
      at,
      records: Number(records),
      version: typeof version === "string" ? version : null,
      parser: Number.isSafeInteger(parser) ? Number(parser) : null,
    };
  } catch {
    return null;
  }
}

/**
 * Call after the file's rows are committed: a crash before it re-reads the file. `parser`: the one that has the store
 * (`takeParser`); its last read moves with every file, so what a cut-off run recorded does not pass for another program's.
 */
export function recordFile(
  store: Store,
  file: { path: string; size: number; mtime: number },
  parser: Parser | null = null,
): void {
  const at = new Date().toISOString();
  store.db.exec("BEGIN");
  try {
    store.db
      .prepare(
        `INSERT INTO files (path, size, mtime, last_ingested) VALUES (?, ?, ?, ?)
         ON CONFLICT (path) DO UPDATE SET size = excluded.size, mtime = excluded.mtime,
           last_ingested = excluded.last_ingested`,
      )
      .run(file.path, file.size, file.mtime, at);
    if (parser !== null) setMeta(store, readAtKey(parser), at);
    store.db.exec("COMMIT");
  } catch (error) {
    store.db.exec("ROLLBACK");
    throw error;
  }
}

export function requestId(messageId: string, requestKey: string): string {
  return `${messageId}\u0000${requestKey}`;
}

const PAIRS_PER_QUERY = 300;

/** A stored request: its numeric fields, the session it belongs to and its time. */
export interface StoredRequest {
  numbers: RequestNumbers;
  sessionId: string;
  tsUtc: string;
}

/** The stored requests with these (message_id, request_key) pairs; absent pairs are omitted. */
export function storedRequests(
  reader: Reader,
  pairs: { messageId: string; requestKey: string }[],
): Map<string, StoredRequest> {
  const found = new Map<string, StoredRequest>();
  for (let start = 0; start < pairs.length; start += PAIRS_PER_QUERY) {
    const slice = pairs.slice(start, start + PAIRS_PER_QUERY);
    const rows = reader.db
      .prepare(
        `SELECT message_id, request_key, session_id, ts_utc, input, output, cache_read, cache_w5m, cache_w1h, thinking
         FROM requests
         WHERE (message_id, request_key) IN (VALUES ${slice.map(() => "(?, ?)").join(", ")})`,
      )
      .all(...slice.flatMap((pair) => [pair.messageId, pair.requestKey]));
    for (const row of rows) {
      found.set(requestId(String(row.message_id), String(row.request_key)), {
        numbers: {
          input: Number(row.input),
          output: Number(row.output),
          cacheRead: Number(row.cache_read),
          cacheW5m: Number(row.cache_w5m),
          cacheW1h: Number(row.cache_w1h),
          thinking: Number(row.thinking),
        },
        sessionId: String(row.session_id),
        tsUtc: String(row.ts_utc),
      });
    }
  }
  return found;
}

/**
 * The transcript of a continued session, and of a fork, repeats earlier requests under its own session id. This gives each
 * request to the session that ran it. Re-run after each ingest, over everything known, so the result does not depend on
 * which file was read first. Costs are not netted here.
 *
 * Forks first (`readForks`): the shared requests go to the source. Then the `continued_in` events (predecessor ->
 * successor, stamped when the predecessor ended): every request of the successor at or before that stamp ran in the
 * predecessor. Those links are applied latest first, so in a chain A -> B -> C the copies in C move to B and then B's own
 * copies of A's requests move on to A. The range of a session that gave requests away then starts at its own first one.
 */
export function reconcileCopies(store: Store): void {
  const forks = readForks(store);
  const links = store.db
    .prepare(
      `SELECT session_id AS predecessor, json_extract(payload, '$.successorSessionId') AS successor, ts_utc
       FROM events WHERE type = 'continued_in' ORDER BY ts_utc DESC, session_id`,
    )
    .all();
  if (links.length === 0 && forks.moves.length === 0) return;
  const idOf = store.db.prepare("SELECT id FROM texts WHERE text = ?");
  const some = store.db.prepare(
    "SELECT 1 AS found FROM request_rows WHERE session_text = ? AND ts_utc <= ? LIMIT 1",
  );
  const move = store.db.prepare(
    "UPDATE request_rows SET session_text = ? WHERE session_text = ? AND ts_utc <= ?",
  );
  const first = `SELECT min(ts_utc) FROM request_rows WHERE session_text = (SELECT id FROM texts WHERE text = ?)`;
  const start = store.db.prepare(
    `UPDATE sessions SET first_ts = (${first}) WHERE session_id = ? AND (${first}) IS NOT NULL`,
  );
  store.db.exec("BEGIN");
  try {
    // the sessions, by the id of their text, whose rows moved: their summary is built again
    const changed = new Set<number>();
    const hand = (from: string, to: string, until: string): void => {
      const giver = idOf.get(from)?.id;
      if (from === to || giver === undefined || some.get(Number(giver), until) === undefined) return;
      const taker = textId(store.db, to);
      move.run(taker, Number(giver), until);
      changed.add(Number(giver)).add(taker);
    };
    const givers = new Set<string>();
    for (const { from, to, until } of forks.moves) {
      hand(from, to, until);
      givers.add(from);
    }
    for (const link of links) {
      if (typeof link.successor !== "string") continue;
      hand(link.successor, String(link.predecessor), String(link.ts_utc));
      givers.add(link.successor);
    }
    refreshSessions(store.db, changed);
    for (const session of givers) start.run(session, session, session);
    store.db.exec("COMMIT");
  } catch (error) {
    forgetTexts(store.db);
    store.db.exec("ROLLBACK");
    throw error;
  }
}

/** What a folder resolved to (see `resolved_folders` in schema.ts); `projectRoot` null: no repo, or gone. */
export interface ResolvedFolder {
  path: string;
  projectRoot: string | null;
  gitRemote: string | null;
}

/** The entries resolved at or after `since` (an ISO time); empty for a store older than schema 2 (a dry run does not migrate). */
export function readResolvedFolders(reader: Reader, since: string): ResolvedFolder[] {
  const table = reader.db
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'resolved_folders'")
    .get();
  if (table === undefined) return [];
  return reader.db
    .prepare("SELECT path, project_root, git_remote FROM resolved_folders WHERE resolved_at >= ?")
    .all(since)
    .map((row) => ({
      path: String(row.path),
      projectRoot: row.project_root === null ? null : String(row.project_root),
      gitRemote: row.git_remote === null ? null : String(row.git_remote),
    }));
}

/** Remember what the run resolved, stamped `at`; an entry for the same folder is replaced. */
export function writeResolvedFolders(store: Store, entries: ResolvedFolder[], at: string): void {
  const upsert = store.db.prepare(
    `INSERT INTO resolved_folders (path, project_root, git_remote, resolved_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (path) DO UPDATE SET project_root = excluded.project_root, git_remote = excluded.git_remote,
     resolved_at = excluded.resolved_at`,
  );
  for (const entry of entries) upsert.run(entry.path, entry.projectRoot, cleanRemote(entry.gitRemote), at);
}
