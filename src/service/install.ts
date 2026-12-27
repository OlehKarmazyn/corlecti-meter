import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Config, ConfigError, configPathOf } from "../config/index.js";
import { readLateAfter } from "../config/schema.js";
import { storeKeyCommand } from "../secrets/index.js";
import { LAST_FILE, spoolDir } from "../statusline/spool.js";
import { INSTANCE_LOCK, lockPath } from "../store/lock.js";
import { copyApp, listFiles, refuseForeignApp } from "./app.js";
import type { ResolvedDeps } from "./deps.js";
import { LAUNCHCTL } from "./exec.js";
import { refuseSymlink } from "./guard.js";
import { buildNotifier, notifierMade } from "./notifier.js";
import { type InstallPlan, installPlan, planLines } from "./plan.js";
import { renderPlist } from "./plist.js";
import { renderPlugin } from "./plugin.js";

/** Where a service command writes (the command's `Io` fits). */
export interface Say {
  out(text: string): void;
  err(text: string): void;
}

export interface ServiceRun {
  config: Config;
  env: Record<string, string | undefined>;
  say: Say;
  dryRun: boolean;
}

/** The parts of an install a person may leave out in `meter setup`; the program's own folder is always written. */
export interface InstallParts {
  job: boolean;
  menuBar: boolean;
}

const ALL_PARTS: InstallParts = { job: true, menuBar: true };

/** The plan of this machine, computed the same way for `install` and `uninstall`: refuses (ConfigError, exit 2) before anything is touched. */
export function buildPlan(run: Pick<ServiceRun, "config" | "env">, deps: ResolvedDeps): InstallPlan {
  if (deps.uid === null) throw new ConfigError("this system has no user id; nothing was changed");
  return installPlan(run.config, run.env, {
    nodePath: deps.nodePath,
    uid: deps.uid,
    appFiles: listFiles(deps.distDir),
    configPath: configPathOf({ env: run.env }),
  });
}

/** How many times `install` runs `launchctl bootstrap` before it gives up. */
const BOOTSTRAP_ATTEMPTS = 3;

/** The service target `launchctl` addresses the job by. */
export const serviceTarget = (plan: InstallPlan): string => `gui/${plan.uid}/${plan.label}`;

/** The one command per target with a board that seats its Map key: the job cannot show a Keychain prompt, so a person does it once. */
export function keyLines(plan: InstallPlan): string[] {
  if (plan.keyAccounts.length === 0) return [];
  return [
    "Map key: the background job reads it from the login Keychain and cannot ask for it. Once per target, in Terminal:",
    ...plan.keyAccounts.map((account) => `  ${account}: ${storeKeyCommand(account)}`),
  ];
}

function readPluginSource(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new ConfigError(`no menu bar plugin at ${path}; nothing was changed`);
  }
}

function writeFileAt(path: string, text: string, mode: number): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { mode });
  chmodSync(path, mode);
}

// `meter install`: the plan (and every refusal) first, then the files, then the job. The job is loaded last, so a failure
// before it leaves nothing running that points at missing files, and a rerun is safe: bootout (best effort), then bootstrap.
export async function runInstall(
  /** `notifier: false` when this run of a setup has made the app already */
  run: ServiceRun & { parts?: InstallParts; notifier?: boolean },
  deps: ResolvedDeps,
): Promise<number> {
  const { say, dryRun, parts = ALL_PARTS } = run;
  const whole = buildPlan(run, deps);
  const left = [
    ...(parts.job ? [] : ["launchd plist", "logs"]),
    ...(parts.menuBar ? [] : ["menu bar plugin"]),
  ];
  const plan = { ...whole, entries: whole.entries.filter((entry) => !left.includes(entry.label)) };
  const plugin = renderPlugin(readPluginSource(deps.pluginSource), {
    node: plan.nodePath,
    cli: plan.cliPath,
    status: plan.statusPath,
    label: plan.label,
    staleAfterSeconds: readLateAfter(plan),
    logPath: plan.stderrPath,
    spool: join(spoolDir(plan.dbPath), LAST_FILE),
    lock: lockPath(plan.lockDir, INSTANCE_LOCK),
  });
  const plist = renderPlist({
    label: plan.label,
    nodePath: plan.nodePath,
    cliPath: plan.cliPath,
    tickSeconds: plan.tickSeconds,
    stdoutPath: plan.stdoutPath,
    stderrPath: plan.stderrPath,
  });
  if (parts.menuBar) refuseSymlink("the plugin file", plan.pluginPath);
  if (parts.job) refuseSymlink("the launchd plist", plan.plistPath);
  refuseForeignApp(plan.appDir);
  const bootout = ["bootout", serviceTarget(plan)];
  const bootstrap = ["bootstrap", `gui/${plan.uid}`, plan.plistPath];

  if (dryRun) {
    say.out("install (dry run): nothing is written and nothing is run\n");
    for (const line of planLines(plan, "would create")) say.out(`${line}\n`);
    if (!parts.job) return 0;
    say.out(`would run: ${LAUNCHCTL} ${bootout.join(" ")}\n`);
    say.out(`would run: ${LAUNCHCTL} ${bootstrap.join(" ")}\n`);
    say.out(`plist (${plan.plistPath}):\n${plist}`);
    for (const line of keyLines(plan)) say.out(`${line}\n`);
    return 0;
  }

  try {
    copyApp(deps.distDir, plan.appDir, plan.appFiles);
    if (parts.job) mkdirSync(plan.logDir, { recursive: true });
    if (parts.menuBar) writeFileAt(plan.pluginPath, plugin, 0o755);
    if (parts.job) writeFileAt(plan.plistPath, plist, 0o644);
  } catch (error) {
    say.err(`install: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  const made = run.notifier !== false && (await makeNotifier(say, deps, plan));
  const written = { ...plan, entries: plan.entries.filter((e) => made || e.label !== "notifier app") };
  for (const line of planLines(written, "created")) say.out(`${line}\n`);
  if (parts.job && !(await loadJob(run.say, deps, plan, bootout, bootstrap))) return 1;
  if (parts.job) for (const line of keyLines(plan)) say.out(`${line}\n`);
  if (parts.menuBar) {
    say.out(
      `Menu bar: its file is in ${plan.pluginDir}, the free app SwiftBar shows it from there. meter doctor says whether it does.\n`,
    );
  }
  say.out(
    "Next: meter dashboard --open shows the figures once the first read of the logs is done (about a minute)\n",
  );
  return 0;
}

/** The app of the notices. A Mac that cannot make it still has Meter: its notices then come through SwiftBar or macOS. */
async function makeNotifier(say: Say, deps: ResolvedDeps, plan: InstallPlan): Promise<boolean> {
  try {
    await buildNotifier(deps.exec, plan);
    return true;
  } catch (error) {
    const then = notifierMade(plan.appDir)
      ? "the app of the notices was not renewed, the one there stays"
      : "no app with Meter's icon was made, notices come through SwiftBar or macOS itself";
    say.err(`install: ${then}: ${error instanceof Error ? error.message : String(error)}\n`);
    return false;
  }
}

/** Unloads the job when it is loaded, then loads it; false when launchd did not take it. */
async function loadJob(
  say: Say,
  deps: ResolvedDeps,
  plan: InstallPlan,
  bootout: string[],
  bootstrap: string[],
): Promise<boolean> {
  try {
    await deps.exec(LAUNCHCTL, bootout);
  } catch {
    // not loaded yet: the normal case of a first install
  }
  // launchctl may return from bootout before the old job is fully gone; a bootstrap right after then fails with
  // "5: Input/output error". So a refused bootstrap is tried again, a second apart.
  for (let attempt = 1; ; attempt++) {
    try {
      await deps.exec(LAUNCHCTL, bootstrap);
      break;
    } catch (error) {
      if (attempt < BOOTSTRAP_ATTEMPTS) {
        await deps.wait(1000);
        continue;
      }
      say.err(
        `install: the files are in place but the job did not load after ${BOOTSTRAP_ATTEMPTS} attempts: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      return false;
    }
  }
  say.out(`loaded ${serviceTarget(plan)}\n`);
  return true;
}
