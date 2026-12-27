import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isPlainSessionId } from "../../contract/session-id.js";
import { forEachLine } from "./lines.js";

// The name of a session, read from its transcript when a person asks for it. It can hold their words, so nothing here is stored.

/** The transcript of a session on this Mac; null: there is none. */
export function transcriptOf(root: string, sessionId: string): string | null {
  if (!isPlainSessionId(sessionId)) return null;
  const projects = join(root, "projects");
  try {
    for (const slug of readdirSync(projects)) {
      const path = join(projects, slug, `${sessionId}.jsonl`);
      if (existsSync(path)) return path;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * The name a person gave the session, else the one Claude Code made up; the newest of each counts. Null: it has none, or its
 * transcript is not on this Mac.
 */
export function readSessionTitle(root: string, sessionId: string): string | null {
  const path = transcriptOf(root, sessionId);
  if (path === null) return null;
  let own: string | null = null;
  let made: string | null = null;
  try {
    forEachLine(path, (line) => {
      if (!line.includes('Title"')) return;
      let record: { type?: unknown; customTitle?: unknown; aiTitle?: unknown } | null;
      try {
        record = JSON.parse(line);
      } catch {
        return;
      }
      if (record?.type === "custom-title" && typeof record.customTitle === "string") own = record.customTitle;
      if (record?.type === "ai-title" && typeof record.aiTitle === "string") made = record.aiTitle;
    });
  } catch {
    return null;
  }
  return own || made || null;
}
