import type { EventInput, PromptInput, RequestInput, SessionInput } from "../store/index.js";
import type { ResolvedFolder } from "../store/sources.js";

/** A file a source can read, with the facts the skip-list compares: size in bytes and mtime in whole milliseconds. */
export interface SourceFile {
  path: string;
  size: number;
  mtime: number;
}

/** Records that are whole JSON and that the source could not read: the mark of a changed log format. */
export interface NotUnderstood {
  records: number;
  /** the version of the tool that wrote the last of them, when they say */
  version: string | null;
}

/** Everything one file yields. `skippedLines` counts lines (or records) that were refused, never files. */
export interface ParsedFile {
  requests: RequestInput[];
  events: EventInput[];
  prompts: PromptInput[];
  sessions: SessionInput[];
  skippedLines: number;
  /** Those of `skippedLines` whose format the source does not know; absent when there is none. */
  notUnderstood?: NotUnderstood;
  /**
   * True when records were left out because a folder they name may not be read. The rest is stored; the file counts as blocked
   * and is not recorded, so a later run reads it again. For a file that holds many projects; any other throws `BlockedPathError`.
   */
  heldBack?: boolean;
}

/**
 * One AI tool whose local logs the meter reads. A source knows files and records, never the store's SQL and never a
 * sink: it returns the store's input types and the ingest step writes them.
 */
export interface Source {
  name: string;
  /** Raised when `parse` yields more of a file than it did: the next run then reads every known file once more. */
  parserVersion: number;
  /** `unread` is told every path that is there and could not be looked into: what it holds is missing from the list. */
  discover(root: string, unread?: (path: string) => void): SourceFile[];
  parse(file: SourceFile): ParsedFile;
  /**
   * Optional, for a source that resolves folders to projects: `seed` takes the answers of earlier runs before the first
   * `parse`, `learned` returns the new ones after the last; the ingest step reads and writes them (`resolved_folders`).
   */
  resolvedFolders?: { seed(entries: ResolvedFolder[]): void; learned(): ResolvedFolder[] };
}

/**
 * Thrown by `parse` when a file of one project names a folder that exists but may not be read (file modes, or macOS privacy protection
 * for a background job). The file is not recorded and nothing of it is stored, so a later run reads it again; a folder that
 * is merely gone is not an error. The message carries no path.
 */
export class BlockedPathError extends Error {
  constructor() {
    super("a folder named by the file exists but may not be read");
    this.name = "BlockedPathError";
  }
}
