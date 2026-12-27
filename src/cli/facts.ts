import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative } from "node:path";
import { type Config, configPathOf } from "../config/index.js";
import { resolvePath } from "../config/schema.js";
import { boardViews, limitsOf } from "../config/settings.js";
import { hasPrice, pricingTable } from "../pricing/cost.js";
import { pricesWaitForReprice } from "../pricing/version.js";
import { nowIso } from "../rollup/clock.js";
import { readMarker } from "../service/app.js";
import type { ResolvedDeps } from "../service/deps.js";
import { LAUNCHCTL } from "../service/exec.js";
import { blockedFolder, canonicalPath } from "../service/guard.js";
import { hooksState } from "../service/hooks.js";
import { readKeepChats } from "../service/keep-chats.js";
import { PGREP } from "../service/notify.js";
import { LABEL, PLUGIN_FILE } from "../service/plan.js";
import { unescapeXml } from "../service/plist.js";
import { nodeOfPlugin } from "../service/plugin.js";
import { statusLineState } from "../service/statusline.js";
import { programVersion } from "../service/version.js";
import { createClaudeCodeSource } from "../sources/claude-code/index.js";
import { gitIsStub, XCODE_SELECT } from "../sources/git-tools.js";
import { readLast, spoolDir } from "../statusline/spool.js";
import {
  copyFolder,
  copyFolderIsLink,
  goneStore,
  isBetter,
  isDamaged,
  outOfReach,
  readCopies,
  readFailure,
  storeContents,
} from "../store/backup.js";
import { sqliteCode } from "../store/index.js";
import { newestReadingAt } from "../store/limits.js";
import { INSTANCE_LOCK, lockState } from "../store/lock.js";
import { NotAStoreError } from "../store/migrate.js";
import { type NoticeProblem, readNoticeProblems } from "../store/notices.js";
import { readModelsSince } from "../store/pricing.js";
import { readBlockedFiles, readLastIngestAt, readLastSyncAt } from "../store/rollup.js";
import { SCHEMA_VERSION, TEXTS_FORMAT } from "../store/schema.js";
import { lookAt, type Reader, readNotUnderstood, readSchemaVersion } from "../store/sources.js";
import { compareSummary } from "../store/summary.js";
import { readSummaryMended } from "../store/summary-check.js";
import { type Facts, noticeProblem, noticesOn, SHUT } from "./checks.js";

// Gathers what the checks judge. It only looks: files are read, the store is opened read-only, and the three programs it asks
// (`launchctl print`, `defaults read`, `git --version`) answer a question and change nothing. A dry run starts none.

const DEFAULTS = "/usr/bin/defaults";
const DAY_MS = 24 * 60 * 60 * 1000;

/** Where things outside the home folder are; a test names its own. */
export interface FactPlaces {
  /** the managed settings of Claude Code */
  managedSettings?: string;
  /** the folders an app may be in; default: `/Applications` and `~/Applications` */
  applications?: string[];
  /** how the program was started: `process.argv[1]` */
  startedAs?: string;
}

export interface FactRun {
  config: Config;
  env: Record<string, string | undefined>;
  dryRun: boolean;
  /** `--config`; default: the usual file */
  configPath?: string;
  /** `setup` has just loaded the job, which reads the logs at once */
  starting?: boolean;
}

type StoreFacts = Pick<
  Facts["reads"],
  "at" | "unread" | "notUnderstood" | "trouble" | "why" | "totalsDiffer" | "mended"
> & {
  readingAt: string | null;
  unpriced: string[] | null;
  recost: boolean;
  stopped: NoticeProblem[];
};

const NO_STORE: StoreFacts = {
  at: null,
  unread: 0,
  notUnderstood: null,
  trouble: null,
  why: null,
  readingAt: null,
  unpriced: null,
  recost: false,
  stopped: [],
};

const newest = (times: (string | null | undefined)[]): string | null =>
  times.reduce<string | null>((a, b) => (typeof b === "string" && (a === null || b > a) ? b : a), null);

function readStore(reader: Reader, now: string): StoreFacts {
  const version = readSchemaVersion(reader);
  if (version !== SCHEMA_VERSION) {
    return { ...NO_STORE, trouble: version !== null && version > SCHEMA_VERSION ? "newer" : "older" };
  }
  const at = newest([readLastIngestAt(reader), readLastSyncAt(reader)]);
  const since = new Date(Date.parse(now) - 30 * DAY_MS).toISOString();
  return {
    at,
    unread: readBlockedFiles(reader),
    notUnderstood: readNotUnderstood(reader),
    trouble: null,
    why: null,
    readingAt: newestReadingAt(reader),
    stopped: readNoticeProblems(reader),
    totalsDiffer: compareSummary(reader.db) !== 0,
    mended: readSummaryMended(reader, now),
    unpriced: at === null ? null : readModelsSince(reader, since).filter((model) => !hasPrice(model)),
    recost: pricesWaitForReprice(reader),
  };
}

/** What a failed look says about the file: SQLite's own codes, 5 busy, 6 locked, 26 no database at all. Null: no such error. */
export function troubleOf(error: unknown): Facts["reads"]["trouble"] {
  if (error instanceof NotAStoreError) return "not a store";
  const code = sqliteCode(error);
  if (code === null) return null;
  if (code === 26) return "not a store";
  return code === 5 || code === 6 ? "locked" : "damaged";
}

function storeFacts(dbPath: string, now: string): StoreFacts {
  const why = outOfReach(dbPath);
  if (why !== null) return { ...NO_STORE, trouble: "out of reach", why };
  try {
    // before the look: SQLite deletes the `-wal` beside a file of 0 bytes when it opens it
    if (attempt(() => goneStore(dbPath)) !== null) return { ...NO_STORE, trouble: "gone" };
    const found = lookAt(dbPath, (reader) => (reader === null ? NO_STORE : readStore(reader, now)));
    // a run met damaged pages that this look did not: only then is every page read
    const damaged = readFailure(dbPath)?.damaged === true && isDamaged(dbPath);
    return damaged ? { ...found, trouble: "damaged" } : found;
  } catch (error) {
    const trouble = troubleOf(error);
    if (trouble === null) throw error;
    return { ...NO_STORE, trouble };
  }
}

/** What `look` finds; null when it cannot. */
function attempt<T>(look: () => T): T | null {
  try {
    return look();
  } catch {
    return null;
  }
}

/** The copies beside the store, compared with it. Of a store that cannot be read no history is known: then every copy is its own. */
function copyFacts(
  dbPath: string,
  now: string,
  reads: Pick<Facts["reads"], "trouble" | "running">,
): Facts["copies"] {
  const store = attempt(() => storeContents(dbPath));
  const found = attempt(() => readCopies(dbPath, now).copies);
  const copies = found ?? [];
  const own = copies.filter((copy) => store === null || copy.hostId === store.hostId);
  const newestOf = (list: typeof copies): string | null =>
    list.find((copy) => Date.parse(copy.at) <= Date.parse(now))?.at ?? null;
  // the order is newest first, and a sort keeps it among equals
  const fullest = [...copies].sort((a, b) => b.requests - a.requests || b.snapshots - a.snapshots);
  // a history out of reach may be whole: no copy is offered in its place
  const lost = SHUT.includes(reads.trouble) && reads.trouble !== "out of reach";
  const usable = fullest.filter((copy) => copy.version <= SCHEMA_VERSION);
  const wanted = usable.filter((copy) => lost || (store !== null && isBetter(copy, store)));
  // every page of a copy is read only when it is about to be offered
  const broken: string[] = [];
  const best = wanted.find((copy) => {
    if (reads.running || !isDamaged(copy.path)) return true;
    broken.push(basename(copy.path));
    return false;
  });
  const failure = readFailure(dbPath);
  const weekly = own.filter((copy) => copy.kind === "weekly");
  const oldFormat = own.find(
    (copy) =>
      copy.kind === "schema" &&
      copy.version < TEXTS_FORMAT &&
      Date.parse(now) - Date.parse(copy.at) > 30 * DAY_MS &&
      weekly.some((later) => later.requests >= copy.requests && later.snapshots >= copy.snapshots),
  );
  return {
    folder: copyFolder(dbPath),
    oldFormat: oldFormat ?? null,
    closed: copyFolderIsLink(dbPath) ? "link" : found === null ? "unreadable" : null,
    stored: store,
    own: {
      count: own.length,
      bytes: own.reduce((sum, copy) => sum + copy.bytes, 0),
      newestAt: newestOf(own),
      weeklyAt: newestOf(own.filter((copy) => copy.kind === "weekly")),
    },
    foreign: fullest.find((copy) => !own.includes(copy)) ?? null,
    best: best ?? null,
    broken,
    newer: usable.length < copies.length,
    // it is no better, so what it has more of is limit readings, at the cost of requests
    poorer:
      store === null
        ? null
        : (usable.find((copy) => !isBetter(copy, store) && copy.snapshots > store.snapshots) ?? null),
    // `damage` is no failed copy: it is the finding of `reading`, or is over since the history was replaced
    failure: failure === null || failure.kind === "damage" ? null : failure.reason,
    emptied: existsSync(dbPath),
  };
}

/** The state of the history and its copies alone, for `meter restore`: the same look and the same choice as `meter doctor`. */
export function historyFacts(
  dbPath: string,
  now: string,
  running: boolean,
): Pick<Facts["reads"], "trouble" | "why"> & Pick<Facts, "copies"> {
  const { trouble, why } = storeFacts(dbPath, now);
  return { trouble, why, copies: copyFacts(dbPath, now, { trouble, running }) };
}

/**
 * The folder `CLAUDE_CONFIG_DIR` names when Meter reads another one and it matters: there are logs in it, or none in the one that
 * is read. Else null, also for a value that is no path.
 */
function elsewhere(config: Config, configDir: string | undefined, found: boolean): string | null {
  const dir = configDir?.trim().replace(/(?<=.)\/+$/, "") ?? "";
  if (!isAbsolute(dir) || canonicalPath(dir) === canonicalPath(config.claudeDir)) return null;
  return found && createClaudeCodeSource().discover(dir).length === 0 ? null : dir;
}

function logFacts(config: Config, configDir: string | undefined): Facts["logs"] {
  const dir = config.claudeDir;
  const enabled = config.sources.claudeCode.enabled;
  const closed: string[] = [];
  const files = enabled ? createClaudeCodeSource().discover(dir, (path) => closed.push(path)) : [];
  const projects = join(dir, "projects");
  // one chat is one file right in a project's folder; the deeper ones are its agents
  const chats = files.filter((file) => /^[^/]+\/[^/]+$/.test(relative(projects, file.path)));
  const last = files.reduce((a, file) => Math.max(a, file.mtime), 0);
  return {
    dir,
    enabled,
    chats: chats.filter((file) => file.path.startsWith(projects)).length,
    newestAt: files.length === 0 ? null : new Date(last).toISOString(),
    closed,
    elsewhere: enabled ? elsewhere(config, configDir, files.length > 0) : null,
  };
}

/** The first file of the installed copy that is not there: what it is started by, then what its marker lists. */
function missingFile(appDir: string): string | null {
  const listed = readMarker(appDir);
  if (listed === null) return null;
  return ["cli.js", ...listed].find((file) => !existsSync(join(appDir, file))) ?? null;
}

function installedVersion(appDir: string): string | null {
  if (readMarker(appDir) === null) return null;
  try {
    const { version } = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8")) as {
      version?: unknown;
    };
    return typeof version === "string" ? version : "unknown";
  } catch {
    return "unknown";
  }
}

/** Whether status.json, which the installed copy writes, says that the copy met a setting it does not know. */
function copyHeld(statusPath: string): boolean {
  try {
    const { unknownSettings } = JSON.parse(readFileSync(statusPath, "utf8")) as { unknownSettings?: unknown };
    return Array.isArray(unknownSettings) && unknownSettings.length > 0;
  } catch {
    return false;
  }
}

/** The Node named in the job's plist (its first program argument) when that file is not there; Homebrew removes the old one. */
function nodeGone(plist: string): string | null {
  let text: string;
  try {
    text = readFileSync(plist, "utf8");
  } catch {
    return null;
  }
  const named = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(text)?.[1];
  if (named === undefined) return null;
  const path = unescapeXml(named);
  return existsSync(path) ? null : path;
}

/** The same for the Node the installed menu bar file runs. */
function pluginNodeGone(plugin: string): string | null {
  try {
    const node = nodeOfPlugin(readFileSync(plugin, "utf8"));
    return node === null || existsSync(node) ? null : node;
  } catch {
    return null;
  }
}

/** How the job's last run ended, from what `launchctl print` says; null while it is running and before its first end. */
function lastExit(said: string | null): number | null {
  if (said === null || /^\s*state = running$/m.test(said)) return null;
  const code = /^\s*last exit code = (-?\d+)/m.exec(said)?.[1];
  return code === undefined ? null : Number(code);
}

/** The folder of the `meter` that was typed, when the terminal does not look into it; the link is not followed. */
export function offPath(startedAs: string | undefined, path: string | undefined): string | null {
  if (startedAs === undefined || !["meter", "corlecti-meter"].includes(basename(startedAs))) return null;
  const folder = dirname(startedAs);
  const looked = (path ?? "").split(delimiter).filter((dir) => dir !== "");
  return looked.some((dir) => canonicalPath(dir) === canonicalPath(folder)) ? null : folder;
}

/** Whether git answers; the stand-in of macOS is not started without the tools behind it (`git-tools.ts`). */
async function gitAnswers(deps: ResolvedDeps, path: string | undefined): Promise<boolean> {
  if (gitIsStub(path) && (await answers(deps, XCODE_SELECT, ["-p"])) === null) return false;
  return (await answers(deps, "git", ["--version"])) !== null;
}

async function answers(deps: ResolvedDeps, file: string, args: string[]): Promise<string | null> {
  try {
    return (await deps.exec(file, args)).stdout.trim();
  } catch {
    return null;
  }
}

async function swiftbarFacts(
  run: FactRun,
  home: string,
  deps: ResolvedDeps,
  applications: string[],
): Promise<Facts["swiftbar"]> {
  const ours = run.config.service.swiftbarPluginDir;
  const app = applications.some((dir) => existsSync(join(dir, "SwiftBar.app")));
  let folder: string | null | undefined;
  if (!run.dryRun) {
    const said = await answers(deps, DEFAULTS, ["read", "com.ameba.SwiftBar", "PluginDirectory"]);
    try {
      folder = said === null || said === "" ? null : resolvePath(said, home, "the SwiftBar plugin folder");
    } catch {
      folder = null;
    }
  }
  // -a: SwiftBar is an ancestor of what its menu starts, and pgrep leaves those out by itself
  const running = run.dryRun
    ? undefined
    : (await answers(deps, PGREP, ["-a", "-x", "-U", String(deps.uid), "SwiftBar"])) !== null;
  return {
    installed: app || typeof folder === "string",
    running,
    folder,
    ours,
    same: typeof folder === "string" && canonicalPath(folder) === canonicalPath(ours),
    file: existsSync(join(ours, PLUGIN_FILE)),
    nodeGone: pluginNodeGone(join(ours, PLUGIN_FILE)),
    blocked: typeof folder === "string" && blockedFolder(folder, home) !== null,
  };
}

export async function gatherFacts(run: FactRun, deps: ResolvedDeps, places: FactPlaces): Promise<Facts> {
  const { config, env, dryRun } = run;
  const now = nowIso(env);
  const home = env.HOME || homedir();
  const store = storeFacts(config.dbPath, now);
  const spooled = Object.values(readLast(spoolDir(config.dbPath))).map((reading) => reading?.at);
  const plist = join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
  const git = dryRun ? null : await gitAnswers(deps, env.PATH);
  const configPath = run.configPath ?? configPathOf({ env });
  const launchd = dryRun ? null : await answers(deps, LAUNCHCTL, ["print", `gui/${deps.uid}/${LABEL}`]);
  const reads: Facts["reads"] = {
    at: store.at,
    unread: store.unread,
    notUnderstood: store.notUnderstood,
    trouble: store.trouble,
    why: store.why,
    running: run.starting === true || lockState(config.lockDir, INSTANCE_LOCK) === "held",
    ...(store.totalsDiffer === undefined ? {} : { totalsDiffer: store.totalsDiffer }),
    ...(store.mended === undefined ? {} : { mended: store.mended }),
  };
  return {
    now,
    home,
    logs: logFacts(config, env.CLAUDE_CONFIG_DIR),
    config: { path: configPath, there: existsSync(configPath) },
    reads,
    copies: copyFacts(config.dbPath, now, reads),
    notices: {
      on: noticesOn(config),
      problem: noticeProblem(config, store.stopped),
      hooks: config.notify.sessionDone || config.notify.sessionAsks ? hooksState(config, env) : null,
    },
    dbPath: config.dbPath,
    intervalSeconds: config.service.intervalSeconds,
    program: {
      version: programVersion(),
      installed: installedVersion(config.appDir),
      missing: missingFile(config.appDir),
      held: config.unknownSettings === undefined && copyHeld(config.statusPath),
    },
    offPath: offPath(places.startedAs ?? process.argv[1], env.PATH),
    git,
    job: {
      file: existsSync(plist),
      nodeGone: nodeGone(plist),
      loaded: dryRun ? null : launchd !== null,
      exitCode: lastExit(launchd),
    },
    swiftbar: await swiftbarFacts(
      run,
      home,
      deps,
      places.applications ?? ["/Applications", join(home, "Applications")],
    ),
    statusLine: statusLineState(config, env),
    limits: {
      enabled: config.limits.enabled,
      newestAt: newest([store.readingAt, ...spooled]),
      sentTo: boardViews(config).flatMap((view) => (limitsOf(view).sent ? [view.name] : [])),
    },
    keepChats: readKeepChats(env, places.managedSettings),
    unpriced: store.unpriced,
    recost: store.recost,
    priceTable: pricingTable().version,
    targets: config.targets,
    oauthUsage: config.limits.oauthUsage,
    settings: { path: configPathOf({ path: run.configPath, env }), unknown: config.unknownSettings ?? [] },
  };
}
