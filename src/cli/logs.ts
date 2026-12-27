import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config } from "../config/index.js";
import { pricingState } from "../pricing/version.js";
import { createClaudeCodeSource } from "../sources/claude-code/index.js";
import { INSTANCE_LOCK, lockState } from "../store/lock.js";
import { readFirstRequestAt } from "../store/pricing.js";
import { hasIngestedFiles, type Reader } from "../store/sources.js";

/** The one line every command says on a Mac where Claude Code left nothing to read. */
export function noLogsLine(dir: string): string {
  return `No Claude Code logs found at ${dir}. Use Claude Code once, then run \`meter sync\`.\n`;
}

/**
 * Whether `root` holds no log at all: no folder, or one without a transcript and without the prompt history. A folder that
 * cannot be looked into may hold some.
 */
export function hasNoLogs(root: string): boolean {
  let unread = false;
  const files = createClaudeCodeSource().discover(root, () => {
    unread = true;
  });
  return files.length === 0 && !unread;
}

/**
 * What to say of a `--root` that is no folder of Claude Code: no log in it and no `projects/` either; null when it is one. It
 * names the folder above when that one has logs, the usual slip with `~/.claude/projects`.
 */
export function wrongRootLine(root: string): string | null {
  if (existsSync(join(root, "projects")) || !hasNoLogs(root)) return null;
  const above = dirname(root);
  return hasNoLogs(above)
    ? `ingest: no logs in ${root}: --root takes the folder that holds projects/, like ~/.claude\n`
    : `ingest: no logs in ${root}. Did you mean --root ${above}?\n`;
}

/** Whether a read has ever put anything into the store. */
function hasHistory(reader: Reader | null): boolean {
  return reader !== null && (hasIngestedFiles(reader) || readFirstRequestAt(reader) !== null);
}

/**
 * The reader to take figures from: null for a store that was never priced and holds nothing read (`meter limits` alone made
 * it), which a command treats as no store. A store with a history and other prices stays, and refuses.
 */
export function figuresOf(reader: Reader | null): Reader | null {
  return reader !== null && pricingState(reader).stored === null && !hasHistory(reader) ? null : reader;
}

/**
 * The one line `dashboard`, `query` and `report` say when there are logs and nothing was read from them yet; null when
 * something was, or when this config reads from nowhere. Ask `neverHadLogs` first.
 */
export function notReadLine(reader: Reader | null, config: Config): string | null {
  if (hasHistory(reader)) return null;
  if (!config.sources.claudeCode.enabled && !config.remotes.some((remote) => remote.enabled)) return null;
  return lockState(config.lockDir, INSTANCE_LOCK) === "held"
    ? "The logs are being read for the first time. Run this again in a minute.\n"
    : "The logs are not read yet. Run `meter sync`, then this again.\n";
}

/**
 * Whether there is nothing to show because there never was a log: a store that is missing or empty, no log on this Mac, and no
 * other place this config reads from (a remote, a disabled source). The store is asked first: the logs may be gone while it
 * keeps their history.
 */
export function neverHadLogs(reader: Reader | null, config: Config): boolean {
  if (hasHistory(reader)) return false;
  if (!config.sources.claudeCode.enabled || config.remotes.some((remote) => remote.enabled)) return false;
  return hasNoLogs(config.claudeDir);
}
