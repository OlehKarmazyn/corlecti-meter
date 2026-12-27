import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

// Gives the free pages of the file back to the disk: after the format changed the old rows are most of the file.

/** Set by a change of format that left out what the old rows held: until the VACUUM they are still in the free pages. */
export const COMPACT_META = "compact_due";

/** Whether the file is to be written anew: old rows are still in it, or more than half of its pages hold nothing. */
export function isCompactDue(db: DatabaseSync): boolean {
  const pages = (pragma: string): number =>
    Number(Object.values(db.prepare(`PRAGMA ${pragma}`).get() ?? {})[0]);
  if (pages("freelist_count") * 2 > pages("page_count")) return true;
  return (
    db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get() !==
      undefined && db.prepare("SELECT 1 AS found FROM meta WHERE key = ?").get(COMPACT_META) !== undefined
  );
}

/**
 * A wish, not a step: a busy database or a full disk leaves the file as it is, and nothing fails. A full sync tries again while
 * it is due. Never inside a transaction, and not with `temp_store = MEMORY`: a VACUUM writes a second copy.
 */
export function compact(db: DatabaseSync): void {
  try {
    if (!isCompactDue(db)) return;
    db.exec("VACUUM");
    db.prepare("DELETE FROM meta WHERE key = ?").run(COMPACT_META);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch {
    // the free pages are used again by what comes next
  }
}

/** `compact` on a connection of its own, for the end of a full sync: an open store sorts in memory, which a VACUUM must not. */
export function compactStore(path: string): void {
  if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) === 0) return;
  try {
    // looked at read-only first: a connection that may write removes the `-wal` when it is the last to close
    const look = new DatabaseSync(path, { readOnly: true });
    let due: boolean;
    try {
      due = isCompactDue(look);
    } finally {
      look.close();
    }
    if (!due) return;
    const db = new DatabaseSync(path);
    try {
      db.exec("PRAGMA busy_timeout = 5000");
      db.exec("PRAGMA temp_store = FILE");
      compact(db);
    } finally {
      db.close();
    }
  } catch {
    // a store that cannot be opened is what other stages of the run tell
  }
}
