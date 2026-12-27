import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config } from "../config/index.js";
import { nowIso } from "../rollup/clock.js";
import { statusLineState } from "../service/statusline.js";
import { buildLocalData, localPage, waitingPage } from "../sinks/dashboard/local.js";
import { markOf, withMark } from "../sinks/dashboard/page-state.js";
import { openReader } from "../store/sources.js";
import type { Io } from "./index.js";
import { figuresOf, neverHadLogs, noLogsLine, notReadLine } from "./logs.js";

// The local page as a file. Every sync that reads the logs writes it, so `Open dashboard` has a page to open at once; a click
// then marks that page as being refreshed, and the sync behind it puts the new one in its place.

/** `dashboard.html` beside `status.json`. */
export const pagePath = (config: Config): string => join(dirname(config.statusPath), "dashboard.html");

/** A refresh marked longer ago than this is not running any more (`web/refresh.ts` stops waiting at the same age). */
const RUNNING_MS = 180_000;

/** The file replaced whole, readable by the owner alone. */
export function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text, { mode: 0o600 });
  renameSync(temp, path);
}

/** The page of the store as it stands, and the line that says why it is empty (null when it is not). */
export function renderLocalPage(
  config: Config,
  io: Io,
  home: string,
): { page: string; empty: string | null } {
  const reader = openReader(config.dbPath);
  try {
    const empty = neverHadLogs(reader, config) ? noLogsLine(config.claudeDir) : notReadLine(reader, config);
    // the rows the Map board would hold, read through the publisher's own collection (SSOT); no store: every cost n/a
    const statusLine = statusLineState(config, io.env) === "installed";
    return {
      page: localPage({
        ...buildLocalData(figuresOf(reader), config, nowIso(io.env), home),
        statusLine,
      }),
      empty,
    };
  } finally {
    reader?.close();
  }
}

/** Renders and writes the page; `startedMs` is when the work the reader waits for began (the reading, or this render). */
export function writePage(
  config: Config,
  io: Io,
  home: string,
  out: string,
  startedMs: number,
): string | null {
  const { page, empty } = renderLocalPage(config, io, home);
  writeAtomic(out, withMark(page, { state: "ready", tookMs: Date.now() - startedMs }));
  return empty;
}

function readPage(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/**
 * Makes the file at `out` ready to be opened at once and marks it as being refreshed: the page that is there, or a short
 * waiting page when there is none this build can refresh. False when a refresh is already running (the file is left alone).
 */
export function beginRefresh(out: string, now: string): boolean {
  const there = readPage(out);
  const mark = there === null ? null : markOf(there);
  if (mark?.state === "refreshing") {
    const age = Date.parse(now) - Date.parse(mark.since);
    if (age >= 0 && age < RUNNING_MS) return false;
  }
  const page = there === null || mark === null ? waitingPage() : there;
  writeAtomic(out, withMark(page, { state: "refreshing", since: now, tookMs: mark?.tookMs ?? 0 }));
  return true;
}

/** After the work: a page still marked as being refreshed was not replaced, so it says that. True when it was replaced. */
export function endRefresh(out: string, now: string): boolean {
  const there = readPage(out);
  const mark = there === null ? null : markOf(there);
  if (there === null || mark === null || mark.state !== "refreshing") return true;
  writeAtomic(out, withMark(there, { state: "failed", at: now, tookMs: mark.tookMs }));
  return false;
}
