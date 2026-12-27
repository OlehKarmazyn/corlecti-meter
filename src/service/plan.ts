import { isAbsolute, join, relative, sep } from "node:path";
import { type Config, ConfigError } from "../config/index.js";
import { mapTargets } from "../config/schema.js";
import { canonicalPath, refuseBlockedFile, refuseBlockedPath } from "./guard.js";
import { notifierPath } from "./notifier.js";

// ONE plan of what `meter install` puts on the machine. `install` and `uninstall` both print it and `uninstall` reverses
// it, so the two cannot list different things. Pure: the caller supplies the node path, the user id, the file names of the
// build and the config file path; nothing here touches the disk (the guard only looks at it).

/** The launchd label of the job ("Sync now" kicks this one). */
export const LABEL = "com.corlecti.meter";

/** How often the job wakes to look whether a sync or a limits reading is due (never more seldom than the interval). */
export const TICK_SECONDS = 300;

/** File name of the plugin: SwiftBar takes the refresh interval (`1m`) from it. */
export const PLUGIN_FILE = "corlecti-meter.1m.sh";
/** The name SwiftBar gives that file, and the only one its `swiftbar://` addresses know up to 2.1.1: up to the first dot. */
export const PLUGIN_NAME = "corlecti-meter";

export interface PlanInput {
  /** the node binary the job runs, seen at install time (nvm puts it under the user's home) */
  nodePath: string;
  uid: number;
  /** every file of the build to copy, relative to its root with `/`; `package.json` is added here */
  appFiles: string[];
  /** the config file the job reads: the default path (the job takes no `--config`) */
  configPath: string;
}

/** One thing the plan puts on the machine: what it is, where, and a note ("12 files"). */
export interface PlanEntry {
  label: string;
  path: string;
  note: string | null;
}

export interface InstallPlan {
  home: string;
  label: string;
  uid: number;
  nodePath: string;
  intervalSeconds: number;
  /** launchd's StartInterval: `TICK_SECONDS`, or the interval when that is shorter */
  tickSeconds: number;
  appDir: string;
  /** relative to `appDir`, sorted, `package.json` included */
  appFiles: string[];
  cliPath: string;
  /** the app that shows the notices, inside `appDir` */
  notifierPath: string;
  plistPath: string;
  logDir: string;
  stdoutPath: string;
  stderrPath: string;
  pluginDir: string;
  pluginPath: string;
  dbPath: string;
  statusPath: string;
  lockDir: string;
  configPath: string;
  /** one Keychain item per Map publish target: the account is the target's name; a `file` target has no key */
  accounts: string[];
  /** the accounts whose target has a board: the only ones `install` tells the person to store a key for */
  keyAccounts: string[];
  entries: PlanEntry[];
}

/** Whether `inner` is `outer` or lies inside it (symlinks resolved, letter case ignored: macOS). */
function within(outer: string, inner: string): boolean {
  const rel = relative(canonicalPath(outer), canonicalPath(inner));
  // outside = `..` itself, a path that climbs (`../x`) or an absolute one; a child folder called `..x` is inside
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export function installPlan(
  config: Config,
  env: Record<string, string | undefined>,
  input: PlanInput,
): InstallPlan {
  const home = env.HOME?.trim() ?? "";
  if (!isAbsolute(home)) throw new ConfigError("HOME is not an absolute path; nothing was changed");
  if (!isAbsolute(input.nodePath)) {
    throw new ConfigError(
      `the node path "${input.nodePath}" is not absolute: a launchd job has no PATH to find it by; nothing was changed`,
    );
  }
  if (!input.appFiles.includes("cli.js")) {
    throw new ConfigError("the build has no cli.js to copy: run `npm run build` first; nothing was changed");
  }
  const appFiles = [...new Set([...input.appFiles, "package.json"])].sort();
  const appDir = config.appDir;
  const logDir = join(home, "Library", "Logs", "corlecti-meter");
  const plan: InstallPlan = {
    home,
    label: LABEL,
    uid: input.uid,
    nodePath: input.nodePath,
    intervalSeconds: config.service.intervalSeconds,
    tickSeconds: Math.min(TICK_SECONDS, config.service.intervalSeconds),
    appDir,
    appFiles,
    cliPath: join(appDir, "cli.js"),
    notifierPath: notifierPath(appDir),
    plistPath: join(home, "Library", "LaunchAgents", `${LABEL}.plist`),
    logDir,
    stdoutPath: join(logDir, "sync.out.log"),
    stderrPath: join(logDir, "sync.err.log"),
    pluginDir: config.service.swiftbarPluginDir,
    pluginPath: join(config.service.swiftbarPluginDir, PLUGIN_FILE),
    dbPath: config.dbPath,
    statusPath: config.statusPath,
    lockDir: config.lockDir,
    configPath: input.configPath,
    accounts: mapTargets(config).map((target) => target.name),
    keyAccounts: mapTargets(config)
      .filter((target) => target.boardId !== null)
      .map((target) => target.name),
    entries: [],
  };

  // everything the job or the plugin points at, and everything we write
  const blockedChecks: [string, string][] = [
    ["the node binary", plan.nodePath],
    ["appDir", plan.appDir],
    ["the logs folder", plan.logDir],
    ["the SwiftBar plugin folder", plan.pluginDir],
    ["dbPath", plan.dbPath],
    ["statusPath", plan.statusPath],
    ["lockDir", plan.lockDir],
    ["the config file", plan.configPath],
  ];
  for (const [label, path] of blockedChecks) refuseBlockedPath(label, path, home);
  // the two files: their folders are resolved, their own names are not (a link in their place is install's refusal and uninstall's
  // plain removal of the link, see `refuseBlockedFile`)
  for (const [label, path] of [
    ["the launchd plist", plan.plistPath],
    ["the plugin file", plan.pluginPath],
  ] as const) {
    refuseBlockedFile(label, path, home);
  }

  // appDir is the folder uninstall empties: it may not be, or hold, the data, the lock, the status file, the config or HOME
  for (const [label, path] of [
    ["dbPath", plan.dbPath],
    ["statusPath", plan.statusPath],
    ["lockDir", plan.lockDir],
    ["the config file", plan.configPath],
    ["the SwiftBar plugin folder", plan.pluginDir],
    ["the logs folder", plan.logDir],
    ["the launchd plist", plan.plistPath],
    ["HOME", home],
  ] as const) {
    if (within(plan.appDir, path)) {
      throw new ConfigError(
        `appDir ${plan.appDir} is or contains ${label} (${path}): install and uninstall would write and delete there; nothing was changed`,
      );
    }
  }

  plan.entries = [
    { label: "app copy", path: plan.appDir, note: `${appFiles.length} files, package.json included` },
    { label: "notifier app", path: plan.notifierPath, note: null },
    { label: "launchd plist", path: plan.plistPath, note: null },
    { label: "menu bar plugin", path: plan.pluginPath, note: null },
    { label: "logs", path: plan.logDir, note: null },
  ];
  return plan;
}

/** `<verb> <what>: <path> (<note>)` for every entry: install prints them with `would create`/`created`, uninstall with `would remove`/`removed`. */
export function planLines(plan: InstallPlan, verb: string): string[] {
  return plan.entries.map(
    (entry) => `${verb} ${entry.label}: ${entry.path}${entry.note === null ? "" : ` (${entry.note})`}`,
  );
}
