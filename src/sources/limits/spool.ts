import { readdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { type SpoolLine, type SpoolWindow, spoolDir } from "../../statusline/spool.js";
import type { Store } from "../../store/index.js";
import { type LimitReading, type PlanStamp, writeLimitReadings } from "../../store/limits.js";

// The status-line spool (the plan limits source): Claude Code's status line appends one JSON line per window
// to `<dirname(dbPath)>/spool/limits-YYYY-MM-DD.jsonl` (UTC date) and never opens the store; this reads those files into
// `limit_snapshots`. Every `limits-*.jsonl` is renamed to `<name>.<epoch ms>.ingesting` first, so a line appended by path
// after the rename lands in a new file the next run reads; a short wait lets an append that opened the old path just
// before the rename land; then every `*.ingesting` (a crashed run's too) is read, a last line without a newline is skipped
// (a torn write), the rows go in with INSERT OR IGNORE, and a file is deleted only after the commit. `last.json` (the
// writer's own memory) is never touched.

/** How long an append that opened a file just before its rename may take to land. */
export const SPOOL_SETTLE_MS = 250;

const OPEN = /^limits-.+\.jsonl$/;
const RENAMED = /^limits-.+\.jsonl\.\d+\.ingesting$/;
const WINDOWS: readonly SpoolWindow[] = ["five_hour", "seven_day"];

/** The spool directory of a store: the status line's own rule (`src/statusline/spool.ts` is the one place it is written). */
export { spoolDir };

export interface SpoolRun {
  /** files read (renamed this run, or left by a crashed one) */
  files: number;
  /** readings inserted (a reading already stored is not counted) */
  stored: number;
  /** lines that are not the fixed shape (a reset that is no date, a time ahead of the clock), a torn last line included */
  skipped: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest window is a week: a reset further ahead of its reading is another unit or no date at all. */
const RESET_AHEAD_MS = 8 * DAY_MS;

/** Epoch seconds as an ISO time when they can be the reset of a reading taken at `at`, else null. */
function resetTime(seconds: unknown, at: number): string | null {
  if (typeof seconds !== "number" || !(seconds > 0) || seconds * 1000 > at + RESET_AHEAD_MS) return null;
  return new Date(seconds * 1000).toISOString();
}

/**
 * One line of the spool as a reading, or null when it is not exactly the shape the status line writes:
 * `at` an ISO time, `window` `five_hour` | `seven_day`, `used_pct` a number 0-100, `resets_at` epoch seconds or null.
 * A reading more than a day ahead of `now` (epoch ms) is none either: it would be the newest one until its time comes.
 */
export function parseSpoolLine(line: string, now: number): LimitReading | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const {
    at,
    window,
    used_pct: used,
    resets_at: resets,
  } = value as Partial<Record<keyof SpoolLine, unknown>>;
  const time = typeof at === "string" ? Date.parse(at) : Number.NaN;
  if (!Number.isFinite(time) || time > now + DAY_MS) return null;
  if (typeof window !== "string" || !(WINDOWS as readonly string[]).includes(window)) return null;
  if (typeof used !== "number" || !Number.isFinite(used) || used < 0 || used > 100) return null;
  const resetsAt = resetTime(resets, time);
  if (resets !== null && resetsAt === null) return null;
  return {
    at: new Date(time).toISOString(),
    window: window as SpoolWindow,
    utilization: used,
    resetsAt,
    source: "statusline",
  };
}

/** The readings of one file's text and its skipped lines; a last line with no newline is torn and skipped. */
function parseFile(text: string, now: number): { readings: LimitReading[]; skipped: number } {
  const lines = text.split("\n");
  const torn = lines.pop() ?? "";
  const readings: LimitReading[] = [];
  let skipped = torn === "" ? 0 : 1;
  for (const line of lines) {
    if (line.trim() === "") continue;
    const reading = parseSpoolLine(line, now);
    if (reading === null) skipped++;
    else readings.push(reading);
  }
  return { readings, skipped };
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/**
 * Ingests the spool into the store. `plan` is asked only when there is something to store (the plan is stamped on every row);
 * `settle` replaces the wait after the renames (a test acts inside it). Throws on a store error, leaving the renamed
 * files for the next run.
 */
export async function ingestSpool(
  store: Store,
  dir: string,
  plan: () => PlanStamp,
  options: { now: string; settle?: () => Promise<void> },
): Promise<SpoolRun> {
  const stamp = Date.parse(options.now);
  let renamed = 0;
  for (const name of list(dir).filter((n) => OPEN.test(n))) {
    renameSync(join(dir, name), join(dir, `${name}.${stamp}.ingesting`));
    renamed++;
  }
  if (renamed > 0) {
    await (options.settle ?? (() => new Promise<void>((done) => setTimeout(done, SPOOL_SETTLE_MS))))();
  }
  const files = list(dir).filter((n) => RENAMED.test(n));
  const readings: LimitReading[] = [];
  let skipped = 0;
  for (const name of files) {
    const parsed = parseFile(readFileSync(join(dir, name), "utf8"), stamp);
    readings.push(...parsed.readings);
    skipped += parsed.skipped;
  }
  const stored = readings.length === 0 ? 0 : writeLimitReadings(store, readings, plan());
  for (const name of files) unlinkSync(join(dir, name));
  return { files: files.length, stored, skipped };
}

/** What a run would read, for `--dry-run`: nothing is renamed and no store is opened. */
export function countSpool(dir: string, now: string): { files: number; readings: number; skipped: number } {
  const files = list(dir).filter((n) => OPEN.test(n) || RENAMED.test(n));
  let readings = 0;
  let skipped = 0;
  for (const name of files) {
    const parsed = parseFile(readFileSync(join(dir, name), "utf8"), Date.parse(now));
    readings += parsed.readings.length;
    skipped += parsed.skipped;
  }
  return { files: files.length, readings, skipped };
}
