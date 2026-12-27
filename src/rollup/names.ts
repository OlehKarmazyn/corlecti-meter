import { createHash } from "node:crypto";
import { basename } from "node:path";
import { prefixLiteral } from "../config/schema.js";

export interface ProjectCwd {
  root: string;
  cwd: string;
  count: number;
}

function trimmed(path: string): string {
  return path.replace(/\/+$/, "");
}

const WINDOWS_PATH = /^(?:[A-Za-z]:|\\)\\/;

/** The last folder of a path; a Windows path (a remote's logs may hold one) is split at its backslashes. */
function lastSegment(path: string): string {
  if (WINDOWS_PATH.test(path)) return path.replace(/\\+$/, "").split("\\").slice(1).pop() ?? "";
  return basename(trimmed(path));
}

/** The home folder itself of some user of some machine: its last segment is a user name. */
const ANY_HOME =
  /^(?:\\\\wsl[^\\]*\\[^\\]+\\home\\[^\\]+|(?:\/var)?\/home\/[^/]+|\/Users\/(?!Shared\/*$)[^/]+|(?:[A-Z]:|(?:\/mnt)?\/[A-Z])[\\/]Users[\\/](?!Public[\\/]*$)[^\\/]+)[\\/]*$/i;

/** What names a project root: the exact `aliases` and the path-prefix `groups` of the config. */
export interface Naming {
  aliases: Record<string, string>;
  groups: Record<string, string[]>;
}

/** How one root got its display name. */
export interface RootNaming {
  /** the display name; what `projectNames` returns */
  name: string;
  /** the group whose prefix decided `name`; null: a null root, an alias won, or no prefix matched */
  group: string | null;
  /** that prefix exactly as stored in `groups` (its `*` kept) */
  prefix: string | null;
  /** the name with no group at all (alias or default) */
  ungrouped: string;
}

/**
 * The group a path falls in. A folder prefix matches the folder itself and every path under it (`/x/Map/app` never catches
 * `/x/Map/app-x`); a prefix ending in `*` is a plain string prefix. A trailing `/` of the path changes nothing. Among matches
 * the longest literal wins (the config refuses one prefix in two groups, so there is no tie).
 */
export function groupOf(path: string, groups: Naming["groups"]): { group: string; prefix: string } | null {
  const target = trimmed(path);
  let best: { group: string; prefix: string; length: number } | null = null;
  for (const [group, prefixes] of Object.entries(groups)) {
    for (const prefix of prefixes) {
      const { literal, star } = prefixLiteral(prefix);
      const matches = star
        ? target.startsWith(literal)
        : target === literal || target.startsWith(`${literal}/`);
      if (matches && (best === null || literal.length > best.length)) {
        best = { group, prefix, length: literal.length };
      }
    }
  }
  return best === null ? null : { group: best.group, prefix: best.prefix };
}

/** The most frequent key of a tally (ties: alphabetical); undefined for an empty one. */
function mostFrequent(counts: Map<string, number> | undefined): string | undefined {
  const sorted = [...(counts ?? new Map<string, number>())];
  sorted.sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0));
  return sorted[0]?.[0];
}

function tally(byRoot: Map<string, Map<string, number>>, root: string, key: string, count: number): void {
  const counts = byRoot.get(root) ?? new Map<string, number>();
  counts.set(key, (counts.get(key) ?? 0) + count);
  byRoot.set(root, counts);
}

/**
 * The display name of every project root, and how it got it. Never a path, in this order:
 * the `aliases` entry; the group whose prefix matches the root (the longest prefix; a transcript-slug root, whose
 * directory is gone, is tested on the most frequent full cwd of its requests, ties alphabetical); `home` for the home
 * directory itself, this computer's or a remote's (the user name must not travel); the last segment of an absolute root; for a slug root the most
 * frequent last segment of the cwd of its requests (ties: alphabetical); else `project-` and the first 6 hex characters
 * of the root's sha256. A null root is `unknown`. Roots that end up with the same name are NOT merged here; the caller
 * sums them and says so.
 */
export function nameRoots(
  roots: Iterable<string | null>,
  cwds: ProjectCwd[],
  naming: Naming,
  home: string | null = null,
): Map<string | null, RootNaming> {
  const { aliases, groups } = naming;
  const homeDir = home === null || home === "" ? null : trimmed(home);
  const nameOfPath = (path: string): string =>
    (homeDir !== null && trimmed(path) === homeDir) || ANY_HOME.test(path) ? "home" : lastSegment(path);
  const byRoot = new Map<string, Map<string, number>>();
  const fullByRoot = new Map<string, Map<string, number>>();
  for (const { root, cwd, count } of cwds) {
    const name = nameOfPath(cwd);
    if (name !== "") tally(byRoot, root, name, count);
    const full = trimmed(cwd);
    if (full !== "") tally(fullByRoot, root, full, count);
  }
  const names = new Map<string | null, RootNaming>();
  for (const root of roots) {
    if (root === null) {
      names.set(null, { name: "unknown", group: null, prefix: null, ungrouped: "unknown" });
      continue;
    }
    if (Object.hasOwn(aliases, root)) {
      const alias = aliases[root] as string;
      names.set(root, { name: alias, group: null, prefix: null, ungrouped: alias });
      continue;
    }
    const absolute = root.startsWith("/");
    let ungrouped = absolute ? nameOfPath(root) : "";
    if (ungrouped === "") {
      ungrouped =
        mostFrequent(byRoot.get(root)) ??
        `project-${createHash("sha256").update(root).digest("hex").slice(0, 6)}`;
    }
    const probe = absolute ? root : mostFrequent(fullByRoot.get(root));
    const found = probe === undefined ? null : groupOf(probe, groups);
    names.set(
      root,
      found === null
        ? { name: ungrouped, group: null, prefix: null, ungrouped }
        : { name: found.group, group: found.group, prefix: found.prefix, ungrouped },
    );
  }
  return names;
}

/** The display name of every project root: `nameRoots` without the how. */
export function projectNames(
  roots: Iterable<string | null>,
  cwds: ProjectCwd[],
  naming: Naming,
  home: string | null = null,
): Map<string | null, string> {
  const names = new Map<string | null, string>();
  for (const [root, named] of nameRoots(roots, cwds, naming, home)) names.set(root, named.name);
  return names;
}

/** What a model id is published as when it must not travel. */
export const UNKNOWN_MODEL = "unknown-model";

// The same kind of guard as a project name gets, as a rewrite: a slash or backslash (a path, a Windows path), a leading
// `~` or `.` (a home or a hidden path) or a control or line-separator character (it would break a table row). The store
// keeps the id as logged; pricing has already decided that such an id is unpriced, and its tokens stay in `unpriced_tokens`.
const UNPUBLISHABLE_MODEL = /[/\\]|^[~.]|[\p{Cc}\p{Zl}\p{Zp}]/u;

/** The model id as it is published: the id itself, or `unknown-model` for one that looks like a path or holds a control character. */
export function publishedModel(id: string): string {
  return UNPUBLISHABLE_MODEL.test(id) ? UNKNOWN_MODEL : id;
}
