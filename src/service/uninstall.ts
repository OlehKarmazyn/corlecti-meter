import { existsSync, lstatSync, readdirSync, readFileSync, rmdirSync, rmSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { deleteKey } from "../secrets/index.js";
import { remoteRoot } from "../sources/remote/index.js";
import { spoolDir } from "../statusline/spool.js";
import { copyFiles, copyFolder, copyFolderIsLink, goneStore, storeContents } from "../store/backup.js";
import { sqliteCode, storeHosts } from "../store/index.js";
import { INSTANCE_LOCK, LockHeldError, withLock } from "../store/lock.js";
import { remoteHostId } from "../store/remotes.js";
import { APP_MARKER, isForeignApp, readMarker, removeApp, staysInside } from "./app.js";
import type { ResolvedDeps } from "./deps.js";
import { LAUNCHCTL } from "./exec.js";
import { uninstallHooks } from "./hooks.js";
import { buildPlan, type ServiceRun, serviceTarget } from "./install.js";
import { keptChatsLine } from "./keep-chats.js";
import { removeNotifier } from "./notifier.js";
import { type InstallPlan, planLines } from "./plan.js";
import { removeSpool, spoolFiles, uninstallStatusLine } from "./statusline.js";

/** The data of the store: the database and the two files SQLite keeps beside it (a stale `-wal` beside a new database is a hazard). */
function dataFiles(plan: InstallPlan): [string, string, string] {
  return [plan.dbPath, `${plan.dbPath}-wal`, `${plan.dbPath}-shm`];
}

/** What `--delete-data` takes, decided from what is on the disk; the dry run prints it and the real run does it. */
interface DataPlan {
  /** the database at `dbPath`: the meter's, somebody else's file (nothing at all goes then), or none */
  store: "ours" | "foreign" | "none";
  /** every file Meter made in `backups/`; none of a foreign store, and none behind a link */
  copies: string[];
  /** made from the store: `status.json` and the dashboard page, each recognised by its content */
  files: string[];
  /** the pulled logs of a remote, only when the store holds requests of that remote */
  remotes: string[];
  /** copies of a remote that stay, with the reason */
  kept: string[];
}

function holds(path: string, mark: RegExp): boolean {
  try {
    return lstatSync(path).isFile() && mark.test(readFileSync(path, "utf8").slice(0, 2000));
  } catch {
    return false;
  }
}

/** Something has this name, a link to nowhere too. */
function isThere(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

const isLink = (path: string): boolean =>
  lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;

/** Nothing is left of the database (0 bytes, or no table) and copies are beside it: it is ours, and it is gone. */
function isGone(dbPath: string): boolean {
  try {
    return goneStore(dbPath) !== null;
  } catch {
    return false;
  }
}

/** The copies of the history by name; a folder that is a link, or cannot be read, stands for itself. */
function copiesBeside(dbPath: string): string[] {
  const folder = copyFolder(dbPath);
  if (copyFolderIsLink(dbPath)) return [folder];
  try {
    return copyFiles(dbPath);
  } catch {
    return [folder];
  }
}

function dataPlan(run: ServiceRun, plan: InstallPlan): DataPlan {
  const hosts = storeHosts(plan.dbPath);
  if (hosts === null && existsSync(plan.dbPath) && !isGone(plan.dbPath))
    return { store: "foreign", copies: [], files: [], remotes: [], kept: [] };
  const copies = copiesBeside(plan.dbPath).filter((path) => path !== copyFolder(plan.dbPath));
  const page = join(dirname(plan.statusPath), "dashboard.html");
  const files: string[] = [];
  if (holds(plan.statusPath, /^\s*\{\s*"schema":\s*"corlecti-meter\/status@/)) files.push(plan.statusPath);
  if (holds(page, /^<!doctype html>[\s\S]*<title>Corlecti Meter<\/title>/i)) files.push(page);
  const remotes: string[] = [];
  const kept: string[] = [];
  for (const { label } of run.config.remotes) {
    const root = remoteRoot(dirname(plan.dbPath), label);
    if (!existsSync(root)) continue;
    if (isLink(root) || isLink(dirname(root))) kept.push(`${root}: a symbolic link; delete it by hand`);
    else if (!hosts?.includes(remoteHostId(label)))
      kept.push(`${root}: the store holds nothing of it; delete it by hand if a pull made it`);
    else remotes.push(root);
  }
  return { store: hosts === null ? "none" : "ours", copies, files, remotes, kept };
}

/**
 * What stays on the Mac after this uninstall besides the history itself, only what is there: the config and its backup, the
 * folders the figures were copied to, what `meter restore` left, and without `--delete-data` everything that was made
 * from the history. `going`: what a dry run of `--delete-data` has just said would go.
 */
function leftBehind(
  run: ServiceRun & { deleteData: boolean },
  plan: InstallPlan,
  going: string[] = [],
): string[] {
  // a dry run of `--delete-data` has said that these go; after a real one, the ones still there have stayed
  const [, ...beside] = dataFiles(plan);
  const spool = spoolDir(plan.dbPath);
  const derived = [
    ...beside,
    plan.statusPath,
    join(dirname(plan.statusPath), "dashboard.html"),
    // an empty folder is named too
    ...(spoolFiles(spool).length === 0 ? [spool] : spoolFiles(spool).map((name) => join(spool, name))),
    // with `--delete-data` a copy that stays was named with its reason
    ...(run.deleteData ? [] : run.config.remotes.map(({ label }) => remoteRoot(dirname(plan.dbPath), label))),
  ];
  return [
    ...(run.deleteData && run.dryRun ? [] : derived),
    ...copiesBeside(plan.dbPath).filter((path) => !going.includes(path)),
    ...putAside(plan.dbPath),
    plan.configPath,
    `${plan.configPath}.bak`,
    ...run.config.targets.flatMap((target) => (target.dir === null ? [] : [target.dir])),
  ].filter(isThere);
}

/** The names `meter restore` gives: the old files, and a copy that was cut off. */
function putAside(dbPath: string): string[] {
  const dir = dirname(dbPath);
  const rest = /^\.(?:new|old-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z(?:-wal|-shm|-new)?)$/;
  const name = basename(dbPath);
  try {
    return readdirSync(dir)
      .filter((file) => file.startsWith(name) && rest.test(file.slice(name.length)))
      .sort()
      .map((file) => join(dir, file));
  } catch {
    return [];
  }
}

/** Removes the copies' folder when Meter's files were all it held. */
function removeEmpty(folder: string): void {
  if (isThere(folder) && readdirSync(folder).length === 0) rmdirSync(folder);
}

/** Removes what a pull writes into a remote's copy (`projects/`, `history.jsonl`), then the folders that are empty. */
function removeRemoteCopy(root: string): void {
  rmSync(join(root, "projects"), { recursive: true, force: true });
  rmSync(join(root, "history.jsonl"), { force: true });
  for (const dir of [root, dirname(root)]) if (readdirSync(dir).length === 0) rmdirSync(dir);
}

/** Why the file at `dbPath` stays: another program's, or a store that SQLite cannot read. */
function notAStore(path: string): string {
  let readable: boolean;
  try {
    readable = storeContents(path) === null;
  } catch (error) {
    readable = sqliteCode(error) === 26; // no database at all
  }
  return `data: ${path} (${readable ? "" : "damaged, or "}not a meter store)`;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const NOT_THERE = "not there";
const NOTHING = "nothing is installed: no program, no background job, no menu bar file and no log of meter\n";

/** Removes the file, or the link itself when it is one: a link is never followed, what it points at is not install's. */
function removeFile(path: string): "removed" | "removed only the symbolic link of" | typeof NOT_THERE {
  let linked: boolean;
  try {
    linked = lstatSync(path).isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return NOT_THERE;
    throw error;
  }
  if (linked) {
    unlinkSync(path);
    return "removed only the symbolic link of";
  }
  rmSync(path);
  return "removed";
}

// `meter uninstall`: reverses exactly what `install` put on the machine (the same plan) and nothing else. It never touches
// the board or the config file; the database and the copies of it go only with `--delete-data`, and with them what
// was derived from it or copied beside it: the status file, the dashboard page and the pulled logs of the config's remotes.
export async function runUninstall(
  run: ServiceRun & { deleteData: boolean },
  deps: ResolvedDeps,
): Promise<number> {
  const { say, dryRun, deleteData } = run;
  const plan = buildPlan(run, deps);

  const foreign = isForeignApp(plan.appDir);
  const foreignNote = `app copy: ${plan.appDir} (no install marker: meter did not install it)`;

  // the hooks and the status line go first, while the files they run are still there (and their lines never start
  // `would remove`); the hooks before the status line, whose step removes the copy of the settings
  const statusLine = { config: run.config, env: run.env, say, dryRun, configPath: plan.configPath };

  if (dryRun) {
    say.out("uninstall (dry run): nothing is removed and nothing is run\n");
    await uninstallHooks(statusLine);
    await uninstallStatusLine(statusLine);
    say.out(keptChatsLine(run.env, "would keep") ?? "");
    say.out(`would run: ${LAUNCHCTL} bootout ${serviceTarget(plan)}\n`);
    const there = plan.entries.filter(
      (entry) =>
        isThere(entry.path) && !(foreign && (entry.label === "app copy" || entry.label === "notifier app")),
    );
    if (foreign) say.out(`would keep ${foreignNote}\n`);
    for (const line of planLines({ ...plan, entries: there }, "would remove")) say.out(`${line}\n`);
    if (there.length === 0) say.out(NOTHING);
    for (const account of plan.accounts)
      say.out(`would remove the Keychain item of target ${account}, if there is one\n`);
    const spool = deleteData ? removeSpool(run.config, true) : null;
    if (spool !== null) say.out(`would remove spool: ${spool} (limits-*.jsonl files and last.json)\n`);
    const data = deleteData ? dataPlan(run, plan) : null;
    if (data !== null) {
      for (const path of data.copies) say.out(`would remove history copy: ${path}\n`);
      for (const path of [...data.files, ...data.remotes]) say.out(`would remove copy: ${path}\n`);
      for (const line of data.kept) say.out(`would keep copy: ${line}\n`);
      if (data.store === "foreign") say.out(`would keep ${notAStore(plan.dbPath)}\n`);
      else for (const path of dataFiles(plan).filter(isThere)) say.out(`would remove data: ${path}\n`);
    } else if (isThere(plan.dbPath))
      say.out(`would keep data: ${plan.dbPath} (add --delete-data to remove the history)\n`);
    for (const path of leftBehind(run, plan, data?.copies)) say.out(`would keep: ${path}\n`);
    return 0;
  }

  const hooksCode = await uninstallHooks(statusLine);
  let code = (await uninstallStatusLine(statusLine)) || hooksCode;
  say.out(keptChatsLine(run.env, "kept") ?? "");
  let found = false;
  try {
    await deps.exec(LAUNCHCTL, ["bootout", serviceTarget(plan)]);
    found = true;
    say.out(`stopped the background job: ${serviceTarget(plan)}\n`);
  } catch {
    // not loaded: nothing to stop
  }
  /** A thing that is not there is not named. */
  const attempt = (label: string, path: string, act: () => string): void => {
    try {
      const done = act();
      if (done === NOT_THERE) return;
      found = true;
      say.out(`${done} ${label}: ${path}\n`);
    } catch (error) {
      found = true;
      say.err(`uninstall: ${label} ${path}: ${message(error)}\n`);
      code = 1;
    }
  };
  attempt("launchd plist", plan.plistPath, () => removeFile(plan.plistPath));
  attempt("menu bar plugin", plan.pluginPath, () => removeFile(plan.pluginPath));
  if (foreign) {
    // somebody's folder: not one file of it is install's to delete
    say.out(`kept ${foreignNote}\n`);
  } else {
    // a folder of files macOS compiled, so the marker does not list them: it goes whole, before the app copy
    attempt("notifier app", plan.notifierPath, () => (removeNotifier(plan.appDir) ? "removed" : NOT_THERE));
    attempt("app copy", plan.appDir, () => {
      // what the marker lists, and the marker itself last: the copy may be of another version, with files this build does not have
      const written = (readMarker(plan.appDir) ?? []).filter(staysInside);
      const result = removeApp(plan.appDir, [...written, APP_MARKER]);
      for (const path of result.kept) say.out(`kept ${plan.appDir}/${path}: meter did not install it\n`);
      return result.removed === 0 ? NOT_THERE : "removed";
    });
  }
  attempt("logs", plan.logDir, () => {
    const there = isThere(plan.logDir);
    const result = removeApp(plan.logDir, ["sync.out.log", "sync.err.log"]);
    for (const path of result.kept) say.out(`kept ${plan.logDir}/${path}: meter did not install it\n`);
    // the folder alone, before the job's first run, is install's too
    return result.removed > 0 || (there && !isThere(plan.logDir)) ? "removed" : NOT_THERE;
  });
  if (!found) say.out(NOTHING);

  for (const account of plan.accounts) {
    try {
      const gone = await deleteKey({ account, env: run.env, exec: deps.exec });
      say.out(
        gone
          ? `removed the Keychain item of target ${account}\n`
          : `no Keychain item for target ${account}\n`,
      );
    } catch (error) {
      say.err(`uninstall: the Keychain item of target ${account}: ${message(error)}\n`);
      code = 1;
    }
  }

  if (deleteData) {
    try {
      const spool = removeSpool(run.config, false);
      if (spool !== null) say.out(`removed spool: ${spool}\n`);
    } catch (error) {
      say.err(`uninstall: spool: ${message(error)}\n`);
      code = 1;
    }
  }
  if (!deleteData) {
    if (isThere(plan.dbPath))
      say.out(`kept data: ${plan.dbPath} (add --delete-data to remove the history)\n`);
    for (const path of leftBehind(run, plan)) say.out(`kept: ${path}\n`);
    return code;
  }
  const data = dataPlan(run, plan);
  if (data.store === "foreign") {
    say.err(`uninstall: kept ${notAStore(plan.dbPath)}\n`);
    for (const path of leftBehind(run, plan)) say.out(`kept: ${path}\n`);
    return 1;
  }
  let removed: string = NOT_THERE;
  try {
    // a sync that is running holds the lock: deleting under it would pull the store away from it
    await withLock(
      INSTANCE_LOCK,
      () => {
        for (const path of data.files) attempt("copy", path, () => removeFile(path));
        for (const root of data.remotes) {
          attempt("copy", root, () => {
            removeRemoteCopy(root);
            return existsSync(root) ? "removed the pulled logs of" : "removed";
          });
        }
        for (const line of data.kept) say.out(`kept copy: ${line}\n`);
        // before the database: a run cut off between the two must not leave copies of a history that is gone
        for (const path of data.copies) attempt("history copy", path, () => removeFile(path));
        if (data.copies.length > 0) removeEmpty(copyFolder(plan.dbPath));
        const [database, ...beside] = dataFiles(plan);
        removed = removeFile(database);
        for (const path of beside) rmSync(path, { force: true });
      },
      { dir: plan.lockDir },
    );
    if (removed !== NOT_THERE) say.out(`${removed} data: ${plan.dbPath}\n`);
  } catch (error) {
    if (error instanceof LockHeldError) {
      say.err(`uninstall: kept ${plan.dbPath}: another meter run is in progress\n`);
    } else say.err(`uninstall: data ${plan.dbPath}: ${message(error)}\n`);
    code = 1;
  }
  for (const path of leftBehind(run, plan)) say.out(`kept: ${path}\n`);
  return code;
}
