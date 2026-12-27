import { homedir } from "node:os";
import { type Config, ConfigError, configPathOf } from "../config/index.js";
import { defaultConfig } from "../config/schema.js";
import { changeConfigFile, changeTargetProjects } from "../config/write.js";
import type { PeriodObject } from "../contract/period.js";
import { mapUrlOf, type StatusProject, type StatusTarget } from "../contract/status.js";
import { nowIso } from "../rollup/clock.js";
import { folderName } from "../rollup/folders.js";
import { type Naming, nameRoots, projectNames } from "../rollup/names.js";
import { periodObject, readSnapshot, rollupInputs } from "../rollup/read.js";
import { periodWindow } from "../rollup/time.js";
import { money, textTable } from "../rollup/view.js";
import { localDay } from "../rules/day.js";
import { sinkIdFor } from "../sinks/corlecti-map/publish.js";
import { INSTANCE_LOCK, LockHeldError, withLock } from "../store/lock.js";
import { readProjectRoots } from "../store/projects.js";
import { readCwdRows, readLastPublishAt, readProjectCwds } from "../store/rollup.js";
import { openReader, type Reader } from "../store/sources.js";
import { type GroupPlan, planGroup, planUngroup, type StoreRoots, showList } from "./groups.js";
import type { Command, CommandContext } from "./index.js";
import { figuresOf, neverHadLogs, notReadLine } from "./logs.js";

// `meter projects`: which projects each publish target shows. Without arguments it lists every display name of the
// store with its cost of the last 30 days and whether each target publishes it; `projects <target> add|remove <name...>`
// changes one target's list and is the only writer of the allowlist in config.json. A name is a display name the store has
// seen (so a typo cannot put a project on a public page by accident); `other` is the folded remainder, never a project.

/** A project's display name and its cost of the last 30 days (null: all of its usage is unpriced; 0: none). */
export interface ProjectChoice {
  name: string;
  cost30: number | null;
  /** how many project roots of the store carry this display name; the allowlist is by name, so listing it publishes all of them */
  roots: number;
}

/** Display name -> how many project roots of the store carry it (`other` is the folded remainder, never a project). */
export function rootCounts(reader: Reader, naming: Naming, home: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const name of projectNames(readProjectRoots(reader), readProjectCwds(reader), naming, home).values()) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  counts.delete("other");
  return counts;
}

/** A display name that more than one root carries and that a target lists: its usage is published summed (it is by name). */
export interface SharedName {
  name: string;
  roots: number;
}

/** The names a list target publishes although more than one root carries them, by name; none for a target that lists `all`. */
export function listedSharedNames(
  reader: Reader,
  naming: Naming,
  listed: "all" | string[],
  home: string,
): SharedName[] {
  if (listed === "all") return [];
  return [...rootCounts(reader, naming, home)]
    .filter(([name, roots]) => roots > 1 && listed.includes(name))
    .map(([name, roots]) => ({ name, roots }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The names the rollup gives the store's projects, with the cost of each in `last30` (the one object every figure comes from). */
export function projectChoices(
  reader: Reader,
  config: Pick<Config, "aliases" | "groups">,
  last30: Pick<PeriodObject, "rows">,
  home: string,
): ProjectChoice[] {
  const choices = [...rootCounts(reader, config, home)].map(([name, roots]): ProjectChoice => {
    const rows = last30.rows.filter((row) => row.project === name);
    const priced = rows.filter((row) => row.cost_usd !== null);
    const cost30 =
      rows.length === 0
        ? 0
        : priced.length === 0
          ? null
          : Math.round(priced.reduce((sum, row) => sum + (row.cost_usd as number), 0) * 100) / 100;
    return { name, cost30, roots };
  });
  return choices.sort((a, b) => (b.cost30 ?? -1) - (a.cost30 ?? -1) || (a.name < b.name ? -1 : 1));
}

/** Every target as the menu and the picker show it: one builder, so `status.json` and `meter projects --json` agree. */
export function targetViews(
  config: Pick<Config, "targets">,
  choices: ProjectChoice[],
  lastPublishAt: (sink: string) => string | null,
): StatusTarget[] {
  return config.targets.map((target) => ({
    name: target.name,
    // a Map target says no kind, so every status file and `projects --json` of a Map-only config reads as before
    ...(target.kind === "corlecti-map" ? {} : { kind: target.kind }),
    ...(target.kind === "corlecti-map" && target.boardId === null ? { board: false as const } : {}),
    mapUrl: mapUrlOf({ url: target.url, boardId: target.boardId }),
    lastPublishAt: target.boardId === null ? null : lastPublishAt(sinkIdFor(target.boardId)),
    projectsMode: target.projects === "all" ? "all" : "list",
    projects: choices.map(
      (choice): StatusProject => ({
        name: choice.name,
        cost30: choice.cost30,
        on: target.projects === "all" || target.projects.includes(choice.name),
        ...(choice.roots > 1 ? { roots: choice.roots } : {}),
      }),
    ),
  }));
}

const usd = (value: number | null): string => (value === null ? "n/a" : `$${value.toFixed(2)}`);

/** A target without a board sends nothing, so its rows have no on or off. */
function listing(targets: StatusTarget[]): string {
  return targets
    .flatMap((target) => [
      target.board === false
        ? `${target.name} (no board configured: nothing is published, and this Mac always shows all projects)`
        : target.name,
      ...target.projects.map(
        (project) =>
          `  ${target.board === false ? "" : `${(project.on ? "on" : "off").padEnd(3)}  `}${project.name}  ${usd(project.cost30)}${
            project.roots === undefined ? "" : `  shared by ${project.roots} roots`
          }`,
      ),
    ])
    .concat("")
    .join("\n");
}

const quoted = (names: string[]): string => names.map((name) => `"${name}"`).join(", ");

/**
 * The list a target gets after `add` or `remove`, from the list it has NOW; null when there is nothing to change (`add` on a
 * target that publishes all projects). Throws a ConfigError for a name the verb cannot take, and nothing is written then.
 */
function nextList(
  target: string,
  verb: "add" | "remove",
  wanted: string[],
  current: "all" | string[],
  io: { out(text: string): void },
): string[] | null {
  if (verb === "add") {
    if (current === "all") {
      io.out(`${target}: already publishes all projects; nothing to add\n`);
      return null;
    }
    return [...current, ...wanted.filter((name) => !current.includes(name))];
  }
  if (current === "all") {
    throw new ConfigError(
      `projects: ${target} publishes all projects, so there is no list to remove from; write a list by hand once ("projects": [...] of the target in config.json), then use add and remove`,
    );
  }
  const absent = wanted.filter((name) => !current.includes(name));
  if (absent.length > 0) throw new ConfigError(`projects: ${target} does not publish ${quoted(absent)}`);
  return current.filter((name) => !wanted.includes(name));
}

const kindOf = (root: string | null): string =>
  root === null ? "none" : root.startsWith("/") ? "path" : "slug";

/**
 * `meter projects --roots`: one row per stored project root, so an agent can propose groups — the root as stored, its
 * display name under the config, its kind, its group, its cost of the last 30 days (the allocated rows of `rollupInputs`
 * summed per root and rounded once) and the 3 folders its requests ran in most
 * (by requests, ties alphabetical; a folder as `query --by folder` names it, `folderName`). Stdout only: the menu bar's
 * `status.json` and `projects --json` are built by `targetViews` and never carry a root.
 */
export function rootsTable(
  reader: Reader | null,
  config: Pick<Config, "aliases" | "groups" | "timezone">,
  now: string,
  home: string,
): string {
  const header = ["root", "name", "kind", "group", "cost30", "folders"];
  if (reader === null) return `${textTable([header])}\n`;
  const tz = config.timezone;
  const roots = readProjectRoots(reader);
  const names = nameRoots(roots, readProjectCwds(reader), config, home);
  const window = periodWindow({ kind: "last30", tz }, now);
  const spend = new Map<string | null, { usd: number; unpriced: number }>();
  for (const row of rollupInputs(readSnapshot(reader, tz), window).rows) {
    if (row.day < window.start || row.day > window.end) continue;
    const sum = spend.get(row.projectRoot) ?? { usd: 0, unpriced: 0 };
    sum.usd += row.costUsd;
    sum.unpriced += row.unpricedTokens;
    spend.set(row.projectRoot, sum);
  }
  const cwds = new Map<string | null, Map<string, number>>();
  for (const row of readCwdRows(reader, (ts) => localDay(ts, tz))) {
    const folder = folderName(row.projectRoot, row.cwd, names.get(row.projectRoot), home);
    const counts = cwds.get(row.projectRoot) ?? new Map<string, number>();
    counts.set(folder, (counts.get(folder) ?? 0) + row.requests);
    cwds.set(row.projectRoot, counts);
  }
  const lines = roots.map((root) => {
    const sum = spend.get(root) ?? { usd: 0, unpriced: 0 };
    const cents = Math.round(sum.usd * 100);
    const folders = [...(cwds.get(root) ?? new Map<string, number>())]
      .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0))
      .slice(0, 3)
      .map(([folder]) => folder);
    const named = names.get(root);
    return {
      cents: sum.unpriced > 0 && cents === 0 ? null : cents,
      cells: [
        root ?? "(none)",
        named?.name ?? "unknown",
        kindOf(root),
        named?.group ?? "-",
        "",
        folders.join(", "),
      ],
    };
  });
  lines.sort(
    (a, b) => (b.cents ?? -1) - (a.cents ?? -1) || ((a.cells[0] as string) < (b.cells[0] as string) ? -1 : 1),
  );
  for (const line of lines) line.cells[4] = money(line.cents === null ? null : line.cents / 100);
  return `${textTable([header, ...lines.map((line) => line.cells)])}\n`;
}

/** The three forms that are not `<target> <verb>`: one at a time, never with `--json`. */
function modeOf(
  flags: Record<string, string | boolean>,
  args: string[],
): "roots" | "group" | "ungroup" | null {
  const given = (["roots", "group", "ungroup"] as const).filter((flag) => flags[flag] !== undefined);
  if (given.length > 1) {
    throw new ConfigError(`projects: ${given.map((flag) => `--${flag}`).join(" and ")} go one at a time`);
  }
  const mode = given[0];
  if (mode === undefined) return null;
  if (flags.json === true) throw new ConfigError(`projects: --${mode} has no JSON output`);
  if (mode === "roots" && args.length > 0) {
    throw new ConfigError(`projects: --roots takes no argument, got unexpected argument "${args[0]}"`);
  }
  if (mode === "group" && args.length === 0) {
    throw new ConfigError("projects: expected `--group <name> <prefix...>`, at least one path prefix");
  }
  return mode;
}

/** How long `meter projects` waits for the instance lock: its own writers hold it for milliseconds, a running `sync` for longer. */
const LOCK_WAIT_MS = 2000;

/** `withLock` that waits a little for a live holder (two `meter projects` at once must both land); a holder that stays is LockHeldError. */
export async function withInstanceLock<T>(dir: string, fn: () => T, waitMs = LOCK_WAIT_MS): Promise<T> {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      return await withLock(INSTANCE_LOCK, fn, { dir });
    } catch (error) {
      if (!(error instanceof LockHeldError) || Date.now() >= until) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

/**
 * `--group <name> <prefix...>` and `--ungroup <name> [<target>...]`: the store is read first, outside the lock; the file is
 * read, planned and replaced inside it (`changeConfigFile`), so the plan is made from the file as it is at that moment. A
 * dry run plans the same file with no lock and writes nothing.
 */
async function groupRun(
  mode: "group" | "ungroup",
  { flags, args, config, io }: CommandContext,
  home: string,
): Promise<number> {
  const reader = openReader(config.dbPath);
  let store: StoreRoots;
  try {
    store =
      reader === null
        ? { roots: [], cwds: [] }
        : { roots: readProjectRoots(reader), cwds: readProjectCwds(reader) };
  } finally {
    reader?.close();
  }
  const dryRun = flags["dry-run"] === true;
  const base = defaultConfig(home, Intl.DateTimeFormat().resolvedOptions().timeZone);
  const name = flags[mode] as string;
  let plan: GroupPlan | null = null;
  const edit = (file: { [key: string]: unknown }): boolean => {
    plan =
      mode === "group"
        ? planGroup(file, { name, prefixes: args }, store, base, home)
        : planUngroup(file, { name, targets: args, dryRun }, store, base, home);
    if (dryRun) return false;
    const next = plan.file;
    if (JSON.stringify(next) === JSON.stringify(file)) return false;
    for (const key of Object.keys(file)) delete file[key];
    Object.assign(file, next);
    return true;
  };
  const path = configPathOf({ path: flags.config as string | undefined, env: io.env });
  if (dryRun) changeConfigFile(path, edit);
  else {
    try {
      await withInstanceLock(config.lockDir, () => changeConfigFile(path, edit));
    } catch (error) {
      if (!(error instanceof LockHeldError)) throw error;
      io.err(`projects: ${error.message}; another meter run is in progress\n`);
      return 1;
    }
  }
  const [first = "", ...rest] = (plan as GroupPlan | null)?.lines ?? [];
  io.out([`${first}${dryRun ? " (dry run, config not written)" : ""}`, ...rest, ""].join("\n"));
  return 0;
}

export const projects: Command = {
  name: ["projects"],
  flags: { roots: "boolean", group: "string", ungroup: "string" },
  positionals: Number.POSITIVE_INFINITY,
  async run({ flags, args, config, io }) {
    const now = nowIso(io.env);
    const home = io.env.HOME || homedir();
    const mode = modeOf(flags, args);
    if (mode === "roots") {
      const reader = openReader(config.dbPath);
      try {
        io.out(rootsTable(figuresOf(reader), config, now, home));
      } finally {
        reader?.close();
      }
      return 0;
    }
    if (mode !== null) return groupRun(mode, { flags, args, config, io }, home);
    const [targetName, verb, ...wanted] = args;
    if (targetName !== undefined && verb === undefined) {
      throw new ConfigError(
        `projects: expected \`<target> add|remove <name...>\`, got unexpected argument "${targetName}"`,
      );
    }
    const opened = openReader(config.dbPath);
    const reader = figuresOf(opened);
    try {
      const choices =
        reader === null
          ? []
          : projectChoices(
              reader,
              config,
              periodObject(reader, config, "last30", { now, home }) as PeriodObject,
              home,
            );
      if (targetName === undefined || verb === undefined) {
        // why the list is empty, as `dashboard` and `report` say it
        const notRead = neverHadLogs(opened, config) ? null : notReadLine(opened, config);
        if (notRead !== null) io.err(notRead);
        const views = targetViews(config, choices, (sink) =>
          reader === null ? null : readLastPublishAt(reader, sink),
        );
        io.out(flags.json === true ? `${JSON.stringify({ targets: views })}\n` : listing(views));
        return 0;
      }
      if (flags.json === true) throw new ConfigError("projects: --json is only for the list");
      const target = config.targets.find((t) => t.name === targetName);
      if (target === undefined) {
        const known = config.targets.map((t) => t.name).join(", ");
        throw new ConfigError(`projects: no target "${targetName}" (targets: ${known})`);
      }
      if (verb !== "add" && verb !== "remove") {
        throw new ConfigError(`projects: expected add or remove, got "${verb}"`);
      }
      if (wanted.length === 0) throw new ConfigError(`projects: ${verb} needs at least one project name`);
      if (verb === "add") {
        if (wanted.includes("other")) {
          throw new ConfigError(
            'projects: "other" is the folded remainder, not a project; it is always shown',
          );
        }
        const known = new Set(choices.map((choice) => choice.name));
        const unknown = wanted.filter((name) => !known.has(name));
        if (unknown.length > 0) {
          throw new ConfigError(
            `projects: the store has no project named ${quoted(unknown)}; run \`meter projects\` for the names`,
          );
        }
      }
      if (flags["dry-run"] === true) {
        const next = nextList(target.name, verb, wanted, target.projects, io);
        if (next !== null)
          io.out(`${target.name}: projects ${showList(next)} (dry run, config not written)\n`);
        return 0;
      }
      // The file is read, changed and replaced under the instance lock, from the list it holds at that moment: the
      // list loaded above may already be another writer's past.
      const path = configPathOf({ path: flags.config as string | undefined, env: io.env });
      try {
        const written = await withInstanceLock(config.lockDir, () =>
          changeTargetProjects(path, target.name, (current) =>
            nextList(target.name, verb, wanted, current, io),
          ),
        );
        if (written !== null) io.out(`${target.name}: projects ${showList(written as string[])}\n`);
      } catch (error) {
        if (!(error instanceof LockHeldError)) throw error;
        io.err(`projects: ${error.message}; another meter run is in progress\n`);
        return 1;
      }
      return 0;
    } finally {
      opened?.close();
    }
  },
};
