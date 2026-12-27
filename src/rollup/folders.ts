import { prefixLiteral } from "../config/schema.js";
import type { AllocatedRow } from "../pricing/allocate.js";
import { costLogged, totalTokens } from "../pricing/cost.js";
import type { CwdRow } from "../store/rollup.js";
import { largestRemainder } from "./cents.js";
import { type Naming, nameRoots, type ProjectCwd, type RootNaming } from "./names.js";

// The folder split: under one project name, one row per folder where the work happened (each worktree, each old
// checkout). Pure: no SQL, no clock, no fs. It is read by `meter query --by folder` and the local dashboard only, and is
// never part of a period object, a table slot, `status.json` or the artifact (folder names carry branch names).

export interface FolderRow {
  /** one path segment, never a path */
  folder: string;
  /** null when the folder holds unpriced tokens and no cent */
  cost: number | null;
  unpricedTokens: number;
  tokens: number;
  requests: number;
}

export interface ProjectFolders {
  project: string;
  folders: FolderRow[];
}

export interface FolderInputs {
  /** allocated rows already cut to the window's days */
  rows: AllocatedRow[];
  /** `readCwdRows` over the same window */
  cwdRows: CwdRow[];
  /** for `nameRoots` */
  projectCwds: ProjectCwd[];
  /** display name -> its cents as `query --by project` shows them (n/a -> 0) */
  projectCents: Map<string, number>;
}

function trimmed(path: string): string {
  return path.replace(/\/+$/, "");
}

function firstSegment(path: string): string {
  const slash = path.indexOf("/");
  return slash === -1 ? path : path.slice(0, slash);
}

/** The folder path a cwd (trimmed, not empty) falls in, by the rule of its root. */
function folderPath(root: string | null, c: string, named: RootNaming | undefined): string {
  if (root === null) return c;
  if (root.startsWith("/")) {
    const r = trimmed(root);
    const parent = r.slice(0, r.lastIndexOf("/"));
    // the root's parent is `/`: any cwd but `/` falls in its first segment
    if (parent === "") return c === "/" || !c.startsWith("/") ? c : `/${firstSegment(c.slice(1))}`;
    return c.startsWith(`${parent}/`) ? `${parent}/${firstSegment(c.slice(parent.length + 1))}` : c;
  }
  if (named?.prefix === null || named?.prefix === undefined) return c;
  const { literal, star } = prefixLiteral(named.prefix);
  if (star) {
    if (!c.startsWith(literal)) return c;
    const slash = c.indexOf("/", literal.lastIndexOf("/") + 1);
    return slash === -1 ? c : c.slice(0, slash);
  }
  if (c === literal) return c;
  return c.startsWith(`${literal}/`) ? `${literal}/${firstSegment(c.slice(literal.length + 1))}` : c;
}

/**
 * The folder of one cwd under its project root. An absolute root: the segment of the cwd directly under the root's parent
 * folder (`/x/Map/app/src` -> `app`, a worktree `/x/Map/app-fix/src` -> `app-fix`). A slug root in a group: the top folder
 * of the cwd under the matched prefix (a `*` prefix: the segment holding the match). Otherwise the cwd's last segment.
 * The home directory is `home`; a null or empty cwd is `unknown`. Never a path: the name holds no `/`.
 */
export function folderName(
  root: string | null,
  cwd: string | null,
  named: RootNaming | undefined,
  home: string | null,
): string {
  const c = cwd === null ? "" : trimmed(cwd);
  if (c === "") return "unknown";
  const path = folderPath(root, c, named);
  if (home !== null && home !== "" && trimmed(path) === trimmed(home)) return "home";
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name === "" ? "unknown" : name;
}

/** Inside one allocated row (one model): logged cost, or tokens when the model is unpriced, then request count. */
function partWeights(parts: CwdRow[]): number[] {
  const weights = parts.map((part) => {
    const logged = costLogged(part);
    return logged.unpricedTokens > 0 ? totalTokens(part) : logged.costUsd;
  });
  return weights.some((w) => w > 0) ? weights : parts.map((part) => part.requests);
}

interface Tally {
  cost: number;
  unpricedTokens: number;
  tokens: number;
  requests: number;
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** One folder's row from its cents and counts: cost null when it holds unpriced tokens and no cent. */
export function folderRow(folder: string, cents: number, counts: Omit<Tally, "cost">): FolderRow {
  return {
    folder,
    cost: counts.unpricedTokens > 0 && cents === 0 ? null : cents / 100,
    unpricedTokens: counts.unpricedTokens,
    tokens: counts.tokens,
    requests: counts.requests,
  };
}

/** Projects by cents then name, folders by cents then name, most expensive first. */
export function orderFolders(
  projects: { project: string; cents: number; folders: { row: FolderRow; cents: number }[] }[],
): ProjectFolders[] {
  return [...projects]
    .sort((a, b) => b.cents - a.cents || byName(a.project, b.project))
    .map((p) => ({
      project: p.project,
      folders: [...p.folders]
        .sort((a, b) => b.cents - a.cents || byName(a.row.folder, b.row.folder))
        .map((f) => f.row),
    }));
}

/**
 * Every allocated row's cost spread over its cwds by logged cost (a part with unpriced tokens by its tokens, all-zero
 * weights by requests), unrounded, summed per (project, folder); then each project's cents are split over its folders by
 * largest remainder (folders sorted by name first), so the folders sum exactly to what `query --by project` shows. A row
 * with no cwd row (a cost-state with no requests) goes whole to `unknown`. Throws for a project absent from
 * `projectCents`.
 */
export function foldersByProject(
  inputs: FolderInputs,
  naming: Naming,
  home: string | null,
): ProjectFolders[] {
  const names = nameRoots(new Set(inputs.rows.map((r) => r.projectRoot)), inputs.projectCwds, naming, home);
  const partsOf = new Map<string, CwdRow[]>();
  for (const part of inputs.cwdRows) {
    const key = JSON.stringify([part.sessionId, part.remote ?? null, part.day, part.projectRoot, part.model]);
    const list = partsOf.get(key) ?? [];
    list.push(part);
    partsOf.set(key, list);
  }
  const tallies = new Map<string, Map<string, Tally>>();
  const add = (project: string, folder: string, share: Tally): void => {
    const folders = tallies.get(project) ?? new Map<string, Tally>();
    const t = folders.get(folder) ?? { cost: 0, unpricedTokens: 0, tokens: 0, requests: 0 };
    t.cost += share.cost;
    t.unpricedTokens += share.unpricedTokens;
    t.tokens += share.tokens;
    t.requests += share.requests;
    folders.set(folder, t);
    tallies.set(project, folders);
  };
  for (const row of inputs.rows) {
    const named = names.get(row.projectRoot);
    const project = named?.name ?? "unknown";
    const key = JSON.stringify([row.sessionId, row.remote ?? null, row.day, row.projectRoot, row.model]);
    const parts = partsOf.get(key) ?? [];
    if (parts.length === 0) {
      add(project, "unknown", {
        cost: row.costUsd,
        unpricedTokens: row.unpricedTokens > 0 ? totalTokens(row) : 0,
        tokens: totalTokens(row),
        requests: row.requests,
      });
      continue;
    }
    const weights = partWeights(parts);
    const sum = weights.reduce((a, b) => a + b, 0);
    parts.forEach((part, i) => {
      const share = sum > 0 ? (row.costUsd * (weights[i] ?? 0)) / sum : row.costUsd / parts.length;
      add(project, folderName(row.projectRoot, part.cwd, named, home), {
        cost: share,
        unpricedTokens: row.unpricedTokens > 0 ? totalTokens(part) : 0,
        tokens: totalTokens(part),
        requests: part.requests,
      });
    });
  }
  const projects = [...tallies].map(([project, folders]) => {
    const projectCents = inputs.projectCents.get(project);
    if (projectCents === undefined) {
      throw new Error(`folder split: project "${project}" has no total to split`);
    }
    const sorted = [...folders].sort(([a], [b]) => byName(a, b));
    const cents = largestRemainder(
      sorted.map(([, t]) => t.cost),
      projectCents,
    );
    return {
      project,
      cents: projectCents,
      folders: sorted.map(([folder, t], i) => ({
        cents: cents[i] ?? 0,
        row: folderRow(folder, cents[i] ?? 0, t),
      })),
    };
  });
  return orderFolders(projects);
}
