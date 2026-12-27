import { applyFile, type Config, ConfigError, resolvePath } from "../config/schema.js";
import { nameRoots, type ProjectCwd, type RootNaming } from "../rollup/names.js";

// The plans of `meter projects --group` and `--ungroup`, pure: they take the parsed config file and the store's roots, run
// every check, and return the file as it would be written and the lines to print. A group changes the display name of its
// member roots, and a target that lists project names publishes by name, so each plan rewrites the lists in the same write
// and refuses, before anything is written, every case where a list would publish more than it did (a project the owner did
// not list) or quietly less (a project listed by a name that moves away).

type Json = { [key: string]: unknown };

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The roots of the store and the cwds that name its slug roots. */
export interface StoreRoots {
  roots: (string | null)[];
  cwds: ProjectCwd[];
}

/** What a plan writes and says: `file` is the whole config file after the change. */
export interface GroupPlan {
  file: Json;
  lines: string[];
}

/** A target's list as `meter projects` prints it. */
export function showList(list: string[]): string {
  return list.length === 0 ? "(none, everything is folded into other)" : list.join(", ");
}

const quoted = (names: string[]): string => names.map((name) => `"${name}"`).join(", ");

/** The object of the file that holds a target's `projects`, found as `changeTargetProjects` finds it. */
function holderOf(file: Json, target: string): Json | undefined {
  const { publish } = file;
  const holder = Array.isArray(publish)
    ? publish.find((item) => isObject(item) && item.name === target)
    : isObject(publish) && target === "default"
      ? publish
      : undefined;
  return isObject(holder) ? holder : undefined;
}

/** Every root's naming under the config `naming` came from (`applyFile` of one version of the file). */
function namesUnder(store: StoreRoots, naming: Config, home: string): Map<string | null, RootNaming> {
  return nameRoots(store.roots, store.cwds, naming, home);
}

function nameOf(names: Map<string | null, RootNaming>, root: string | null): string {
  return names.get(root)?.name ?? "unknown";
}

/** `  <root>  <name before> -> <name after>` per root, sorted by root. */
function memberLines(
  members: string[],
  before: Map<string | null, RootNaming>,
  after: Map<string | null, RootNaming>,
): string[] {
  return [...members].sort().map((root) => `  ${root}  ${nameOf(before, root)} -> ${nameOf(after, root)}`);
}

/** The list targets of a config: name and list (`all` targets are never changed by a group). */
function listTargets(config: Config): { name: string; list: string[] }[] {
  return config.targets.flatMap((target) =>
    target.projects === "all" ? [] : [{ name: target.name, list: target.projects }],
  );
}

/**
 * `--group <name> <prefix...>`: the group's stored prefixes, then each new one not already there (`~` expanded, so the
 * echo is what the file holds). Members are the roots the new group names; a list target that lists every member's
 * current name gets the group name at the place of the first of them, and the others dropped. Refused: a root outside
 * the group already named `name`; a member's current name that a root outside the group also carries (a list naming it
 * would narrow silently); a list target that lists some members but not all, or lists the group name ahead of the group.
 */
export function planGroup(
  file: Json,
  request: { name: string; prefixes: string[] },
  store: StoreRoots,
  base: Config,
  home: string,
): GroupPlan {
  const { name } = request;
  const before = applyFile(base, structuredClone(file), home);
  const candidate = structuredClone(file);
  const at = `groups.${name}`;
  const groups: Json = isObject(candidate.groups) ? candidate.groups : {};
  const merged = (Array.isArray(groups[name]) ? (groups[name] as string[]) : []).map((prefix) =>
    resolvePath(prefix, home, at),
  );
  for (const prefix of request.prefixes) {
    const stored = resolvePath(prefix, home, at);
    if (!merged.includes(stored)) merged.push(stored);
  }
  groups[name] = merged;
  candidate.groups = groups;
  const after = applyFile(base, structuredClone(candidate), home);

  const B = namesUnder(store, before, home);
  const A = namesUnder(store, after, home);
  const members = store.roots.filter((root): root is string => A.get(root)?.group === name);
  const outside = store.roots.filter((root) => A.get(root)?.group !== name);
  const M = new Set(members.map((root) => nameOf(B, root)));

  const taken = outside.filter((root) => nameOf(A, root) === name);
  if (taken.length > 0) {
    throw new ConfigError(
      `projects --group: "${name}" is already the name of ${taken.join(", ")}, outside the group; choose another group name or a prefix that covers it`,
    );
  }
  for (const shared of [...M].filter((n) => n !== name)) {
    const stays = outside.find((root) => nameOf(A, root) === shared);
    if (stays === undefined) continue;
    const joins = members.find((root) => nameOf(B, root) === shared) as string;
    throw new ConfigError(
      `projects --group: "${shared}" is the name of ${joins}, which joins "${name}", and of ${String(stays)}, which stays outside; a list naming "${shared}" would stop publishing ${joins} without a word. Cover both with the group's prefixes, or give one of them an alias`,
    );
  }

  const refusals: string[] = [];
  const rewrites: { target: string; list: string[] }[] = [];
  for (const { name: target, list } of listTargets(after)) {
    const listsGroup = list.includes(name);
    if (!listsGroup && !list.some((n) => M.has(n))) continue;
    if (listsGroup && !M.has(name)) {
      refusals.push(
        `projects --group: target "${target}" already lists "${name}"; the group's roots would join it unlisted`,
      );
      continue;
    }
    const lacks = [...M].filter((n) => !list.includes(n));
    if (lacks.length > 0) {
      refusals.push(
        `projects --group: target "${target}" does not list ${quoted(lacks)}; grouping would publish them there as "${name}". Change its list first: meter projects ${target} add|remove <name...>`,
      );
      continue;
    }
    const next: string[] = [];
    let placed = false;
    for (const listed of list) {
      if (!M.has(listed)) next.push(listed);
      else if (!placed) {
        next.push(name);
        placed = true;
      }
    }
    if (JSON.stringify(next) !== JSON.stringify(list)) rewrites.push({ target, list: next });
  }
  if (refusals.length > 0) throw new ConfigError(refusals.join("\n"));
  for (const { target, list } of rewrites) (holderOf(candidate, target) as Json).projects = list;
  applyFile(base, structuredClone(candidate), home);
  return {
    file: candidate,
    lines: [
      `${at} = ${JSON.stringify(merged)}`,
      ...memberLines(members, B, A),
      ...rewrites.map(({ target, list }) => `${target}: projects ${showList(list)}`),
    ],
  };
}

/**
 * `--ungroup <name> [<target>...]`: drops the group (and `groups` when it empties). A list target that lists the group name
 * gets, at its place, the names its member roots take back (sorted, `other` left out: it is folded) that it lacks; the
 * group name itself stays there while some root is still named so (a member whose folder is, or a root outside). Refused:
 * a group the config does not have; a named target that does not exist or does not list the group; a name given back that a
 * root outside the group carries too, on a target that does not list it (the target would widen); a target that lists a
 * name a member takes back but not the group (a stale entry: the member would join it); and, except in a dry run, a target
 * that lists the group but is not named on the command line (the owner sees what it would get first).
 */
export function planUngroup(
  file: Json,
  request: { name: string; targets: string[]; dryRun: boolean },
  store: StoreRoots,
  base: Config,
  home: string,
): GroupPlan {
  const { name } = request;
  const before = applyFile(base, structuredClone(file), home);
  if (!Object.hasOwn(before.groups, name)) {
    const known = Object.keys(before.groups);
    throw new ConfigError(
      `projects --ungroup: the config has no group "${name}"${known.length === 0 ? "" : ` (groups: ${known.join(", ")})`}`,
    );
  }
  const candidate = structuredClone(file);
  const groups = candidate.groups as Json;
  delete groups[name];
  if (Object.keys(groups).length === 0) delete candidate.groups;
  const after = applyFile(base, structuredClone(candidate), home);

  const B = namesUnder(store, before, home);
  const A = namesUnder(store, after, home);
  const members = store.roots.filter((root): root is string => B.get(root)?.group === name);
  const outside = store.roots.filter((root) => B.get(root)?.group !== name);
  const back = [...new Set(members.map((root) => nameOf(A, root)))].filter((n) => n !== "other").sort();
  // a root still named like the group after the ungroup (a member whose own folder is, or a root outside it) is already
  // published by that name on every list that holds it: the name stays there, or that root would drop off the list
  const kept = store.roots.some((root) => nameOf(A, root) === name);

  const refusals: string[] = [];
  for (const target of request.targets) {
    const found = after.targets.find((t) => t.name === target);
    if (found === undefined) refusals.push(`projects --ungroup: no target "${target}"`);
    else if (found.projects === "all" || !found.projects.includes(name)) {
      refusals.push(`projects --ungroup: target "${target}" does not list "${name}"`);
    }
  }
  const rewrites: { target: string; list: string[] }[] = [];
  for (const { name: target, list } of listTargets(after)) {
    if (!list.includes(name)) {
      const stale = back.filter((n) => list.includes(n));
      if (stale.length > 0) {
        refusals.push(
          `projects --ungroup: target "${target}" does not list "${name}" but lists ${quoted(stale)}; the group's roots of that name would join it. Remove them first: meter projects ${target} remove ${stale.join(" ")}`,
        );
      }
      continue;
    }
    // the group name is in `list`, so it is never among `lacks` and never judged as widening
    const lacks = back.filter((n) => !list.includes(n));
    for (const n of lacks) {
      const widens = outside.find((root) => nameOf(A, root) === n);
      if (widens !== undefined) {
        refusals.push(
          `projects --ungroup: target "${target}" would get "${n}", which ${String(widens)} outside the group carries too; it would start publishing it. Add "${n}" to the target first, or give one of them an alias`,
        );
      }
    }
    const next: string[] = [];
    let placed = false;
    for (const listed of list) {
      if (listed !== name) next.push(listed);
      else if (!placed) {
        next.push(...(kept ? [name] : []), ...lacks);
        placed = true;
      }
    }
    rewrites.push({ target, list: next });
  }
  if (refusals.length > 0) throw new ConfigError(refusals.join("\n"));
  const unnamed = rewrites.filter(({ target }) => !request.targets.includes(target));
  if (!request.dryRun && unnamed.length > 0) {
    throw new ConfigError(
      [
        ...unnamed.map(
          ({ target, list }) =>
            `projects --ungroup: target "${target}" lists "${name}"; it would publish ${showList(list)} instead`,
        ),
        `to agree, name it: meter projects --ungroup ${name} ${rewrites.map(({ target }) => target).join(" ")}`,
      ].join("\n"),
    );
  }
  for (const { target, list } of rewrites) (holderOf(candidate, target) as Json).projects = list;
  applyFile(base, structuredClone(candidate), home);
  return {
    file: candidate,
    lines: [
      `groups.${name} removed`,
      ...memberLines(members, B, A),
      ...rewrites.map(({ target, list }) => `${target}: projects ${showList(list)}`),
    ],
  };
}
