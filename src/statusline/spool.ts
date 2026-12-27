import { appendFileSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

// The spool: where the status-line entry leaves its readings for `ingest`. This file is the one rule for its place, its file
// names and its line; the reader imports `spoolDir` and `SpoolLine` from here. Only `node:fs` and `node:path`.

export type SpoolWindow = "five_hour" | "seven_day";

/** One reading, one line of `limits-YYYY-MM-DD.jsonl`, keys in this order. */
export interface SpoolLine {
  /** the time of the reading, `new Date(now).toISOString()` */
  at: string;
  window: SpoolWindow;
  /** 0 to 100, as Claude Code gave it */
  used_pct: number;
  /** epoch seconds, as Claude Code gave it, or null */
  resets_at: number | null;
}

/** What `last.json` keeps per window: the newest line appended. The writer's only file; the reader never touches it. */
export type LastReadings = Partial<Record<SpoolWindow, Omit<SpoolLine, "window">>>;

/** `<dirname(dbPath)>/spool`: beside the store. */
export function spoolDir(dbPath: string): string {
  return join(dirname(dbPath), "spool");
}

/** The day file of a reading: the UTC date of its `at`. */
export function spoolFile(dir: string, at: string): string {
  return join(dir, `limits-${at.slice(0, 10)}.jsonl`);
}

export const LAST_FILE = "last.json";

/** The line, keys in the fixed order, newline-terminated. */
export function spoolLine(line: SpoolLine): string {
  return `${JSON.stringify({ at: line.at, window: line.window, used_pct: line.used_pct, resets_at: line.resets_at })}\n`;
}

/** One line appended BY PATH (open, append, close): the reader renames a file before reading it, so no descriptor is held. */
export function appendSpoolLine(dir: string, line: SpoolLine): void {
  appendFileSync(spoolFile(dir, line.at), spoolLine(line));
}

/** `last.json`; anything unreadable or of another shape is empty. */
export function readLast(dir: string): LastReadings {
  try {
    const value: unknown = JSON.parse(readFileSync(join(dir, LAST_FILE), "utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as LastReadings)
      : {};
  } catch {
    return {};
  }
}

/** `last.json` replaced whole: a temp file of this process, then a rename, so a reader never sees half of it. */
export function writeLast(dir: string, last: LastReadings, pid: number): void {
  const temp = join(dir, `${LAST_FILE}.${pid}.tmp`);
  try {
    writeFileSync(temp, `${JSON.stringify(last)}\n`);
    renameSync(temp, join(dir, LAST_FILE));
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}
