import type { Reader } from "./sources.js";
import { readUse } from "./summary.js";

/**
 * Every distinct project root the store knows, from its requests and its sessions (`null`: usage with no root, the project
 * `unknown`). The display names come from `projectNames` in `src/rollup/`, which also reads the cwds this store holds.
 */
export function readProjectRoots(reader: Reader): (string | null)[] {
  const roots = new Set<string | null>(
    readUse(reader, { keys: ["project"] }).map((r) => r.project_root ?? null),
  );
  for (const r of reader.db.prepare("SELECT DISTINCT project_root FROM sessions").all()) {
    roots.add(r.project_root === null ? null : String(r.project_root));
  }
  // none first, then by the bytes, as SQLite sorts a text
  return [...roots].sort((a, b) =>
    a === null ? -1 : b === null ? 1 : Buffer.compare(Buffer.from(a), Buffer.from(b)),
  );
}
