import { readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ParsedFile, Source, SourceFile } from "../types.js";
import { PARSER_VERSION, parseHistory, parseTranscript, TOOL } from "./parse.js";
import { createProjectResolver, pathMapper } from "./project.js";

/** Told of a path that is there and may hold logs, and could not be looked into. Only "not there" is empty. */
type Unread = (path: string) => void;

function missed(path: string, error: unknown, unread: Unread): void {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") unread(path);
}

function entries(
  dir: string,
  unread: Unread,
): { name: string; path: string; kind: "folder" | "link" | "file" }[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).map((entry) => ({
      name: entry.name,
      path: join(dir, entry.name),
      kind: entry.isDirectory() ? "folder" : entry.isSymbolicLink() ? "link" : "file",
    }));
  } catch (error) {
    missed(dir, error, unread);
    return [];
  }
}

/** The folder behind a path, its links followed; null: nothing is there, or no folder. */
function folderAt(path: string, unread: Unread): string | null {
  try {
    return statSync(path).isDirectory() ? realpathSync(path) : null;
  } catch (error) {
    missed(path, error, unread);
    return null;
  }
}

function describe(path: string, unread: Unread): SourceFile | null {
  try {
    const stat = statSync(path);
    return stat.isFile() ? { path, size: stat.size, mtime: Math.floor(stat.mtimeMs) } : null;
  } catch (error) {
    missed(path, error, unread);
    return null;
  }
}

// A file is classified once, here, relative to the root it was found under: <root>/history.jsonl is the history and
// the slug of a transcript is its first directory under <root>/projects/. parse() trusts these tags.
interface ClaudeFile extends SourceFile {
  slug: string | null;
}

// history.jsonl, and every *.jsonl at any depth under projects/<slug>/ (session transcripts, subagents,
// subagents/workflows/<wf>/...). A link to a folder is followed, after every real folder, so that a folder keeps its own name;
// no folder is walked twice, whatever links to it, which also ends a loop.
function discoverFiles(root: string, tell: Unread = () => {}): SourceFile[] {
  const told = new Set<string>();
  const unread: Unread = (path) => {
    if (!told.has(path)) tell(path);
    told.add(path);
  };
  const tagged: { path: string; slug: string | null }[] = [{ path: join(root, "history.jsonl"), slug: null }];
  const walked = new Set<string>();
  const links: { path: string; slug: string }[] = [];
  const walk = (dir: string, slug: string | null): void => {
    const real = folderAt(dir, unread);
    if (real === null || walked.has(real)) return;
    walked.add(real);
    for (const entry of entries(dir, unread)) {
      const under = slug ?? entry.name;
      if (entry.kind === "folder") walk(entry.path, under);
      else if (entry.kind === "link" && folderAt(entry.path, unread) !== null)
        links.push({ path: entry.path, slug: under });
      else if (slug !== null && entry.name.endsWith(".jsonl")) tagged.push({ path: entry.path, slug });
    }
  };
  walk(join(root, "projects"), null);
  // a folder behind a link may hold links of its own: they join the end of the list
  for (const link of links) walk(link.path, link.slug);
  const files: ClaudeFile[] = [];
  for (const { path, slug } of tagged.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    const file = describe(path, unread);
    if (file !== null) files.push({ ...file, slug });
  }
  return files;
}

/**
 * One resolver per source object: git is asked once per cwd for the whole run. `pathMap` (a remote's) rewrites every cwd and
 * history project before it is stored or resolved. `mayRunGit`: the `gitGate` of the run, one for all its sources.
 */
export function createClaudeCodeSource(
  options: { pathMap?: readonly (readonly [string, string])[]; mayRunGit?: () => boolean } = {},
): Source {
  const resolve = createProjectResolver(options.mayRunGit);
  const mapPath = pathMapper(options.pathMap ?? []);
  return {
    name: TOOL,
    parserVersion: PARSER_VERSION,
    discover: discoverFiles,
    resolvedFolders: { seed: resolve.seed, learned: resolve.learned },
    parse(file: SourceFile): ParsedFile {
      const slug = (file as Partial<ClaudeFile>).slug;
      if (slug === undefined) throw new Error(`${file.path} was not discovered by the claude-code source`);
      return slug === null
        ? parseHistory(file, resolve, mapPath)
        : parseTranscript(file, slug, resolve, mapPath);
    },
  };
}
