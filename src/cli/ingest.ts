import { statSync } from "node:fs";
import { resolve } from "node:path";
import type { Config } from "../config/index.js";
import { ensurePricingVersion } from "../pricing/version.js";
import { nowIso } from "../rollup/clock.js";
import { createClaudeCodeSource } from "../sources/claude-code/index.js";
import { gitGate } from "../sources/git-tools.js";
import { type IngestResult, leftUnread, runIngest, settleNotUnderstood } from "../sources/ingest.js";
import { openStore, pinTimezone, setMeta } from "../store/index.js";
import { INSTANCE_LOCK, LockHeldError, withLock } from "../store/lock.js";
import { openReader, writeBlockedFiles } from "../store/sources.js";
import { compareSummary, hasSummary, StoreTooOldError } from "../store/summary.js";
import { rebuildSummary } from "../store/summary-check.js";
import type { Command, Io } from "./index.js";
import { hasNoLogs, noLogsLine, wrongRootLine } from "./logs.js";
import { addResults, ingestRemotes, pullRemotes, type RemoteDeps } from "./remotes.js";

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The ONE line a run prints for the files it left out because a folder they name may not be read. No paths: the count and
 * the way out (the launchd job is the usual victim: macOS keeps it out of ~/Documents until its node has Full Disk Access).
 */
export function blockedWarning(count: number): string {
  return `ingest: ${count} file${count === 1 ? "" : "s"} left for a later run: a folder ${count === 1 ? "it names" : "they name"} cannot be read (file permissions or macOS privacy protection). Give the node binary of the hourly job Full Disk Access, or run "meter ingest" from a terminal.\n`;
}

/** Whether a run over `root` read nothing because no log is there (a remote or a disabled source is another case). */
export function nothingToRead(
  root: string,
  config: Config,
  result: Pick<IngestResult, "files" | "unreadable" | "blocked">,
): boolean {
  return (
    result.files + leftUnread(result) === 0 &&
    (root !== resolve(config.claudeDir) || config.sources.claudeCode.enabled) &&
    !config.remotes.some((remote) => remote.enabled) &&
    hasNoLogs(root)
  );
}

// Keys are printed sorted, so two runs with the same result print the same bytes (durationMs aside).
function sorted(summary: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(summary).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

const AGREE = "the totals agree with the requests they are made of";

/** `--rebuild-summary --dry-run`: the two are compared, and nothing else is done. */
function sayCompared(dbPath: string, io: Pick<Io, "out">): void {
  const reader = openReader(dbPath);
  if (reader === null) {
    io.out("dry run: there is no history yet\n");
    return;
  }
  try {
    if (!hasSummary(reader.db)) throw new StoreTooOldError();
    const rows = compareSummary(reader.db);
    io.out(`dry run: ${rows === 0 ? AGREE : `${rows} rows of the totals do not agree with the requests`}\n`);
  } finally {
    reader.close();
  }
}

/** `--rebuild-summary`: the totals are made again from the requests, under the lock. Null: the logs are read next. */
async function rebuild(config: Config, now: string, io: Pick<Io, "out" | "err">): Promise<number | null> {
  try {
    const rows = await withLock(
      INSTANCE_LOCK,
      () => {
        const store = openStore(config.dbPath);
        try {
          return rebuildSummary(store, now);
        } finally {
          store.close();
        }
      },
      { dir: config.lockDir },
    );
    io.out(
      `the totals were made again: ${rows === 0 ? "they agreed with the requests" : `${rows} rows did not agree with the requests`}\n`,
    );
    return null;
  } catch (error) {
    if (!(error instanceof LockHeldError)) throw error;
    io.err(`ingest: ${error.message}; another meter run is in progress\n`);
    return 1;
  }
}

// Reads the Claude Code logs under --root (default: claudeDir from the config; reads nothing when the config disables
// the source and no --root is given) into the store, then the copy of every enabled remote (config `remotes`), which a real
// run first pulls (`--no-remotes`: no pull). --dry-run parses and counts but opens no writable store, writes nothing, takes
// no lock and never pulls. A failed pull exits 1 after the local ingest is done. `--rebuild-summary` first builds the totals per
// session and quarter hour again from the requests and says how many rows differed; with --dry-run it only compares.
export function ingestCommand(deps: RemoteDeps = {}): Command {
  return {
    name: ["ingest"],
    flags: { root: "string", "no-remotes": "boolean", "rebuild-summary": "boolean" },
    async run({ flags, config, io }) {
      const startedAt = nowIso(io.env);
      if (flags["rebuild-summary"] === true) {
        if (flags["dry-run"] === true) {
          sayCompared(config.dbPath, io);
          return 0;
        }
        const failed = await rebuild(config, startedAt, flags.json === true ? { ...io, out: io.err } : io);
        if (failed !== null) return failed;
      }
      const root = resolve(typeof flags.root === "string" ? flags.root : config.claudeDir);
      const disabled = !config.sources.claudeCode.enabled && flags.root === undefined;
      if (!disabled && !isDirectory(root)) {
        // a folder typed by hand that is not there is a typo; the default one is a Mac that has not run Claude Code yet
        io.err(
          flags.root === undefined ? noLogsLine(config.claudeDir) : `ingest: ${root} is not a directory\n`,
        );
        return 2;
      }
      const wrongRoot = flags.root === undefined ? null : wrongRootLine(root);
      if (wrongRoot !== null) {
        io.err(wrongRoot);
        return 2;
      }
      const mayRunGit = gitGate(io.gitTools);
      const source = createClaudeCodeSource({ mayRunGit });
      const dryRun = flags["dry-run"] === true;
      let result: ReturnType<typeof runIngest>;
      let pulled = true;
      try {
        if (disabled) {
          result = {
            files: 0,
            inserted: 0,
            updated: 0,
            skippedLines: 0,
            durationMs: 0,
            unreadable: [],
            blocked: 0,
          };
        } else if (dryRun) {
          const reader = openReader(config.dbPath);
          try {
            result = addResults(
              runIngest(source, root, { reader, writer: null }),
              ingestRemotes(config, { reader, writer: null }, mayRunGit),
            );
          } finally {
            reader?.close();
          }
        } else {
          result = await withLock(
            INSTANCE_LOCK,
            () => {
              const store = openStore(config.dbPath);
              try {
                ensurePricingVersion(store);
                pinTimezone(store, config.timezone);
                if (flags["no-remotes"] !== true)
                  pulled = pullRemotes(config, store, io, startedAt, deps.pull);
                // this computer first: a request seen on both hosts keeps the host of its first writer
                const local = runIngest(source, root, { reader: store, writer: store });
                const remotes = ingestRemotes(config, { reader: store, writer: store }, mayRunGit);
                const summary = addResults(local, remotes);
                // each run of a source rewrites the count of files left unread: the last word is the sum of every host
                if (remotes.length > 0) writeBlockedFiles(store, leftUnread(summary));
                settleNotUnderstood(store, source, summary, startedAt);
                // The status file's "last ingest" is the last fully successful run, not the last changed file: a quiet
                // week is not stale, a run that leaves files unread (exit 1) is not a success.
                if (leftUnread(summary) === 0) {
                  setMeta(store, "last_ingest_at", startedAt);
                }
                return summary;
              } finally {
                store.close();
              }
            },
            { dir: config.lockDir },
          );
        }
      } catch (error) {
        if (error instanceof LockHeldError) {
          io.err(`ingest: ${error.message}; another meter run is in progress\n`);
          return 1;
        }
        throw error;
      }
      const { unreadable, blocked, notUnderstood: _notUnderstood, ...summary } = result;
      const noLogs = nothingToRead(root, config, result);
      if (flags.json === true) {
        io.out(`${JSON.stringify(sorted(summary))}\n`);
        if (noLogs) io.err(noLogsLine(root));
      } else if (noLogs) {
        io.out(noLogsLine(root));
      } else {
        io.out(
          `${dryRun ? "dry run: " : ""}${summary.files} files read, requests inserted ${summary.inserted}, updated ${summary.updated}, ${summary.skippedLines} lines skipped (${summary.durationMs} ms)\n`,
        );
      }
      for (const path of unreadable)
        io.err(`ingest: could not read ${path}; it will be tried again next run\n`);
      if (blocked > 0) io.err(blockedWarning(blocked));
      return leftUnread(result) > 0 || !pulled ? 1 : 0;
    },
  };
}

export const ingest: Command = ingestCommand();
