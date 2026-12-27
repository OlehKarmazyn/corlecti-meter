import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, opendirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { ResolvedFolder } from "../../store/sources.js";
import { cleanRemote } from "../../store/texts.js";
import { gitEnv } from "../git-tools.js";
import { BlockedPathError } from "../types.js";
import { readSmall } from "./plain-file.js";

export interface ProjectInfo {
  projectRoot: string;
  gitRemote: string | null;
}

// A folder the process may not enter (file modes, or macOS privacy protection for a launchd job such as ~/Documents) is not
// a folder that is gone: the project it holds is real, so a transcript slug must never stand in for its root (the stored
// root is never healed). Such a folder throws BlockedPathError; a missing folder, a file or "not a git repo" stay null/false.
// Decided by opening the folder here, never by git's message: that can carry a name out of the repository.
const DENIED = new Set(["EACCES", "EPERM"]);

function isDenied(error: unknown): boolean {
  return DENIED.has(String((error as NodeJS.ErrnoException).code));
}

// git did not answer the question: it is not installed (then the one of macOS is not even started), the Xcode licence is not accepted, it hung, it refuses the folder's
// owner. That says nothing about the folder, so it is never read as "no repository" or "no remote", and never remembered.
const NO_ANSWER = Symbol("git did not answer");

/** What one run knows about git: whether it may be started (`git-tools.ts`), and once it hung, no other folder waits for it again. */
interface GitState {
  may: () => boolean;
  hung: boolean;
}

/** git's answer; null when git itself said there is none (no repository here; `config`: the key is not set). */
function git(dir: string, args: string[], state: GitState): string | null | typeof NO_ANSWER {
  if (state.hung || !state.may()) return NO_ANSWER;
  const absent = args[0] === "config" ? null : NO_ANSWER;
  try {
    const out = execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
      env: gitEnv(process.env),
    });
    return out.trim() === "" ? absent : out.trim();
  } catch (error) {
    const { code, status, stderr } = error as { code?: unknown; status?: unknown; stderr?: unknown };
    const said = String(stderr ?? "");
    if (code === "ETIMEDOUT") state.hung = true;
    if (/^fatal: not a git repository/m.test(said)) return null;
    return status === 1 && said === "" ? absent : NO_ANSWER;
  }
}

function isDirectory(path: string): boolean {
  try {
    if (!statSync(path).isDirectory()) return false;
    opendirSync(path).closeSync();
    return true;
  } catch (error) {
    if (isDenied(error)) throw new BlockedPathError();
    return false;
  }
}

/**
 * Whether what is at `path` belongs to the user who runs this; where even that may not be asked, the nearest folder above that
 * tells. A folder of the system or of another user is closed for good, and no permission given to Node would open it.
 */
function isOurs(path: string): boolean {
  try {
    return statSync(path).uid === process.getuid?.();
  } catch (error) {
    if (!isDenied(error) || dirname(path) === path) return false;
  }
  try {
    if (lstatSync(path).isSymbolicLink()) return isOurs(resolve(dirname(path), readlinkSync(path)));
  } catch {
    // the folder it is in tells
  }
  return isOurs(dirname(path));
}

// A path that exists must also open: EACCES or EPERM on one of our own is a blocked folder, anything else (it is gone, it is no
// folder, a repository somebody made points at a folder of the system) is not.
function opens(path: string): void {
  try {
    opendirSync(path).closeSync();
  } catch (error) {
    if (isDenied(error) && isOurs(path)) throw new BlockedPathError();
  }
}

/**
 * The text of a small file git keeps; null when there is none, or something else is in its place. A file that may not be read is
 * a blocked folder, unless a link leads to it: that is where somebody pointed, not a folder that is kept closed.
 */
function gitFile(path: string): string | null {
  try {
    return readSmall(path);
  } catch (error) {
    if (isDenied(error) && isOwnFile(path) && isOurs(path)) throw new BlockedPathError();
    return null;
  }
}

function isOwnFile(path: string): boolean {
  try {
    return !lstatSync(path).isSymbolicLink();
  } catch (error) {
    return isDenied(error);
  }
}

/** The git dir a gitfile names (a worktree, a submodule), as written; undefined when the text is no gitfile. */
function gitdirIn(text: string | null): string | undefined {
  const line = text?.split("\n").find((one) => one.startsWith("gitdir:"));
  return line?.slice("gitdir:".length).trim() || undefined;
}

/** A git dir must open, and what git reads of it first. */
function assertGitDirReadable(gitDir: string): void {
  opens(gitDir);
  for (const name of ["HEAD", "commondir", "config"]) gitFile(join(gitDir, name));
}

// git answers `fatal: not a git repository` with no word about permission when the `.git` of a repo, or the main checkout a
// worktree points at, may not be read; to tell that from a directory that is simply no repo, look at what git looked at: the
// `.git` of the directory and of every ancestor up to the root, and the `gitdir:` target of a gitfile (a worktree or a
// submodule). One that exists and may not be opened is a blocked folder; one that is gone, or is not a gitfile, is not.
function assertGitReadable(dir: string): void {
  for (let at = dir; ; at = dirname(at)) {
    const marker = join(at, ".git");
    let kind: "directory" | "file" | null = null;
    try {
      const stat = statSync(marker);
      kind = stat.isDirectory() ? "directory" : stat.isFile() ? "file" : null;
    } catch (error) {
      if (isDenied(error) && isOurs(marker)) throw new BlockedPathError();
    }
    if (kind === "directory") assertGitDirReadable(marker);
    else if (kind === "file") {
      const target = gitdirIn(gitFile(marker));
      if (target !== undefined) assertGitDirReadable(resolve(at, target));
    }
    if (dirname(at) === at) return;
  }
}

const WORKTREES = "/.claude/worktrees/";
const BLOCKED = Symbol("blocked cwd");

// Where git is asked for a cwd: the directory itself when it exists. A cwd that is gone is only trusted when it was one
// of Claude Code's own worktrees, `<repo>/.claude/worktrees/<w>` (removed when the session ends): then the `<repo>`
// prefix. Any other vanished path stays unresolved, because its nearest existing ancestor may be a different repo
// that merely encloses it; a slug is better than the wrong project.
function lookupDir(cwd: string): string | null {
  if (isDirectory(cwd)) return cwd;
  const at = cwd.indexOf(WORKTREES);
  if (at <= 0 || cwd.length === at + WORKTREES.length) return null;
  const prefix = cwd.slice(0, at);
  return isDirectory(prefix) ? prefix : null;
}

/** The common dir of a git dir (a worktree's names it in `commondir`); null when the folder is no git dir, by git's own test. */
function commonDirOf(gitDir: string): string | null {
  const common = resolve(gitDir, gitFile(join(gitDir, "commondir"))?.trim() ?? "");
  const whole =
    existsSync(join(gitDir, "HEAD")) &&
    existsSync(join(common, "objects")) &&
    existsSync(join(common, "refs"));
  return whole ? common : null;
}

// What `git rev-parse --git-common-dir` answers, read from the files when git does not: at the folder and at each one above
// it, a `.git` folder, a gitfile (a worktree, a submodule; one that leads nowhere ends the search, as in git), or the folder
// being a git dir itself (a bare repo).
function commonDirFromFiles(dir: string): string | null {
  for (let at = dir; ; at = dirname(at)) {
    const target = gitdirIn(gitFile(join(at, ".git")));
    if (target !== undefined) return commonDirOf(resolve(at, target));
    const found = commonDirOf(join(at, ".git")) ?? commonDirOf(at);
    if (found !== null || dirname(at) === at) return found;
  }
}

/** `known` false: git did not answer, so the root (or its absence) is what the files say and git is asked again next run. */
interface Root {
  root: string | null;
  known: boolean;
}

// The repo root behind a cwd: the parent of the git common dir, so a worktree and its main checkout agree. A bare
// repo or a submodule has a common dir that is not named `.git`; that directory is then the root itself.
function gitRoot(cwd: string | null | undefined, state: GitState): Root {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) return { root: null, known: true };
  const dir = lookupDir(cwd);
  if (dir === null) return { root: null, known: true };
  const answer = git(dir, ["rev-parse", "--git-common-dir"], state);
  const known = answer !== NO_ANSWER;
  if (answer === null || answer === NO_ANSWER) assertGitReadable(dir);
  try {
    // git looks from the real folder, so a cwd that is a link into a repo belongs to that repo
    const real = realpathSync(dir);
    const common = answer === NO_ANSWER ? commonDirFromFiles(real) : answer;
    if (common === null) return { root: null, known };
    const found = realpathSync(resolve(real, common));
    return { root: basename(found) === ".git" ? dirname(found) : found, known };
  } catch (error) {
    if (error instanceof BlockedPathError) throw error;
    return { root: null, known };
  }
}

// A remote url may carry credentials (`https://user:token@host/...`, `?token=...`): only what `cleanRemote` allows is kept.
function readRemote(root: string, state: GitState): string | null | typeof NO_ANSWER {
  const url = git(root, ["config", "--get", "remote.origin.url"], state);
  return typeof url !== "string" ? url : cleanRemote(url);
}

/**
 * The git repo root of `cwd`; `fallback` (the transcript slug) when the directory is gone or not in a repo.
 * Throws `BlockedPathError` when the directory exists but may not be read.
 */
export function resolveProjectRoot(cwd: string | null | undefined, fallback: string): string {
  return gitRoot(cwd, { may: () => true, hung: false }).root ?? fallback;
}

export interface ProjectResolver {
  (cwd: string | null | undefined, fallback: string): ProjectInfo;
  /** Answers known from an earlier run: such a cwd is never looked at again (no folder is opened, no git is run). */
  seed(entries: ResolvedFolder[]): void;
  /** What this resolver asked git about and got an answer for (a blocked cwd is not in it, nor one git failed on), one entry per cwd. */
  learned(): ResolvedFolder[];
}

/**
 * A resolver that asks git once per cwd and once per repo root; make one per ingest run. It throws `BlockedPathError`
 * (once per cwd it asked about, remembered) for a directory that exists but may not be read.
 */
export function createProjectResolver(mayRunGit: () => boolean = () => true): ProjectResolver {
  const roots = new Map<string, Root | typeof BLOCKED>();
  const remotes = new Map<string, string | null | typeof NO_ANSWER>();
  const state: GitState = { may: mayRunGit, hung: false };
  const seeded = new Map<string, ResolvedFolder>();
  const asked: string[] = [];
  const resolver = (cwd: string | null | undefined, fallback: string): ProjectInfo => {
    if (typeof cwd !== "string" || cwd === "") return { projectRoot: fallback, gitRemote: null };
    const known = seeded.get(cwd);
    if (known !== undefined) {
      return known.projectRoot === null
        ? { projectRoot: fallback, gitRemote: null }
        : { projectRoot: known.projectRoot, gitRemote: known.gitRemote };
    }
    if (!roots.has(cwd)) {
      try {
        roots.set(cwd, gitRoot(cwd, state));
      } catch (error) {
        if (!(error instanceof BlockedPathError)) throw error;
        roots.set(cwd, BLOCKED);
      }
      asked.push(cwd);
    }
    const found = roots.get(cwd);
    if (found === BLOCKED) throw new BlockedPathError();
    const root = found?.root ?? null;
    if (root === null) return { projectRoot: fallback, gitRemote: null };
    if (!remotes.has(root)) remotes.set(root, found?.known ? readRemote(root, state) : NO_ANSWER);
    const remote = remotes.get(root);
    return { projectRoot: root, gitRemote: typeof remote === "string" ? remote : null };
  };
  resolver.seed = (entries: ResolvedFolder[]): void => {
    for (const entry of entries) seeded.set(entry.path, entry);
  };
  resolver.learned = (): ResolvedFolder[] =>
    asked.flatMap((cwd) => {
      const found = roots.get(cwd);
      if (found === BLOCKED || !found?.known) return [];
      const remote = found.root === null ? null : (remotes.get(found.root) ?? null);
      return remote === NO_ANSWER ? [] : [{ path: cwd, projectRoot: found.root, gitRemote: remote }];
    });
  return resolver;
}

/**
 * A remote's `pathMap` as a function: the longest matching remote prefix is replaced by its local prefix; a path no prefix
 * matches is returned unchanged (the resolver then falls back as it does for a folder that is gone). A prefix names a folder:
 * it matches that folder itself (`/home/alice` for `/home/alice/`) and everything under it, never a sibling that only starts
 * with the same letters (`/home/alicex`).
 */
export function pathMapper(pairs: readonly (readonly [string, string])[]): (path: string) => string {
  const folder = (prefix: string): string => (prefix.length > 1 ? prefix.replace(/\/+$/, "") : prefix);
  const longestFirst = pairs
    .map(([from, to]) => [folder(from), folder(to)] as const)
    .sort((a, b) => b[0].length - a[0].length);
  return (path) => {
    for (const [from, to] of longestFirst) {
      if (path === from) return to;
      const under = from === "/" ? from : `${from}/`;
      if (path.startsWith(under))
        return to === "/" ? `/${path.slice(under.length)}` : `${to}/${path.slice(under.length)}`;
    }
    return path;
  };
}

/** Claude Code's directory name for a path: every character outside A-Z, a-z, 0-9 becomes `-`. */
export function pathSlug(path: string): string {
  return path.replace(/[^A-Za-z0-9]/g, "-");
}
