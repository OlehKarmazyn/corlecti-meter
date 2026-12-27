import type { Reader } from "./sources.js";

// Which session started which, from the `started_by` events. A family is a session and everything it started from a program
// (`via: subprocess`, a `claude -p` of its own Bash), at every level: what one request of a person set off. A session that was
// launched in a window of its own is one the person sees, so it names its starter and stays a family of its own.

/** How a session was started by another one, or what it follows. */
export interface StartedBy {
  parentSessionId: string;
  /** Claude Code's word: `subprocess`, `launch`, `clear`, `resume`, or one this program does not know */
  via: string;
}

export interface Families {
  /** the session at the top of the family; a session without a starter is its own */
  rootOf(sessionId: string): string;
  /** the direct link of a session, `subprocess` before any other; null: none known */
  startedBy(sessionId: string): StartedBy | null;
}

const FOLDS = "subprocess";

/** The links of every host. A link that leads round in a circle ends at the smallest id of the circle, so all of it has one root. */
export function readFamilies(reader: Reader): Families {
  const links = new Map<string, StartedBy>();
  for (const row of reader.db
    .prepare(
      `SELECT session_id, json_extract(payload, '$.parentSessionId') AS parent, json_extract(payload, '$.via') AS via
       FROM events WHERE type = 'started_by' ORDER BY ts_utc, session_id, parent, via`,
    )
    .all()) {
    if (typeof row.parent !== "string" || typeof row.via !== "string") continue;
    const sessionId = String(row.session_id);
    const held = links.get(sessionId);
    if (held === undefined || (held.via !== FOLDS && row.via === FOLDS)) {
      links.set(sessionId, { parentSessionId: row.parent, via: row.via });
    }
  }
  const roots = new Map<string, string>();
  const rootOf = (sessionId: string): string => {
    const path = new Set<string>();
    let at = sessionId;
    let root = roots.get(at);
    while (root === undefined) {
      if (path.has(at)) {
        const met = [...path];
        root = met.slice(met.indexOf(at)).reduce((least, id) => (id < least ? id : least));
        break;
      }
      path.add(at);
      const link = links.get(at);
      if (link === undefined || link.via !== FOLDS) root = at;
      else {
        at = link.parentSessionId;
        root = roots.get(at);
      }
    }
    for (const id of path) roots.set(id, root);
    return root;
  };
  return { rootOf, startedBy: (sessionId) => links.get(sessionId) ?? null };
}

/**
 * Per session the newest request after `since` that the runs below it made, at every level: a session that only waits for its
 * `claude -p` runs is at work while they are.
 */
export function readWorkBelow(reader: Reader, since: string): Map<string, string> {
  const newest = new Map<string, string>();
  // The `+` keeps SQLite off the index by session: that one it would read from end to end, the one by time only from `since` on.
  const rows = reader.db
    .prepare("SELECT session_id, max(ts_utc) AS at FROM requests WHERE ts_utc > ? GROUP BY +session_id")
    .all(since);
  if (rows.length === 0) return newest;
  const families = readFamilies(reader);
  for (const row of rows) {
    const at = String(row.at);
    const seen = new Set([String(row.session_id)]);
    let link = families.startedBy(String(row.session_id));
    while (link !== null && link.via === FOLDS && !seen.has(link.parentSessionId)) {
      const above = link.parentSessionId;
      seen.add(above);
      if (at > (newest.get(above) ?? "")) newest.set(above, at);
      link = families.startedBy(above);
    }
  }
  return newest;
}
