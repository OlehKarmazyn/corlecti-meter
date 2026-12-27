import { insertSharedRequests, type SharedRequests } from "../store/forks.js";
import {
  type EventInput,
  InvalidRecordError,
  insertEvents,
  insertPrompts,
  type PromptInput,
  type RequestInput,
  type Store,
  upsertRequests,
  upsertSession,
} from "../store/index.js";
import {
  forgetNotUnderstood,
  keepParser,
  REQUEST_NUMBER_FIELDS,
  type Reader,
  type RequestNumbers,
  readFileStates,
  readResolvedFolders,
  reconcileCopies,
  recordFile,
  requestId,
  storedRequests,
  takeParser,
  writeBlockedFiles,
  writeNotUnderstood,
  writeResolvedFolders,
} from "../store/sources.js";
import { BlockedPathError, type NotUnderstood, type Source } from "./types.js";

export interface IngestSummary {
  files: number;
  inserted: number;
  updated: number;
  skippedLines: number;
  durationMs: number;
}

export interface IngestResult extends IngestSummary {
  /** files, and folders of the logs, that exist but could not be read; they are not recorded, so the next run tries them again */
  unreadable: string[];
  /**
   * files left for a later run because a folder they name exists but may not be read: not recorded, and nothing stored but
   * the readable projects' prompts of a history file
   */
  blocked: number;
  /** the records whose format the source does not know; absent when the run met none */
  notUnderstood?: NotUnderstood;
}

/** How many files and folders a run left unread, for whatever reason: what they hold is in no total. */
export function leftUnread(result: Pick<IngestResult, "unreadable" | "blocked">): number {
  return result.unreadable.length + result.blocked;
}

/** Two counts as one, with the higher of the two versions. */
export function addNotUnderstood(
  a: NotUnderstood | undefined,
  b: NotUnderstood | undefined,
): NotUnderstood | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  const higher = (a.version ?? "").localeCompare(b.version ?? "", "en", { numeric: true }) >= 0 ? a : b;
  return { records: a.records + b.records, version: higher.version };
}

/**
 * The last word of a run over every host (`result`: their sum) on records it did not understand: a note for `meter doctor` and
 * `meter status`, or the end of the note of an older parser. `at`: the start of the run.
 */
export function settleNotUnderstood(
  store: Store,
  source: Pick<Source, "name" | "parserVersion">,
  result: Pick<IngestResult, "notUnderstood" | "unreadable" | "blocked">,
  at: string,
): void {
  const parser = { source: source.name, version: source.parserVersion };
  if (result.notUnderstood !== undefined) {
    writeNotUnderstood(store, { ...result.notUnderstood, at, parser: parser.version });
  } else if (leftUnread(result) === 0) forgetNotUnderstood(store, parser);
}

/** `reader` supplies the skip-list and the stored rows (null: an empty store); `writer` null is a dry run. */
export interface IngestTarget {
  reader: Reader | null;
  writer: Store | null;
  /** the host the written rows belong to; absent: the store's own (this computer) */
  hostId?: string;
}

// The store refuses a bad row before it writes anything, so dropping that row and trying again is safe.
function writeSkipping<T>(rows: T[], write: (rows: T[]) => unknown): { accepted: T[]; skipped: number } {
  let pending = rows;
  let skipped = 0;
  for (;;) {
    try {
      write(pending);
      return { accepted: pending, skipped };
    } catch (error) {
      if (!(error instanceof InvalidRecordError)) throw error;
      pending = pending.filter((_, index) => index !== error.index);
      skipped++;
    }
  }
}

function numbersOf(request: RequestInput): RequestNumbers {
  return {
    input: request.input ?? 0,
    output: request.output ?? 0,
    cacheRead: request.cacheRead ?? 0,
    cacheW5m: request.cacheW5m ?? 0,
    cacheW1h: request.cacheW1h ?? 0,
    thinking: request.thinking ?? 0,
  };
}

/** The session a request belongs to and its earliest time, as the store has them after the files read so far. */
interface Holder {
  sessionId: string;
  tsUtc: string;
}

/**
 * The sessions other than its own that hold requests of this file already, each with the time of the last request they
 * share: the mark of a fork that needs no field of the log. Adds the file's new requests to `holders`.
 */
function sharedWith(requests: readonly RequestInput[], holders: Map<string, Holder>): SharedRequests[] {
  const met = new Map<string, { sessions: [string, string]; holders: Set<Holder> }>();
  for (const { messageId, requestKey, sessionId, tsUtc } of requests) {
    const key = requestId(messageId, requestKey);
    const holder = holders.get(key);
    if (holder === undefined) {
      holders.set(key, { sessionId, tsUtc });
      continue;
    }
    if (tsUtc < holder.tsUtc) holder.tsUtc = tsUtc;
    if (holder.sessionId === sessionId) continue;
    const pair = JSON.stringify([holder.sessionId, sessionId]);
    const found = met.get(pair) ?? { sessions: [holder.sessionId, sessionId], holders: new Set() };
    found.holders.add(holder);
    met.set(pair, found);
  }
  return [...met.values()].map((found) => ({
    sessions: found.sessions,
    until: [...found.holders].reduce((last, { tsUtc }) => (tsUtc > last ? tsUtc : last), ""),
  }));
}

/** How long a remembered folder answer is trusted before the folder is asked again. */
const RESOLVED_FOLDER_TTL_MS = 7 * 24 * 3600 * 1000;

function isNotFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/**
 * Read every source file the skip-list does not already cover and write its rows; the file is recorded only after
 * its rows are committed. `inserted` / `updated` count requests rows: a key not stored yet / a stored key whose
 * numeric field grew. Both are computed against what the run itself has already seen, so a dry run (no writer)
 * reports the same numbers a real run would.
 */
export function runIngest(source: Source, root: string, target: IngestTarget): IngestResult {
  const started = Date.now();
  // files that an older version of the program read count as changed: it may have left out what this one reads
  const parser = { source: source.name, version: source.parserVersion };
  const states = target.reader === null ? new Map() : readFileStates(target.reader, parser);
  const taken = target.writer !== null && takeParser(target.writer, parser);
  if (target.reader !== null && source.resolvedFolders !== undefined) {
    source.resolvedFolders.seed(
      readResolvedFolders(target.reader, new Date(started - RESOLVED_FOLDER_TTL_MS).toISOString()),
    );
  }
  const known = new Map<string, RequestNumbers | null>();
  const holders = new Map<string, Holder>();
  const result: IngestResult = {
    files: 0,
    inserted: 0,
    updated: 0,
    skippedLines: 0,
    durationMs: 0,
    unreadable: [],
    blocked: 0,
  };

  for (const file of source.discover(root, (path) => result.unreadable.push(path))) {
    const before = states.get(file.path);
    if (before !== undefined && before.size === file.size && before.mtime === file.mtime) continue;
    let parsed: ReturnType<Source["parse"]>;
    try {
      parsed = source.parse(file);
    } catch (error) {
      if (error instanceof BlockedPathError) result.blocked++;
      else if (!isNotFound(error)) result.unreadable.push(file.path);
      continue;
    }
    if (parsed.heldBack === true) result.blocked++;
    else result.files++;
    result.skippedLines += parsed.skippedLines;
    result.notUnderstood = addNotUnderstood(result.notUnderstood, parsed.notUnderstood);

    if (target.reader !== null) {
      const missing = new Map<string, { messageId: string; requestKey: string }>();
      for (const { messageId, requestKey } of parsed.requests) {
        const key = requestId(messageId, requestKey);
        if (!known.has(key)) missing.set(key, { messageId, requestKey });
      }
      const stored = storedRequests(target.reader, [...missing.values()]);
      for (const key of missing.keys()) {
        const found = stored.get(key);
        known.set(key, found?.numbers ?? null);
        if (found !== undefined) holders.set(key, { sessionId: found.sessionId, tsUtc: found.tsUtc });
      }
    }

    let requests: RequestInput[] = parsed.requests;
    const writer = target.writer;
    if (writer !== null) {
      const hostId = target.hostId ?? writer.hostId;
      const written = writeSkipping(parsed.requests, (rows) => upsertRequests(writer, rows, hostId));
      requests = written.accepted;
      result.skippedLines += written.skipped;
      insertSharedRequests(writer, sharedWith(requests, holders), hostId);
      result.skippedLines += writeSkipping<EventInput>(parsed.events, (rows) =>
        insertEvents(writer, rows, hostId),
      ).skipped;
      result.skippedLines += writeSkipping<PromptInput>(parsed.prompts, (rows) =>
        insertPrompts(writer, rows, hostId),
      ).skipped;
      for (const session of parsed.sessions) upsertSession(writer, session, hostId);
      // before the file is recorded: the next run does not read it again, and would not know
      if (parsed.notUnderstood !== undefined) {
        const at = new Date(started).toISOString();
        writeNotUnderstood(writer, { ...parsed.notUnderstood, at, parser: parser.version });
      }
      if (parsed.heldBack !== true) recordFile(writer, file, taken ? parser : null);
    }

    const merged = new Map<string, RequestNumbers>();
    for (const request of requests) {
      const key = requestId(request.messageId, request.requestKey);
      const numbers = numbersOf(request);
      const current = merged.get(key);
      merged.set(key, current === undefined ? numbers : maxOf(current, numbers));
    }
    for (const [key, numbers] of merged) {
      const stored = known.get(key) ?? null;
      if (stored === null) result.inserted++;
      else if (REQUEST_NUMBER_FIELDS.some((field) => numbers[field] > stored[field])) result.updated++;
      known.set(key, stored === null ? numbers : maxOf(stored, numbers));
    }
  }
  if (target.writer !== null) {
    reconcileCopies(target.writer);
    keepParser(target.writer, parser);
    writeBlockedFiles(target.writer, leftUnread(result));
    if (source.resolvedFolders !== undefined) {
      writeResolvedFolders(target.writer, source.resolvedFolders.learned(), new Date().toISOString());
    }
  }
  result.durationMs = Date.now() - started;
  return result;
}

function maxOf(a: RequestNumbers, b: RequestNumbers): RequestNumbers {
  return {
    input: Math.max(a.input, b.input),
    output: Math.max(a.output, b.output),
    cacheRead: Math.max(a.cacheRead, b.cacheRead),
    cacheW5m: Math.max(a.cacheW5m, b.cacheW5m),
    cacheW1h: Math.max(a.cacheW1h, b.cacheW1h),
    thinking: Math.max(a.thinking, b.thinking),
  };
}
