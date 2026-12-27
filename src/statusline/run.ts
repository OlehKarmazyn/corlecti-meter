import { existsSync, readFileSync } from "node:fs";
import { isDue, readReadings, statusText } from "./capture.js";
import { appendSpoolLine, readLast, spoolDir, writeLast } from "./spool.js";

// The status-line entry's whole run. Claude Code runs it on every update of the line, from many sessions at once, so it opens
// no store, loads no config and never fails the line: every failure of the capture is silent and the exit code is 0 (or the
// chained command's). Static imports stay `node:fs` and `node:path` (the entry's start is its cost); only `--chain` loads
// `node:child_process`, inside its branch.

export interface StatusLineRun {
  /** `--db <path>` (where the store is: the spool is beside it), `--text`, `--chain <command>`; anything else is ignored */
  args: string[];
  /** the bytes Claude Code piped in */
  stdin: Uint8Array;
  /** epoch ms */
  now: number;
  out(text: string): void;
}

interface Args {
  db: string | null;
  text: boolean;
  chain: string | null;
}

function parseArgs(args: string[]): Args {
  const parsed: Args = { db: null, text: false, chain: null };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--text") parsed.text = true;
    else if (arg === "--db" && args[i + 1] !== undefined) parsed.db = args[++i] as string;
    else if (arg === "--chain" && args[i + 1] !== undefined) parsed.chain = args[++i] as string;
  }
  return parsed;
}

/** Appends the due readings and rewrites `last.json`; never creates the spool folder (`meter statusline install` does). */
function capture(dbPath: string, stdin: Uint8Array, now: number): void {
  const dir = spoolDir(dbPath);
  if (!existsSync(dir)) return;
  const readings = readReadings(stdin);
  if (readings.length === 0) return;
  const last = readLast(dir);
  const at = new Date(now).toISOString();
  let changed = false;
  for (const reading of readings) {
    if (!isDue(reading, last, now)) continue;
    appendSpoolLine(dir, { at, ...reading });
    last[reading.window] = { at, used_pct: reading.used_pct, resets_at: reading.resets_at };
    changed = true;
  }
  if (changed) writeLast(dir, last, process.pid);
}

/** Runs the chained command with stdin byte for byte; its output goes straight through. A signal is exit 1. */
async function chain(command: string, stdin: Uint8Array): Promise<number> {
  const { spawnSync } = await import("node:child_process");
  const result = spawnSync("/bin/sh", ["-c", command], {
    input: stdin,
    stdio: ["pipe", "inherit", "inherit"],
  });
  return typeof result.status === "number" ? result.status : 1;
}

/** The exit code: 0, or the chained command's. With `--chain`, `--text` is not printed (the old line is the line). */
export async function runStatusLine(run: StatusLineRun): Promise<number> {
  const args = parseArgs(run.args);
  if (args.db !== null) {
    try {
      capture(args.db, run.stdin, run.now);
    } catch {
      // a status line never fails: a reading lost is the cost
    }
  }
  if (args.chain !== null) return chain(args.chain, run.stdin);
  if (args.text) run.out(statusText(readReadings(run.stdin)));
  return 0;
}

/** All of stdin; nothing when it cannot be read. */
export function readStdin(): Uint8Array {
  try {
    return readFileSync(0);
  } catch {
    return new Uint8Array();
  }
}
