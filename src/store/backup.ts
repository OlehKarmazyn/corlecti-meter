import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { look, sqliteCode } from "./index.js";
import { migrate, SchemaTooNewError } from "./migrate.js";
import { SCHEMA_VERSION } from "./schema.js";

// The second copy of the history: whole copies of the store in `backups/` beside it, one a week and one before the format of the
// store changes. A copy counts only once it was opened and compared with its source, an older one goes only for a newer one that
// holds no less, and nothing is ever put back by the program itself (`meter restore`, `restore.ts`): a store that is gone is said aloud.

export type CopyKind = "weekly" | "schema";

/** What a run asks the machine, injectable for tests. */
export interface CopySeams {
  /** the time, ISO; the clock by default */
  now?: () => string;
  /** the free bytes of the disk a folder is on */
  freeBytes?: (folder: string) => number;
  /** writes the whole database into the empty file `target` */
  write?: (db: DatabaseSync, target: string) => void;
  /** told of the copy made before the format changed */
  onCopy?: (made: MadeCopy) => void;
}

export interface MadeCopy {
  path: string;
  bytes: number;
  ms: number;
  /** another copy holds more than this one, or is of another history: `meter doctor` explains it */
  odd: boolean;
}

/** What a database of the meter holds, as far as two of them are compared. */
export interface Contents {
  version: number;
  /** names one history for life: a new store gets a new one, a copy keeps it */
  hostId: string;
  requests: number;
  snapshots: number;
}

/** A file in `backups/` with the name of a copy; whether it opens is not known yet. */
interface CopyFile {
  path: string;
  kind: CopyKind;
  /** ISO, from the name */
  at: string;
  bytes: number;
}

/** A copy that opens. */
export type Copy = CopyFile & Contents;

/** The last copy that failed; the next one that succeeds removes it. */
export interface CopyFailure {
  at: string;
  /** `damage`: no copy failed, a run met damaged pages (`noteDamage`) */
  kind: CopyKind | "damage";
  reason: string;
  /** SQLite found the pages of the history damaged: another copy cannot be made of it, an older one can be put back */
  damaged: boolean;
}

/** SQLite's codes for damaged pages, and for a file that is no database. */
const CORRUPT = 11;
const NOT_A_DATABASE = 26;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const WEEKLY_EVERY_MS = 7 * DAY_MS;
/** How many copies of a kind stay. */
const KEPT: Record<CopyKind, number> = { weekly: 2, schema: 1 };

const STAMP = "\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}Z";
const COPY_NAME = new RegExp(`^(weekly|schema-\\d+)-(${STAMP})$`);
const TEMP_NAME = new RegExp(`^(?:weekly|schema-\\d+)-${STAMP}\\.\\d+\\.tmp(?:-journal)?$`);

const message = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ");

const clock = (seams: CopySeams): string => (seams.now ?? (() => new Date().toISOString()))();

/** `2026-12-24T20:50:12.345Z` as it stands in a file name: `2026-12-24T20-50-12Z`. */
export function stampOf(at: string): string {
  return new Date(at)
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replaceAll(":", "-");
}

/** `817 MB`, `1.6 GB`: as Finder counts. */
export function sizeText(bytes: number): string {
  if (bytes >= 999_500_000) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 999_500) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.ceil(bytes / 1e3)} KB`;
}

export function copyFolder(dbPath: string): string {
  return join(dirname(dbPath), "backups");
}

/** The folder is a symbolic link: no copy is made through it and nothing in it is removed. */
export function copyFolderIsLink(dbPath: string): boolean {
  return lstatSync(copyFolder(dbPath), { throwIfNoEntry: false })?.isSymbolicLink() === true;
}

/** The files of the folder that carry the name of this store: what follows `<name>.`. */
function ownFiles(dbPath: string): { path: string; rest: string; bytes: number }[] {
  const folder = copyFolder(dbPath);
  const prefix = `${basename(dbPath)}.`;
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
  return names.flatMap((name) => {
    if (!name.startsWith(prefix)) return [];
    const path = join(folder, name);
    const found = lstatSync(path, { throwIfNoEntry: false });
    return found?.isFile() ? [{ path, rest: name.slice(prefix.length), bytes: found.size }] : [];
  });
}

/** The copies by name, not opened. A folder that may not be read throws: it is not the same as no copy. */
function listCopies(dbPath: string): CopyFile[] {
  return ownFiles(dbPath).flatMap(({ path, rest, bytes }) => {
    const [, kind, stamp] = COPY_NAME.exec(rest) ?? [];
    if (kind === undefined || stamp === undefined) return [];
    const at = stamp.replace(/T(\d\d)-(\d\d)-/, "T$1:$2:");
    if (Number.isNaN(Date.parse(at))) return [];
    return [{ path, kind: kind === "weekly" ? "weekly" : "schema", at, bytes }];
  });
}

/** Every file Meter made in the folder: the copies, what a run that was cut off left, and the note of a failure. */
export function copyFiles(dbPath: string): string[] {
  return ownFiles(dbPath)
    .filter(({ rest }) => COPY_NAME.test(rest) || TEMP_NAME.test(rest) || rest === "failed")
    .map(({ path }) => path)
    .sort();
}

/** Newest first; a time later than now counts as older than all others (a clock that was wrong once must not rule for ever). */
function newestFirst<T extends { at: string }>(copies: T[], now: string): T[] {
  const time = (copy: T): number => {
    const at = Date.parse(copy.at);
    return at > Date.parse(now) ? at - Number.MAX_SAFE_INTEGER : at;
  };
  return [...copies].sort((a, b) => time(b) - time(a));
}

/** Whether `at` lies less than `ms` back; a time later than now is an old one. */
function within(at: string, now: string, ms: number): boolean {
  const age = Date.parse(now) - Date.parse(at);
  return age >= 0 && age < ms;
}

const hasTable = (db: DatabaseSync, table: string): boolean =>
  db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !==
  undefined;

const metaOf = (db: DatabaseSync, key: string): string =>
  String(db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value ?? "");

/** The format of the store in `db`; null: there is none. */
function formatOf(db: DatabaseSync): number | null {
  if (!hasTable(db, "meta")) return null;
  const version = Number(metaOf(db, "schema_version"));
  return Number.isInteger(version) && version >= 1 ? version : null;
}

/** Null: no store in it (no table, no format, no name of a history). */
function contentsOf(db: DatabaseSync): Contents | null {
  const version = formatOf(db);
  if (version === null) return null;
  const hostId = metaOf(db, "host_id");
  if (hostId === "") return null;
  // a table that an older format lacks holds nothing
  const rows = (table: string): number =>
    hasTable(db, table) ? Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n) : 0;
  // from format 11 on `requests` is a view over `request_rows`
  const requests = hasTable(db, "request_rows") ? rows("request_rows") : rows("requests");
  return { version, hostId, requests, snapshots: rows("limit_snapshots") };
}

/**
 * What the store at `path` holds; null when it is not there or holds none. Leaves no file; throws for a damaged one. A file of 0
 * bytes is not opened: SQLite would delete the `-wal` that lies beside it.
 */
export function storeContents(path: string): Contents | null {
  const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
  return size === 0 ? null : look(path, contentsOf);
}

/** The copy with what it holds; null when it does not open. */
function opened(copy: CopyFile): Copy | null {
  try {
    const contents = look(copy.path, contentsOf);
    return contents === null ? null : { ...copy, ...contents };
  } catch {
    return null;
  }
}

/** The copies that open, of any history, newest first; `unopened` counts the rest. */
export function readCopies(dbPath: string, now: string): { copies: Copy[]; unopened: number } {
  const listed = newestFirst(listCopies(dbPath), now);
  const copies = listed.map(opened).filter((copy) => copy !== null);
  return { copies, unopened: listed.length - copies.length };
}

/** The copy a person named by its path; null: no file of that path has the name of a copy of this store. */
export function copyAt(dbPath: string, path: string): Copy | "does not open" | null {
  const real = (name: string): string | null => {
    try {
      return realpathSync(name);
    } catch {
      return null;
    }
  };
  const wanted = real(path);
  const file = wanted === null ? undefined : listCopies(dbPath).find((copy) => real(copy.path) === wanted);
  return file === undefined ? null : (opened(file) ?? "does not open");
}

/** The first copy, newest first, that opens and is of this history; the ones behind it are not opened. */
function newestOwn(dbPath: string, now: string, hostId: string, wanted: (copy: CopyFile) => boolean) {
  for (const file of newestFirst(listCopies(dbPath).filter(wanted), now)) {
    const copy = opened(file);
    if (copy?.hostId === hostId) return copy;
  }
  return null;
}

const notePath = (dbPath: string): string => join(copyFolder(dbPath), `${basename(dbPath)}.failed`);

/** Makes the folder; one that is there keeps its mode, a link is refused. */
function ensureFolder(dbPath: string): string {
  const folder = copyFolder(dbPath);
  if (copyFolderIsLink(dbPath)) throw new Error(`${folder} is a symbolic link`);
  try {
    mkdirSync(folder, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  return folder;
}

/** A file and not a row of `meta`: a store of an older format, or a damaged one, cannot be written. */
function writeFailure(dbPath: string, failure: CopyFailure): void {
  try {
    ensureFolder(dbPath);
    rmSync(notePath(dbPath), { force: true });
    writeFileSync(notePath(dbPath), `${JSON.stringify(failure)}\n`, { flag: "wx", mode: 0o600 });
  } catch {
    // without the note the next run tries again
  }
}

export function readFailure(dbPath: string): CopyFailure | null {
  try {
    const note = JSON.parse(readFileSync(notePath(dbPath), "utf8")) as Record<string, unknown>;
    const { at, kind, reason } = note;
    if (typeof at !== "string" || Number.isNaN(Date.parse(at)) || typeof reason !== "string") return null;
    if (kind !== "weekly" && kind !== "schema" && kind !== "damage") return null;
    return { at, kind, reason, damaged: note.damaged === true };
  } catch {
    return null;
  }
}

/** The failure is over: a copy was made or put back, or an earlier one serves. */
export function endFailure(dbPath: string): void {
  rmSync(notePath(dbPath), { force: true });
}

/** Whether SQLite says with this error that the pages of a database are damaged. */
export const saysDamaged = (error: unknown): boolean => sqliteCode(error) === CORRUPT;

/** A run met damaged pages: the note makes `meter doctor` check the whole history, also while no copy is due. */
export function noteDamage(dbPath: string, now: string): void {
  // the note of a copy that failed for it says the same, and holds the scheduled job back for a day
  if (readFailure(dbPath)?.damaged === true) return;
  writeFailure(dbPath, { at: now, kind: "damage", reason: "the history is damaged", damaged: true });
}

const integrityOf = (db: DatabaseSync): string =>
  String(db.prepare("PRAGMA integrity_check").get()?.integrity_check);

/** Reads every page of the file (seconds for a large one): false also when it cannot be told, a busy database for one. */
export function isDamaged(path: string): boolean {
  try {
    return look(path, integrityOf) !== "ok";
  } catch (error) {
    return saysDamaged(error) || sqliteCode(error) === NOT_A_DATABASE;
  }
}

function freeBytesOf(folder: string): number {
  const { bavail, bsize } = statfsSync(folder);
  return bavail * bsize;
}

function vacuumInto(db: DatabaseSync, target: string): void {
  db.prepare("VACUUM INTO ?").run(target);
}

function sync(path: string): void {
  const file = openSync(path, "r");
  try {
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}

/** Throws unless the finished file is whole and holds what the source held before the copy began. */
export function prove(path: string, source: Contents): void {
  look(path, (db) => {
    const said = integrityOf(db);
    if (said !== "ok") throw new Error(`the copy is damaged (${said})`);
    const found = contentsOf(db);
    if (
      found === null ||
      found.version !== source.version ||
      found.hostId !== source.hostId ||
      found.requests < source.requests ||
      found.snapshots < source.snapshots
    )
      throw new Error("the copy does not hold what the history holds");
  });
}

/** Whether to offer `copy` in the place of `store`: it brings requests back, or limit readings at no cost of requests. */
export const isBetter = (
  copy: Pick<Contents, "requests" | "snapshots">,
  store: Pick<Contents, "requests" | "snapshots">,
): boolean =>
  copy.requests > store.requests || (copy.requests === store.requests && copy.snapshots > store.snapshots);

/** Requests and limit readings are never deleted, so what holds fewer of either has lost some. */
export const holdsMore = (
  a: Pick<Contents, "requests" | "snapshots">,
  b: Pick<Contents, "requests" | "snapshots">,
): boolean => a.requests > b.requests || a.snapshots > b.snapshots;

const pathOf = (dbPath: string, kind: CopyKind, version: number, now: string): string =>
  join(
    copyFolder(dbPath),
    `${basename(dbPath)}.${kind === "weekly" ? kind : `${kind}-${version}`}-${stampOf(now)}`,
  );

const sizeOf = (path: string): number => statSync(path, { throwIfNoEntry: false })?.size ?? 0;

/** The bytes of the store and of what is written beside it and not yet in it. */
const storeBytes = (dbPath: string): number => sizeOf(dbPath) + sizeOf(`${dbPath}-wal`);

/** `needs X free, Y is` when the disk of `folder` holds less than `needed`; null: there is room. */
function shortage(folder: string, needed: number, seams: CopySeams): string | null {
  const free = (seams.freeBytes ?? freeBytesOf)(folder);
  return free < needed ? `needs ${sizeText(needed)} free, ${sizeText(free)} is` : null;
}

/** Why no copy can be begun; null: nothing is in the way. */
function hindrance(dbPath: string, seams: CopySeams): string | null {
  const folder = copyFolder(dbPath);
  if (copyFolderIsLink(dbPath)) return `${folder} is a symbolic link`;
  const there = statSync(folder, { throwIfNoEntry: false }) === undefined ? dirname(dbPath) : folder;
  return shortage(there, 2 * storeBytes(dbPath), seams);
}

/**
 * One whole copy: written under a temp name, proven, forced to the disk and only then given its name; after that the older
 * ones it makes needless go. A failure throws its reason and leaves the other copies as they were.
 */
function makeCopy(db: DatabaseSync, dbPath: string, kind: CopyKind, seams: CopySeams): MadeCopy {
  const began = performance.now();
  const now = clock(seams);
  const source = contentsOf(db);
  if (source === null) throw new Error("there is no history in the file");
  const hindered = hindrance(dbPath, seams);
  if (hindered !== null) throw new Error(hindered);
  const folder = ensureFolder(dbPath);
  const path = pathOf(dbPath, kind, source.version, now);
  const temp = `${path}.${process.pid}.tmp`;
  try {
    closeSync(openSync(temp, "wx", 0o600));
    (seams.write ?? vacuumInto)(db, temp);
    prove(temp, source);
    sync(temp);
    if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) throw new Error(`${path} is there already`);
    renameSync(temp, path);
    sync(folder);
  } catch (error) {
    for (const left of [temp, `${temp}-journal`]) rmSync(left, { force: true });
    throw error;
  }
  endFailure(dbPath);
  const others = readCopies(dbPath, now).copies.filter((copy) => copy.path !== path);
  const made = { path, bytes: statSync(path).size, ms: performance.now() - began };
  prune(others, kind, source);
  return { ...made, odd: others.some((copy) => copy.hostId !== source.hostId || holdsMore(copy, source)) };
}

/**
 * Of the copies of this kind and this history, each one too many goes, unless it holds more than the one just made. A copy made
 * before the format changed goes only for a newer one of the same format: it holds what the new format no longer keeps.
 */
function prune(others: Copy[], kind: CopyKind, made: Contents): void {
  const same = others.filter(
    (copy) =>
      copy.kind === kind &&
      copy.hostId === made.hostId &&
      (kind !== "schema" || copy.version === made.version),
  );
  for (const copy of same.slice(KEPT[kind] - 1)) {
    if (holdsMore(copy, made)) continue;
    try {
      rmSync(copy.path);
    } catch {
      // it stays, and the next copy tries again
    }
  }
}

/**
 * What a run that was cut off left. Call under the instance lock: every run that made one is dead then. Never throws: a folder
 * that cannot be listed is told by the copy that comes next.
 */
export function removeLeftovers(dbPath: string): void {
  if (copyFolderIsLink(dbPath)) return;
  try {
    for (const { path, rest } of ownFiles(dbPath)) if (TEMP_NAME.test(rest)) rmSync(path, { force: true });
  } catch {
    // it stays, and the next run tries again
  }
}

export type WeeklyOutcome =
  | { state: "nothing due" }
  | { state: "made"; copy: MadeCopy }
  | { state: "would copy"; path: string }
  /** `copyStays`: a good copy is there; null: the folder cannot be listed, so nobody knows */
  | { state: "failed"; reason: string; copyStays: boolean | null };

/**
 * The weekly copy, when one is due: none yet, or the newest is a week old. `patient` (the scheduled job) leaves a copy that
 * failed alone for a day. A dry run only tells. Never throws.
 */
export function weeklyCopy(
  dbPath: string,
  run: { dryRun: boolean; patient: boolean },
  seams: CopySeams = {},
): WeeklyOutcome {
  const now = clock(seams);
  let hostId: string | null = null;
  try {
    if (!run.dryRun) removeLeftovers(dbPath);
    const store = storeContents(dbPath);
    // a store of a newer format is the newer program's to copy; one of an older format is only met by a dry run
    if (store === null || store.version > SCHEMA_VERSION) return { state: "nothing due" };
    if (store.requests === 0 && store.snapshots === 0) return { state: "nothing due" };
    hostId = store.hostId;
    const newest = newestOwn(dbPath, now, hostId, (copy) => copy.kind === "weekly");
    if (newest !== null && within(newest.at, now, WEEKLY_EVERY_MS)) return { state: "nothing due" };
    const failure = readFailure(dbPath);
    if (run.patient && failure?.kind === "weekly" && within(failure.at, now, DAY_MS))
      return { state: "nothing due" };
    if (run.dryRun) {
      const hindered = hindrance(dbPath, seams);
      if (hindered !== null) throw new Error(hindered);
      return { state: "would copy", path: pathOf(dbPath, "weekly", store.version, now) };
    }
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 5000");
      return { state: "made", copy: makeCopy(db, dbPath, "weekly", seams) };
    } finally {
      db.close();
    }
  } catch (error) {
    // not a database at all: somebody else's file, and nothing is made beside it
    if (sqliteCode(error) === NOT_A_DATABASE) return { state: "nothing due" };
    const reason = message(error);
    if (!run.dryRun) writeFailure(dbPath, { at: now, kind: "weekly", reason, damaged: saysDamaged(error) });
    return { state: "failed", reason, copyStays: hasOwnCopy(dbPath, now, hostId) };
  }
}

function hasOwnCopy(dbPath: string, now: string, hostId: string | null): boolean | null {
  try {
    return hostId === null
      ? readCopies(dbPath, now).copies.length > 0
      : newestOwn(dbPath, now, hostId, () => true) !== null;
  } catch {
    return null;
  }
}

/** The format of the store is about to change and no copy could be made: nothing was changed. */
export class MigrationCopyError extends Error {
  constructor(reason: string) {
    // the menu bar plugin looks for the first words in the job log
    super(
      `no copy of the history could be made before its format changes: ${reason}. Nothing is changed. Put that right, then run \`meter sync\``,
    );
    this.name = "MigrationCopyError";
  }
}

const isOld = (db: DatabaseSync): boolean => {
  const format = formatOf(db);
  return format !== null && format < SCHEMA_VERSION;
};

/**
 * The copy of an older format that is under a day old and holds what the store holds now, so that a migration that fails does not
 * copy at every attempt.
 */
const reusable = (dbPath: string, now: string, store: Contents): boolean => {
  const { hostId, version } = store;
  const copy = newestOwn(dbPath, now, hostId, ({ kind, path }) => {
    return kind === "schema" && basename(path).startsWith(`${basename(dbPath)}.schema-${version}-`);
  });
  if (copy === null || copy.version !== version || holdsMore(store, copy)) return false;
  return within(copy.at, now, DAY_MS);
};

/** Before `migrate`: a store of an older format is copied first. Throws `MigrationCopyError` when that cannot be done. */
export function copyBeforeMigration(db: DatabaseSync, dbPath: string, seams: CopySeams = {}): void {
  if (!isOld(db)) return;
  const now = clock(seams);
  let made: MadeCopy;
  try {
    const store = contentsOf(db);
    if (copyFolderIsLink(dbPath)) throw new Error(`${copyFolder(dbPath)} is a symbolic link`);
    if (store !== null && reusable(dbPath, now, store)) {
      endFailure(dbPath);
      return;
    }
    made = makeCopy(db, dbPath, "schema", seams);
  } catch (error) {
    const reason = message(error);
    writeFailure(dbPath, { at: now, kind: "schema", reason, damaged: saysDamaged(error) });
    throw new MigrationCopyError(reason);
  }
  seams.onCopy?.(made);
}

/** The change of the format failed and was taken back. */
export class NewFormatError extends Error {
  constructor(reason: string) {
    // the menu bar plugin looks for the first words in the job log
    super(
      `the history could not be brought to the new format: ${reason}. Nothing is changed. Put that right, then run \`meter sync\``,
    );
    this.name = "NewFormatError";
  }
}

/**
 * `migrate`, after `copyBeforeMigration`. True when a store of an older format was brought up to date. It needs as much room
 * again as the store takes; a step that is refused or fails changes nothing, leaves the note of a failure (which holds the
 * scheduled job back for an hour) and throws `NewFormatError`. A busy store, and a new one, are not told that way.
 */
export function changeFormat(db: DatabaseSync, dbPath: string, seams: CopySeams = {}): boolean {
  if (!isOld(db)) {
    migrate(db);
    return false;
  }
  const needed = storeBytes(dbPath);
  const short = (): string | null => shortage(dirname(dbPath), needed, seams);
  try {
    const hindered = short();
    if (hindered !== null) throw new Error(hindered);
    migrate(db);
  } catch (error) {
    if (error instanceof SchemaTooNewError || /database is locked|SQLITE_BUSY/i.test(message(error)))
      throw error;
    // on a full disk SQLite says other things than that it is full
    const reason = short() ?? message(error);
    writeFailure(dbPath, { at: clock(seams), kind: "schema", reason, damaged: saysDamaged(error) });
    throw new NewFormatError(reason);
  }
  endFailure(dbPath);
  return true;
}

/** Whether the store has a format older than this program's; false for one that cannot be looked into. */
export function isOldStore(dbPath: string): boolean {
  try {
    return (statSync(dbPath, { throwIfNoEntry: false })?.size ?? 0) > 0 && look(dbPath, isOld);
  } catch {
    return false;
  }
}

/** The path of the copy a real run would make before the format changes; null: the store is not old, or was copied just now. */
export function wouldCopyFirst(dbPath: string, seams: CopySeams = {}): string | null {
  const now = clock(seams);
  const store = isOldStore(dbPath) ? storeContents(dbPath) : null;
  return store === null || reusable(dbPath, now, store) ? null : pathOf(dbPath, "schema", store.version, now);
}

/** The change of format was refused less than an hour ago and still waits: the scheduled job has nothing new to say. */
export function refusedLately(dbPath: string, now: string): boolean {
  const failure = readFailure(dbPath);
  return failure?.kind === "schema" && within(failure.at, now, HOUR_MS) && isOldStore(dbPath);
}

export interface GoneStore {
  state: "missing" | "empty";
  /** how many files have the name of a copy, opened or not; null: the folder is there and cannot be listed */
  count: number | null;
}

/** The store is not there, or holds nothing, and there are copies of it. */
export class StoreGoneError extends Error {
  constructor(dbPath: string, { state, count }: GoneStore) {
    const folder = copyFolder(dbPath);
    const copies =
      count === null
        ? `its copies in ${folder} cannot be listed`
        : `${count} ${count === 1 ? "copy" : "copies"} of it ${count === 1 ? "is" : "are"} in ${folder}`;
    // the menu bar plugin looks for the first words in the job log
    super(
      `the history is gone: ${dbPath} is ${state}, and ${copies}. Nothing is written. Run \`meter restore\`: it puts one back`,
    );
    this.name = "StoreGoneError";
  }
}

/** Whether the file is missing or holds no table; null: there is something in it, or it cannot be looked into. */
function absence(dbPath: string): "missing" | "empty" | null {
  const found = statSync(dbPath, { throwIfNoEntry: false });
  if (found === undefined) return "missing";
  if (!found.isFile()) return null;
  if (found.size === 0) return "empty";
  try {
    const tables = look(dbPath, (db) =>
      db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").get(),
    );
    return Number(tables?.n) === 0 ? "empty" : null;
  } catch {
    return null;
  }
}

/**
 * How the history went; null: it is there, or never was. The store is looked at first: the folder of the copies never stops a
 * store that is there. Copies behind a link are not Meter's (it makes none through one).
 */
export function goneStore(dbPath: string): GoneStore | null {
  const state = absence(dbPath);
  if (state === null) return null;
  // but for a `meter restore` that was cut off after it had moved the store aside
  if (copyFolderIsLink(dbPath) && lstatSync(`${dbPath}.new`, { throwIfNoEntry: false }) === undefined)
    return null;
  let count: number;
  try {
    count = listCopies(dbPath).length;
  } catch {
    return { state, count: null };
  }
  return count === 0 ? null : { state, count };
}

/** The store is a link whose target is missing, as on a disk that is not connected; null: it is not. */
function linkToNowhere(dbPath: string): string | null {
  if (lstatSync(dbPath, { throwIfNoEntry: false })?.isSymbolicLink() !== true) return null;
  if (statSync(dbPath, { throwIfNoEntry: false }) !== undefined) return null;
  return `${dbPath} is a link to ${readlinkSync(dbPath)}, which is not there. Connect that disk, or remove the link`;
}

/** Whose the file is, and what gives this user the right to read it. */
function howToOpen(path: string): string {
  let found: ReturnType<typeof statSync>;
  try {
    found = statSync(path);
  } catch {
    return `Look at the rights of ${dirname(path)}`;
  }
  const quoted = `'${path.replaceAll("'", "'\\''")}'`;
  if (found.uid !== userInfo().uid) {
    const owner = found.uid === 0 ? "root" : `the user with the number ${found.uid}`;
    return `It belongs to ${owner}. This makes it yours: sudo chown "$(id -un)" ${quoted}`;
  }
  return (found.mode & 0o400) === 0
    ? `It belongs to you. This gives you the right to read it: chmod 600 ${quoted}`
    : "It belongs to you, so macOS keeps this program out of its folder: System Settings, Privacy & Security, Files and Folders";
}

/**
 * Why nothing can be said about the history, which may be whole: this user may not open one of its files, or it is a link to
 * nowhere. Null: neither.
 */
export function outOfReach(dbPath: string): string | null {
  const nowhere = linkToNowhere(dbPath);
  if (nowhere !== null) return nowhere;
  for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      closeSync(openSync(path, "r"));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EACCES" || code === "EPERM")
        return `this user may not open ${path}, which may be whole. ${howToOpen(path)}`;
    }
  }
  return null;
}

/** Throws `StoreGoneError` instead of letting a new, empty history take the place of one that vanished. */
export function assertNotGone(dbPath: string): void {
  const nowhere = linkToNowhere(dbPath);
  if (nowhere !== null) throw new Error(`${nowhere}. Nothing is written`);
  const gone = goneStore(dbPath);
  if (gone !== null) throw new StoreGoneError(dbPath, gone);
}
