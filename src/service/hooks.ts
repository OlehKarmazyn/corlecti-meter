import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type Config, ConfigError, configPathOf } from "../config/index.js";
import { guarded, parseOurCommand, shellQuote, words } from "../statusline/command.js";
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
  writeText,
} from "./claude-settings.js";
import type { Say } from "./install.js";
import { addElement, removePart, setAt } from "./json-key.js";

// `meter hooks install|uninstall` and the hooks step of `meter uninstall`. They change OUR OWN elements of `hooks` in Claude
// Code's user settings and no other byte: one hook at the end of each of three events. A hook is meter's when its command is,
// character for character, the text meter makes (`hookCommand`), wherever in its list it stands. The same files are refused
// as for the status line (a link, a git work tree), with the piece to merge in by hand.

/** The entry's file name in the app copy. */
export const HOOK_FILE = "hook.js";

/** When Claude Code runs our command; of its notifications only the ones that ask the person something. */
const EVENTS: { event: string; matcher?: string }[] = [
  { event: "Stop" },
  { event: "StopFailure" },
  { event: "Notification", matcher: "permission_prompt|elicitation_dialog|elicitation_url_dialog" },
];

export interface HooksRun {
  config: Config;
  env: Record<string, string | undefined>;
  say: Say;
  dryRun: boolean;
  /** the node binary the hooks run (absolute) */
  nodePath: string;
  /** the config file of this run; the command names it only when it is not the default one */
  configPath: string;
  /** an earlier step of this run has taken the copy of the settings: it stays */
  keepCopy?: boolean;
}

/** The parts of our command that vary. */
export interface HookParts {
  nodePath: string;
  /** null: the default config file */
  configPath: string | null;
}

/** `'<node>' '<appDir>/hook.js'`, plus ` --config '<path>'`, run only where both files are. */
export function hookCommand(appDir: string, { nodePath, configPath }: HookParts): string {
  const entry = join(appDir, HOOK_FILE);
  const run = [shellQuote(nodePath), shellQuote(entry)];
  if (configPath !== null) run.push("--config", shellQuote(configPath));
  return guarded(nodePath, entry, run.join(" "));
}

/** The parts of `command` when it is ours for this `appDir`, else null: a command edited by hand is not ours any more. */
export function parseOurHook(command: string, appDir: string): HookParts | null {
  const head = `[ -f ${shellQuote(join(appDir, HOOK_FILE))} ]; then `;
  const at = command.indexOf(head);
  if (at === -1) return null;
  const inner = words(command.slice(at + head.length, -"; fi".length));
  if (inner === null) return null;
  const parts = { nodePath: inner[0] ?? "", configPath: inner[3] ?? null };
  return hookCommand(appDir, parts) === command ? parts : null;
}

const entryOf = (command: string, matcher: string | undefined): Json => ({
  ...(matcher === undefined ? {} : { matcher }),
  hooks: [{ type: "command", command, async: true }],
});

/** One of our hooks in a parsed settings file, and where it is. */
interface Ours extends HookParts {
  event: string;
  group: number;
  hook: number;
  command: string;
}

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function oursIn(parsed: Json, appDir: string): Ours[] {
  if (!isObject(parsed.hooks)) return [];
  return Object.entries(parsed.hooks).flatMap(([event, groups]) =>
    listOf(groups).flatMap((entry, group) =>
      listOf(isObject(entry) ? entry.hooks : undefined).flatMap((item, hook) => {
        if (!isObject(item) || typeof item.command !== "string") return [];
        const parts = parseOurHook(item.command, appDir);
        return parts === null ? [] : [{ ...parts, event, group, hook, command: item.command }];
      }),
    ),
  );
}

const parse = (raw: string): Json => JSON.parse(raw) as Json;

/** `raw` with our hook at each of the three events: added at the end where there is none, else its command put right. */
function withOurs(raw: string, appDir: string, command: string): string {
  let text = raw;
  for (const { event, matcher } of EVENTS) {
    const mine = oursIn(parse(text), appDir).filter((found) => found.event === event);
    if (mine.length === 0) text = addElement(text, ["hooks", event], entryOf(command, matcher));
    for (const at of mine) {
      if (at.command !== command)
        text = setAt(text, ["hooks", event, at.group, "hooks", at.hook, "command"], command);
    }
  }
  return text;
}

/** `raw` without our hooks, and without the group, the list and the `hooks` that held nothing else. */
function withoutOurs(raw: string, appDir: string): string {
  let text = raw;
  // from the last to the first: a removal leaves the places before it as they were
  for (const { event, group, hook } of oursIn(parse(raw), appDir).reverse()) {
    const groups = listOf((parse(text).hooks as Json)[event]);
    if (listOf((groups[group] as Json).hooks).length > 1) {
      text = removePart(text, ["hooks", event, group, "hooks", hook]);
      continue;
    }
    text = removePart(text, ["hooks", event, group]);
    if (groups.length > 1) continue;
    text = removePart(text, ["hooks", event]);
    if (Object.keys(parse(text).hooks as Json).length === 0) text = removePart(text, ["hooks"]);
  }
  return text;
}

/** Why this file's `hooks` cannot take ours; null: they can. */
function otherShape({ parsed, path }: Settings): string | null {
  const { hooks } = parsed;
  if (hooks === undefined) return null;
  if (!isObject(hooks)) return `"hooks" of ${path} is not an object`;
  const event = EVENTS.find(({ event }) => hooks[event] !== undefined && !Array.isArray(hooks[event]));
  return event === undefined ? null : `hooks.${event.event} of ${path} is not a list`;
}

/** What a by-hand install merges into settings.json. */
function snippet(command: string): string {
  const hooks = Object.fromEntries(EVENTS.map(({ event, matcher }) => [event, [entryOf(command, matcher)]]));
  return `${JSON.stringify({ hooks }, null, 2)}\n`;
}

/** What an install does to the settings file, decided from the files as they are now; nothing is written. */
type Install =
  | { kind: "refused"; path: string; why: string; snippet: string }
  | {
      kind: "write";
      path: string;
      settings: Settings;
      command: string;
      /** the whole file after the install */
      next: string;
      /** meter has no hook here yet: the copy of the file is taken now, and a later repair leaves it */
      fresh: boolean;
    };

type Planned = Pick<HooksRun, "config" | "env" | "nodePath" | "configPath">;

function planInstall({ config, env, nodePath, configPath }: Planned): Install {
  if (!isAbsolute(nodePath)) {
    throw new ConfigError(`the node path "${nodePath}" is not absolute; nothing was changed`);
  }
  const path = settingsPathOf(env);
  const command = hookCommand(config.appDir, {
    nodePath,
    configPath: configPath === configPathOf({ env }) ? null : configPath,
  });
  try {
    if (!existsSync(dirname(path))) {
      throw new Refusal(`${dirname(path)} is not there: Claude Code has not run as this user`);
    }
    const settings = readSettings(path);
    refuseUnsafe(settings, "hooks");
    const shape = otherShape(settings);
    if (shape !== null) throw new Refusal(shape);
    let next: string;
    try {
      next = withOurs(settings.raw ?? "{}", config.appDir, command);
    } catch (error) {
      throw new Refusal(`${path}: ${(error as Error).message}`);
    }
    if (settings.raw === null) next = `${next}\n`;
    const fresh = oursIn(settings.parsed, config.appDir).length === 0;
    return { kind: "write", path, settings, command, next, fresh };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { kind: "refused", path, why: error.message, snippet: snippet(command) };
  }
}

/** One line per event an install changes, as a dry run says it. */
function changeLines(plan: Extract<Install, { kind: "write" }>, appDir: string): string[] {
  const ours = oursIn(plan.settings.parsed, appDir);
  return EVENTS.flatMap(({ event, matcher }) => {
    const mine = ours.filter((found) => found.event === event);
    if (mine.length === 0) return [`would add ${event}: ${JSON.stringify(entryOf(plan.command, matcher))}`];
    if (mine.every((found) => found.command === plan.command)) return [];
    return [`would repair ${event}: ${JSON.stringify(plan.command)}`];
  });
}

export interface HooksPreview {
  path: string;
  /** false: our hooks are there already, as install would write them */
  changes: boolean;
  /** why meter does not write the file, and what to merge into it by hand; null: it may */
  refused: { why: string; snippet: string } | null;
}

/** What `meter setup` says before it asks: the same decision as the install, the app copy not needed yet. */
export function previewHooks(run: Planned): HooksPreview {
  const plan = planInstall(run);
  if (plan.kind === "refused") {
    const { path, why, snippet: piece } = plan;
    return { path, changes: false, refused: { why, snippet: piece.trimEnd() } };
  }
  return { path: plan.path, changes: plan.next !== plan.settings.raw, refused: null };
}

async function locked(config: Config, fn: () => void): Promise<void> {
  await withLock(INSTANCE_LOCK, fn, { dir: config.lockDir });
}

export async function runHooksInstall(run: HooksRun): Promise<number> {
  const { config, say } = run;
  const plan = planInstall(run);
  const entry = join(config.appDir, HOOK_FILE);
  if (!run.dryRun && !existsSync(entry)) {
    throw new ConfigError(
      `hooks install: ${entry} is not there: run \`meter install\` first; nothing was changed`,
    );
  }
  const { path } = plan;
  if (plan.kind === "refused") {
    say.err(`hooks install: ${plan.why}; nothing was changed. Merge this into ${path} by hand:\n`);
    say.out(plan.snippet);
    return 2;
  }
  const { settings, next } = plan;
  const fresh = plan.fresh && run.keepCopy !== true;
  if (run.dryRun) {
    say.out("hooks install (dry run): nothing is written\n");
    say.out(`settings: ${path}\n`);
    for (const line of changeLines(plan, config.appDir)) say.out(`${line}\n`);
  }
  if (next === settings.raw) {
    say.out(`hooks already installed: ${path}\n`);
    return 0;
  }
  if (run.dryRun) return 0;
  try {
    // a copy from before the status line stays: it is the file from before meter
    const backup = fresh && copyFromBefore(settings, config.appDir, LEFT_AT_UNINSTALL) === null;
    await locked(config, () => writeText(settings, next, { backup }));
  } catch (error) {
    if (!(error instanceof LockHeldError)) throw error;
    say.err("hooks install: another meter run is in progress; try again when it ends. Nothing was changed\n");
    return 1;
  }
  const copy = fresh && settings.raw !== null ? ` (backup: ${backupOf(path)})` : "";
  say.out(`command: ${plan.command}\n`);
  say.out(`installed hooks: ${path}${copy}\n`);
  return 0;
}

/** What uninstall does with the hooks. */
type Removal =
  | { kind: "none" }
  | { kind: "keep"; path: string; why: string; refused: boolean }
  | {
      kind: "take";
      path: string;
      settings: Settings;
      /** the whole file after the removal; null: install made the file, and it goes */
      next: string | null;
      events: string[];
      /** a command that names our entry and is not ours stays */
      byHand: boolean;
    };

/** Every `command` anywhere in the file. */
function commandsIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(commandsIn);
  if (!isObject(value)) return [];
  return Object.entries(value).flatMap(([key, inner]) =>
    key === "command" && typeof inner === "string" ? [inner] : commandsIn(inner),
  );
}

/** Some command names our entry and is not as meter writes it. */
function namedByHand(parsed: Json, appDir: string): boolean {
  const entry = join(appDir, HOOK_FILE);
  const names = [entry, shellQuote(entry).slice(1, -1)];
  return commandsIn(parsed).some(
    (command) => names.some((name) => command.includes(name)) && parseOurHook(command, appDir) === null,
  );
}

const NOT_OURS = "a command that names hook.js is not as meter writes it";

const isOurLine = (line: unknown, appDir: string): boolean =>
  isObject(line) && typeof line.command === "string" && parseOurCommand(line.command, appDir) !== null;

const holdsOurs = (parsed: Json, appDir: string): boolean =>
  oursIn(parsed, appDir).length > 0 || isOurLine(parsed.statusLine, appDir);

/**
 * What the file says besides meter's parts: without our hooks, what is left empty under `hooks`, and our status line, whose
 * place the line it wraps takes.
 */
function personsPart(raw: string, appDir: string): Json {
  const { hooks, statusLine, ...rest } = parse(withoutOurs(raw, appDir));
  const events = isObject(hooks)
    ? Object.fromEntries(Object.entries(hooks).filter(([, list]) => !isDeepStrictEqual(list, [])))
    : hooks;
  let line = statusLine;
  if (isObject(statusLine) && typeof statusLine.command === "string") {
    const ours = parseOurCommand(statusLine.command, appDir);
    if (ours !== null) line = ours.chain === null ? undefined : { ...statusLine, command: ours.chain };
  }
  return {
    ...rest,
    ...(events === undefined || isDeepStrictEqual(events, {}) ? {} : { hooks: events }),
    ...(line === undefined ? {} : { statusLine: line }),
  };
}

/**
 * The copy beside the settings file while it is the file from before meter: it holds no part of meter's, and the file differs
 * from it by meter's parts alone. Null otherwise. `alsoOurs`: keys that do not count as a difference.
 */
export function copyFromBefore(
  { path, raw }: Settings,
  appDir: string,
  alsoOurs: readonly string[] = [],
): string | null {
  if (raw === null) return null;
  try {
    const copy = readFileSync(backupOf(path), "utf8");
    if (holdsOurs(parse(copy), appDir)) return null;
    const rest = (text: string): Json => {
      const part = personsPart(text, appDir);
      for (const key of alsoOurs) delete part[key];
      return part;
    };
    return isDeepStrictEqual(rest(raw), rest(copy)) ? copy : null;
  } catch {
    return null;
  }
}

/** The keys meter may have written that stay at an uninstall: a copy without them is still the one from before. */
export const LEFT_AT_UNINSTALL = ["cleanupPeriodDays"] as const;

/**
 * The copy from before the install, when nothing but the install changed the file since: it holds what a removal cannot
 * bring back, an empty `hooks` or list of the person's own. Null otherwise.
 */
function copyBefore({ path, raw }: Settings, appDir: string, command: string): string | null {
  try {
    const copy = readFileSync(backupOf(path), "utf8");
    if (oursIn(parse(copy), appDir).length > 0) return null;
    return withOurs(copy, appDir, command) === raw ? copy : null;
  } catch {
    return null;
  }
}

/** The decision of uninstall, from the file as it is now; writes nothing. */
function planRemoval(config: Config, env: Record<string, string | undefined>): Removal {
  const path = settingsPathOf(env);
  let settings: Settings;
  try {
    settings = readSettings(path);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { kind: "keep", path, why: error.message, refused: false };
  }
  const ours = oursIn(settings.parsed, config.appDir);
  const byHand = namedByHand(settings.parsed, config.appDir);
  const [first] = ours;
  const raw = settings.raw;
  if (first === undefined || raw === null) {
    return byHand ? { kind: "keep", path, why: NOT_OURS, refused: false } : { kind: "none" };
  }
  try {
    refuseUnsafe(settings, "hooks");
    let next: string | null = copyBefore(settings, config.appDir, first.command);
    // while our status line stays, its uninstall is the one that may put the copy back
    if (next === null && !isOurLine(settings.parsed.statusLine, config.appDir))
      next = copyFromBefore(settings, config.appDir);
    if (next === null) {
      next = withoutOurs(raw, config.appDir);
      // nothing is left and there is no copy of an earlier file: install made this one
      if (Object.keys(parse(next)).length === 0 && !existsSync(backupOf(path))) next = null;
    }
    const events = [...new Set(ours.map((found) => found.event))];
    return { kind: "take", path, settings, next, events, byHand };
  } catch (error) {
    return { kind: "keep", path, why: (error as Error).message, refused: true };
  }
}

type Uninstall = Omit<HooksRun, "nodePath" | "configPath">;

/**
 * Whether the status line's uninstall, which comes later, needs the copy: its line is in these settings and the copy is from
 * before meter wrote anything here. It tells an empty file of the person's own from one that install made.
 */
function statusLineNeedsCopy({ path, parsed }: Settings, appDir: string): boolean {
  if (!isOurLine(parsed.statusLine, appDir)) return false;
  try {
    return !holdsOurs(parse(readFileSync(backupOf(path), "utf8")), appDir);
  } catch {
    return false;
  }
}

/** The same for the hooks, when the status line goes first. */
export function hooksNeedCopy({ path, parsed }: Settings, appDir: string): boolean {
  if (oursIn(parsed, appDir).length === 0) return false;
  try {
    return !holdsOurs(parse(readFileSync(backupOf(path), "utf8")), appDir);
  } catch {
    return false;
  }
}

/** Takes ours out, and the copy of the settings with it, unless the status line still needs it. */
async function take(config: Config, plan: Extract<Removal, { kind: "take" }>): Promise<void> {
  await locked(config, () => {
    if (plan.next === null) rmSync(plan.path);
    else writeText(plan.settings, plan.next, { backup: false });
  });
  if (!statusLineNeedsCopy(plan.settings, config.appDir)) rmSync(backupOf(plan.path), { force: true });
}

export async function runHooksUninstall(run: Uninstall): Promise<number> {
  const { config, say } = run;
  const plan = planRemoval(config, run.env);
  if (plan.kind === "none") {
    say.out(`hooks: not installed (${settingsPathOf(run.env)})\n`);
    return 0;
  }
  if (plan.kind === "keep") {
    const line = `hooks uninstall: kept ${plan.path}: ${plan.why}; nothing was changed\n`;
    if (plan.refused) say.err(line);
    else say.out(line);
    return plan.refused ? 2 : 0;
  }
  if (run.dryRun) {
    say.out("hooks uninstall (dry run): nothing is written\n");
    say.out(`settings: ${plan.path}\n`);
    say.out(`would take out the hooks of ${plan.events.join(", ")}\n`);
    return 0;
  }
  try {
    await take(config, plan);
  } catch (error) {
    if (!(error instanceof LockHeldError)) throw error;
    say.err(
      "hooks uninstall: another meter run is in progress; try again when it ends. Nothing was changed\n",
    );
    return 1;
  }
  if (plan.byHand) say.out(`kept in ${plan.path}: ${NOT_OURS}\n`);
  say.out(`took out hooks: ${plan.path}\n`);
  return 0;
}

/**
 * The step of `meter uninstall`, run before the app copy goes and before the status line's step, which removes the copy of
 * the settings. Prints nothing when meter has no hook here; returns 1 when the hooks could not be taken out.
 */
export async function uninstallHooks(run: Uninstall): Promise<number> {
  const { config, say } = run;
  try {
    const plan = planRemoval(config, run.env);
    if (plan.kind === "none") return 0;
    if (plan.kind === "keep") {
      const line = `${run.dryRun ? "would keep" : "kept"} hooks: ${plan.path} (${plan.why})\n`;
      if (plan.refused && !run.dryRun) say.err(`uninstall: ${line}`);
      else say.out(line);
      return plan.refused && !run.dryRun ? 1 : 0;
    }
    if (plan.byHand) say.out(`${run.dryRun ? "would keep" : "kept"} in ${plan.path}: ${NOT_OURS}\n`);
    if (!run.dryRun) await take(config, plan);
    say.out(`${run.dryRun ? "would take" : "took"} out hooks: ${plan.path}\n`);
    return 0;
  } catch (error) {
    say.err(`uninstall: hooks: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

/**
 * `installed`, `not installed`, `by hand` (a command names our hook.js and is not ours), `switched off`
 * (`disableAllHooks`), or what is gone. Reads, never writes.
 */
export function hooksState(config: Config, env: Record<string, string | undefined>): string {
  let parsed: Json;
  try {
    parsed = readSettings(settingsPathOf(env)).parsed;
  } catch {
    return "not installed";
  }
  const ours = oursIn(parsed, config.appDir);
  const byHand = namedByHand(parsed, config.appDir);
  if (ours.length === 0 && !byHand) return "not installed";
  if (parsed.disableAllHooks === true) return "switched off";
  if (byHand) return "by hand";
  const gone = ours.find((found) => !existsSync(found.nodePath));
  if (gone !== undefined) return `node ${gone.nodePath} is gone: run meter hooks install`;
  const entry = join(config.appDir, HOOK_FILE);
  if (!existsSync(entry)) return `${entry} is gone`;
  const missing = EVENTS.filter(({ event }) => !ours.some((found) => found.event === event));
  if (missing.length === 0) return "installed";
  return `the hook of ${missing.map(({ event }) => event).join(", ")} is gone: run meter hooks install`;
}
