import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { type Config, ConfigError } from "../config/index.js";
import type { StatusLinePrevious } from "../config/schema.js";
import { changeStatusLinePrevious } from "../config/write.js";
import { ENTRY_FILE, guardedCommand, ourCommand, parseOurCommand } from "../statusline/command.js";
import { spoolDir } from "../statusline/spool.js";
import { INSTANCE_LOCK, LockHeldError, withLock } from "../store/lock.js";
import {
  backupOf,
  isObject,
  type Json,
  Refusal,
  readSettings,
  refuseUnsafe,
  type Settings,
  settingsPathOf,
  writeSetting,
  writeText,
} from "./claude-settings.js";
import { copyFromBefore, hooksNeedCopy, LEFT_AT_UNINSTALL } from "./hooks.js";
import type { Say } from "./install.js";

// `meter statusline install|uninstall` and the status-line step of `meter uninstall`. They change ONE key of Claude
// Code's user settings, `statusLine` of `~/.claude/settings.json` (never another key, never a project or managed settings
// file), and keep the line they replaced in config `limits.statusLine.previous` so uninstall can put it back. A file that is
// a symbolic link or lies in a git work tree is never written (it may be a link into a repository of settings that another
// machine shares): the command prints the snippet to add by hand instead, in the guarded form (`guardedCommand`).

export interface StatusLineRun {
  config: Config;
  env: Record<string, string | undefined>;
  say: Say;
  dryRun: boolean;
  /** the node binary the line runs (absolute) */
  nodePath: string;
  /** the config file `limits.statusLine.previous` is written to */
  configPath: string;
}

/** The `statusLine` value when it is a command line; undefined when absent; a Refusal for any other shape. */
function commandLine(settings: Settings): StatusLinePrevious | undefined {
  const value = settings.parsed.statusLine;
  if (value === undefined) return undefined;
  if (!isObject(value) || value.type !== "command" || typeof value.command !== "string") {
    throw new Refusal(
      `statusLine of ${settings.path} is not a command line ("type": "command" with a "command")`,
    );
  }
  return value as StatusLinePrevious;
}

const show = (value: unknown): string => (value === undefined ? "none" : JSON.stringify(value));

/** What a by-hand install adds to settings.json. */
function snippet(command: string): string {
  return `{"statusLine": {"type": "command", "command": ${JSON.stringify(command)}}}\n`;
}

async function locked(config: Config, fn: () => void): Promise<void> {
  await withLock(INSTANCE_LOCK, fn, { dir: config.lockDir });
}

/** What an install does to the settings file, decided from the files as they are now; nothing is written. */
type Install =
  | { kind: "refused"; path: string; why: string; snippet: string }
  | {
      kind: "write";
      path: string;
      settings: Settings;
      before: StatusLinePrevious | undefined;
      after: Json;
      /** the line of somebody else's that ours wraps from now on */
      previous: StatusLinePrevious | null;
    };

function planInstall({ config, env, nodePath }: Pick<StatusLineRun, "config" | "env" | "nodePath">): Install {
  if (!isAbsolute(nodePath)) {
    throw new ConfigError(`the node path "${nodePath}" is not absolute; nothing was changed`);
  }
  const path = settingsPathOf(env);
  const parts = { nodePath, dbPath: config.dbPath };
  let wrapped: string | null = null;
  try {
    if (!existsSync(dirname(path))) {
      throw new Refusal(`${dirname(path)} is not there: Claude Code has not run as this user`);
    }
    const settings = readSettings(path);
    const before = commandLine(settings);
    const ours = before === undefined ? null : parseOurCommand(before.command, config.appDir);
    wrapped = before === undefined ? null : ours === null ? before.command : ours.chain;
    refuseUnsafe(settings, "statusLine");
    // a line of the person's own must run without meter too; and a guarded line stays guarded (it was pasted by hand into a
    // file another machine reads)
    const form = wrapped !== null || ours?.guarded === true ? guardedCommand : ourCommand;
    const after = {
      ...(before ?? { type: "command" }),
      command: form(config.appDir, { ...parts, chain: wrapped }),
    };
    const previous = before !== undefined && ours === null ? before : null;
    return { kind: "write", path, settings, before, after, previous };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    // the snippet is guarded: the file meter refused may be read by a machine where meter is not installed
    const line = snippet(guardedCommand(config.appDir, { ...parts, chain: wrapped }));
    return { kind: "refused", path, why: error.message, snippet: line };
  }
}

export interface StatusLinePreview {
  path: string;
  /** false: our line is there already, as install would write it */
  changes: boolean;
  /** a line of the person's own goes on running inside ours */
  wraps: boolean;
  /** why meter does not write the file, and what to paste into it by hand; null: it may */
  refused: { why: string; snippet: string } | null;
}

/** What `meter setup` says before it asks: the same decision as the install, the app copy not needed yet. */
export function previewStatusLine(
  run: Pick<StatusLineRun, "config" | "env" | "nodePath">,
): StatusLinePreview {
  const plan = planInstall(run);
  if (plan.kind === "refused") {
    const { path, why, snippet: line } = plan;
    return { path, changes: false, wraps: false, refused: { why, snippet: line.trimEnd() } };
  }
  return {
    path: plan.path,
    changes: JSON.stringify(plan.before) !== JSON.stringify(plan.after),
    wraps: plan.previous !== null,
    refused: null,
  };
}

export async function runStatusLineInstall(run: StatusLineRun): Promise<number> {
  const { config, say } = run;
  const plan = planInstall(run);
  const entry = join(config.appDir, ENTRY_FILE);
  if (!run.dryRun && !existsSync(entry)) {
    throw new ConfigError(
      `statusline install: ${entry} is not there: run \`meter install\` first; nothing was changed`,
    );
  }
  const { path } = plan;
  const spool = spoolDir(config.dbPath);
  if (plan.kind === "refused") {
    // the line is pasted by hand next, and the entry drops every reading while this folder is not there
    if (!run.dryRun) mkdirSync(spool, { recursive: true });
    say.err(`statusline install: ${plan.why}; the file is as it was. Add this to ${path} by hand:\n`);
    say.out(plan.snippet);
    return 2;
  }
  const { settings, before, after, previous } = plan;
  if (run.dryRun) {
    say.out("statusline install (dry run): nothing is written\n");
    say.out(`settings: ${path}\n`);
    say.out(`statusLine before: ${show(before)}\n`);
    say.out(`statusLine after: ${show(after)}\n`);
    if (previous !== null)
      say.out(`would keep the line it wraps in ${run.configPath} (limits.statusLine.previous)\n`);
    if (!existsSync(spool)) say.out(`would create the spool folder: ${spool}\n`);
    return 0;
  }
  mkdirSync(spool, { recursive: true });
  if (JSON.stringify(before) === JSON.stringify(after)) {
    say.out(`status line already installed: ${path}\n`);
    return 0;
  }
  try {
    await locked(config, () => {
      // the line it wraps is kept FIRST: a failure between the two writes leaves nothing that uninstall cannot undo
      if (previous !== null) changeStatusLinePrevious(run.configPath, previous);
      // a copy from before the hooks, or from before the line a repair rewrites, stays
      const backup = copyFromBefore(settings, config.appDir, LEFT_AT_UNINSTALL) === null;
      writeSetting(settings, "statusLine", after, { backup });
    });
  } catch (error) {
    if (error instanceof Refusal) {
      say.err(`statusline install: ${error.message}; the status line is as it was\n`);
      return 2;
    }
    if (!(error instanceof LockHeldError)) throw error;
    say.err(
      "statusline install: another meter run is in progress; try again when it ends. Nothing was changed\n",
    );
    return 1;
  }
  say.out(`statusLine before: ${show(before)}\n`);
  say.out(`statusLine after: ${show(after)}\n`);
  say.out(`installed status line: ${path} (backup: ${backupOf(path)})\n`);
  return 0;
}

/** What uninstall does with the status line. */
type Restore =
  | { kind: "none" }
  | { kind: "keep"; path: string; why: string; refused: boolean }
  | {
      kind: "restore";
      path: string;
      settings: Settings;
      before: Json;
      after: StatusLinePrevious | undefined;
    };

const NOT_OURS =
  "the status line is not the one meter installed: it was changed after install, or meter never set it";

/** The decision of uninstall, from the files as they are now; writes nothing. */
function planRestore(config: Config, env: Record<string, string | undefined>): Restore {
  const path = settingsPathOf(env);
  let settings: Settings;
  let current: StatusLinePrevious | undefined;
  try {
    settings = readSettings(path);
    current = commandLine(settings);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { kind: "keep", path, why: error.message, refused: false };
  }
  const ours = current === undefined ? null : parseOurCommand(current.command, config.appDir);
  if (current === undefined && config.statusLinePrevious === null) return { kind: "none" };
  if (current === undefined || ours === null) return { kind: "keep", path, why: NOT_OURS, refused: false };
  const previous = config.statusLinePrevious ?? undefined;
  if (ours.chain !== (previous?.command ?? null)) {
    return {
      kind: "keep",
      path,
      why: "the status line was changed after meter installed it",
      refused: false,
    };
  }
  try {
    refuseUnsafe(settings, "statusLine");
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { kind: "keep", path, why: error.message, refused: true };
  }
  return { kind: "restore", path, settings, before: current, after: previous };
}

/** Puts the line back: settings first, then the kept copy is cleared. */
async function restore(
  config: Config,
  configPath: string,
  plan: Extract<Restore, { kind: "restore" }>,
): Promise<void> {
  const created = madeByInstall(config, plan);
  const forHooks = hooksNeedCopy(plan.settings, config.appDir);
  await locked(config, () => {
    // nothing of meter's is left after this: the file from before, byte for byte, where it says the same
    const original = forHooks ? null : copyFromBefore(plan.settings, config.appDir);
    if (created) rmSync(plan.path);
    else if (original !== null) writeText(plan.settings, original, { backup: false });
    else writeSetting(plan.settings, "statusLine", plan.after, { backup: false });
    changeStatusLinePrevious(configPath, null);
  });
  if (!forHooks) rmSync(backupOf(plan.path), { force: true });
}

/**
 * Whether install made the settings file: nothing is left once our line goes, and the backup is either absent (install
 * created the file, so it made no backup) or holds only our own line (a later install that repaired the node path). An
 * empty file the user had keeps a backup without our line, so it stays.
 */
function madeByInstall(config: Config, plan: Extract<Restore, { kind: "restore" }>): boolean {
  if (plan.after !== undefined) return false;
  if (Object.keys(plan.settings.parsed).some((key) => key !== "statusLine")) return false;
  let backup: unknown;
  try {
    backup = JSON.parse(readFileSync(backupOf(plan.path), "utf8"));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
  if (!isObject(backup) || Object.keys(backup).some((key) => key !== "statusLine")) return false;
  const line = backup.statusLine;
  return (
    isObject(line) &&
    typeof line.command === "string" &&
    parseOurCommand(line.command, config.appDir) !== null
  );
}

function handRestore(config: Config, say: Say): void {
  if (config.statusLinePrevious !== null) {
    say.out(
      `the status line meter replaced, to put back by hand: ${JSON.stringify(config.statusLinePrevious)}\n`,
    );
  }
}

export async function runStatusLineUninstall(run: Omit<StatusLineRun, "nodePath">): Promise<number> {
  const { config, say } = run;
  const plan = planRestore(config, run.env);
  if (plan.kind === "none") {
    say.out(`status line: not installed (${settingsPathOf(run.env)})\n`);
    return 0;
  }
  if (plan.kind === "keep") {
    const line = `statusline uninstall: kept ${plan.path}: ${plan.why}; nothing was changed\n`;
    if (plan.refused) say.err(line);
    else say.out(line);
    handRestore(config, say);
    return plan.refused ? 2 : 0;
  }
  if (run.dryRun) {
    say.out("statusline uninstall (dry run): nothing is written\n");
    say.out(`settings: ${plan.path}\n`);
    say.out(`statusLine before: ${show(plan.before)}\n`);
    say.out(`statusLine after: ${show(plan.after)}\n`);
    return 0;
  }
  try {
    await restore(config, run.configPath, plan);
  } catch (error) {
    if (!(error instanceof LockHeldError)) throw error;
    say.err(
      "statusline uninstall: another meter run is in progress; try again when it ends. Nothing was changed\n",
    );
    return 1;
  }
  say.out(`statusLine before: ${show(plan.before)}\n`);
  say.out(`statusLine after: ${show(plan.after)}\n`);
  say.out(`restored status line: ${plan.path}\n`);
  return 0;
}

/** The copy of the settings stays where the settings stay as they are: it may hold what the person wants back. */
function sayBackupStays({ say, dryRun }: Pick<StatusLineRun, "say" | "dryRun">, path: string): void {
  if (existsSync(backupOf(path))) say.out(`${dryRun ? "would keep" : "kept"}: ${backupOf(path)}\n`);
}

/**
 * The step of `meter uninstall`, run before the app copy goes (the line would point at a deleted file). Prints one line,
 * or none when meter has no status line here; returns 1 when the line could not be put back.
 */
export async function uninstallStatusLine(run: Omit<StatusLineRun, "nodePath">): Promise<number> {
  const { config, say } = run;
  let plan: Restore;
  try {
    plan = planRestore(config, run.env);
  } catch (error) {
    say.err(`uninstall: status line: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  if (plan.kind === "none") {
    // a longer time for chats (`keep-chats.ts`) alone leaves a copy of the settings too
    const backup = backupOf(settingsPathOf(run.env));
    if (existsSync(backup)) {
      if (!run.dryRun) rmSync(backup, { force: true });
      say.out(`${run.dryRun ? "would remove" : "removed"} settings backup: ${backup}\n`);
    }
    return 0;
  }
  if (plan.kind === "keep") {
    const line = `${run.dryRun ? "would keep" : "kept"} status line: ${plan.path} (${plan.why})\n`;
    if (plan.refused && !run.dryRun) say.err(`uninstall: ${line}`);
    else say.out(line);
    handRestore(config, say);
    sayBackupStays(run, plan.path);
    return plan.refused && !run.dryRun ? 1 : 0;
  }
  if (run.dryRun) {
    say.out(`would restore status line: ${plan.path}\n`);
    return 0;
  }
  try {
    await restore(config, run.configPath, plan);
  } catch (error) {
    say.err(
      `uninstall: status line ${plan.path}: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    sayBackupStays(run, plan.path);
    return 1;
  }
  say.out(`restored status line: ${plan.path}\n`);
  return 0;
}

/** The meter's files in the spool folder: the day files (and their renamed copies) and `last.json`; none without a folder. */
export function spoolFiles(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => /^limits-.*\.jsonl/.test(name) || name === "last.json");
  } catch {
    return [];
  }
}

/** `--delete-data`'s share of the spool: its files, then the folder when nothing else is in it. Null: no spool folder. */
export function removeSpool(config: Config, dryRun: boolean): string | null {
  const dir = spoolDir(config.dbPath);
  if (!existsSync(dir)) return null;
  if (dryRun) return dir;
  for (const name of spoolFiles(dir)) rmSync(join(dir, name), { force: true });
  if (readdirSync(dir).length === 0) rmdirSync(dir);
  return dir;
}

/**
 * A line pasted by hand came without the folder of its readings, and the entry drops every one while it is not there: a real
 * run that reads the limits makes it. Whatever fails here is left to `meter doctor`.
 */
export function mendSpool(config: Config, env: Record<string, string | undefined>): void {
  try {
    const current = commandLine(readSettings(settingsPathOf(env)));
    if (current === undefined) return;
    if (parseOurCommand(current.command, config.appDir)?.dbPath !== config.dbPath) return;
    mkdirSync(spoolDir(config.dbPath), { recursive: true });
  } catch {
    // no line of ours here, or a folder that cannot be made
  }
}

/** `meter doctor`'s line: `installed`, `not installed`, `another command`, or what is gone. Reads, never writes. */
export function statusLineState(config: Config, env: Record<string, string | undefined>): string {
  let current: StatusLinePrevious | undefined;
  try {
    current = commandLine(readSettings(settingsPathOf(env)));
  } catch {
    return "not installed";
  }
  if (current === undefined) return "not installed";
  const ours = parseOurCommand(current.command, config.appDir);
  if (ours === null) return "another command";
  if (!existsSync(ours.nodePath)) return `node ${ours.nodePath} is gone: run meter statusline install`;
  const entry = join(config.appDir, ENTRY_FILE);
  if (!existsSync(entry)) return `${entry} is gone`;
  const spool = spoolDir(ours.dbPath);
  if (!existsSync(spool))
    return `the folder ${spool} is not there: run meter ${config.limits.enabled ? "sync" : "statusline install"}`;
  return "installed";
}
