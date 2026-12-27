import { existsSync } from "node:fs";
import { dirname } from "node:path";
import type { Config } from "../config/index.js";
import { createClaudeCodeSource } from "../sources/claude-code/index.js";
import { addNotUnderstood, type IngestResult, type IngestTarget, runIngest } from "../sources/ingest.js";
import { type PullRunner, pullRemote, remoteRoot, spawnRunner } from "../sources/remote/index.js";
import type { Store } from "../store/index.js";
import { recordRemotePull, remoteHostId } from "../store/remotes.js";
import type { Io } from "./index.js";

// The remote half of `meter ingest` and the ingest stage of `meter sync` (config `remotes`): pull each enabled remote, then
// read its copy under its own host id. No enabled remote: nothing here runs, prints or writes.

/** The injection seam of the commands that pull: tests pass a fake runner. */
export interface RemoteDeps {
  pull?: PullRunner;
}

/** The folder the copies live under: the folder of the store. */
function supportOf(config: Config): string {
  return dirname(config.dbPath);
}

function enabled(config: Config): Config["remotes"] {
  return config.remotes.filter((remote) => remote.enabled);
}

/**
 * Pull every enabled remote (a real run only: the caller skips this for `--dry-run` and `--no-remotes`). A failure prints one
 * line (the label and the failure class, no path) and is recorded; a success clears an earlier failure. Returns false when
 * any pull failed; a pull that left symbolic links out says how many. The pull never stops the local ingest.
 */
export function pullRemotes(
  config: Config,
  store: Store,
  io: Io,
  now: string,
  run: PullRunner = spawnRunner,
): boolean {
  let ok = true;
  for (const remote of enabled(config)) {
    const outcome = pullRemote(remote, remoteRoot(supportOf(config), remote.label), run);
    recordRemotePull(store, remote.label, outcome.ok, now);
    if (!outcome.ok) {
      ok = false;
      io.err(`remote ${remote.label}: not reached (${outcome.reason}); its last copy is counted\n`);
    } else if (outcome.links > 0) {
      const [links, them] =
        outcome.links === 1 ? ["1 symbolic link", "it"] : [`${outcome.links} symbolic links`, "them"];
      io.err(
        `remote ${remote.label}: ${links} of its Claude Code folder ${outcome.links === 1 ? "was" : "were"} not copied; chats behind ${them} are not counted\n`,
      );
    }
  }
  return ok;
}

/** Read the copy of every enabled remote that has one, each under its own host id and path map. */
export function ingestRemotes(
  config: Config,
  target: IngestTarget,
  mayRunGit: () => boolean,
): IngestResult[] {
  const results: IngestResult[] = [];
  for (const remote of enabled(config)) {
    const root = remoteRoot(supportOf(config), remote.label);
    if (!existsSync(root)) continue;
    const source = createClaudeCodeSource({ pathMap: remote.pathMap, mayRunGit });
    results.push(runIngest(source, root, { ...target, hostId: remoteHostId(remote.label) }));
  }
  return results;
}

/** The local result with the remotes' added in: one summary line covers every host. */
export function addResults(local: IngestResult, remotes: IngestResult[]): IngestResult {
  return remotes.reduce(
    (sum, r) => ({
      files: sum.files + r.files,
      inserted: sum.inserted + r.inserted,
      updated: sum.updated + r.updated,
      skippedLines: sum.skippedLines + r.skippedLines,
      durationMs: sum.durationMs + r.durationMs,
      unreadable: [...sum.unreadable, ...r.unreadable],
      blocked: sum.blocked + r.blocked,
      notUnderstood: addNotUnderstood(sum.notUnderstood, r.notUnderstood),
    }),
    local,
  );
}
