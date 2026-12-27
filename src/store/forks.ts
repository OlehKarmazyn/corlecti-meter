import { insertEvents, type Store } from "./index.js";
import type { Reader } from "./sources.js";

// Forked sessions. A fork (`/branch`, `--fork-session`, the Agent SDK's forkSession) is a new session whose transcript repeats
// its source's requests under the new session id, and whose cost figure restores the source's. A request has one row, so what
// tells a fork is kept as two events, written while the files are read:
//   shared_requests  two sessions whose files hold the same requests, and the time of the last one they share
//   forked_from      a session whose file is marked as a fork; it only says which of the two is the copy
// The rule is safe for the total whichever session is taken for the source: one session of the group keeps its figure and the
// shared requests, every other one is priced from the requests it alone made.

/** Two sessions whose transcripts hold the same requests; `until` is the time of the last shared one. */
export interface SharedRequests {
  sessions: [string, string];
  until: string;
}

/** Kept with the two ids in one order, so that reading the files again, in any order, adds no row. */
export function insertSharedRequests(
  store: Store,
  shared: readonly SharedRequests[],
  hostId: string = store.hostId,
): void {
  const rows = shared.map(({ sessions, until }) => {
    const [sessionId, withSessionId] = [...sessions].sort();
    return { type: "shared_requests", tsUtc: until, sessionId: sessionId ?? "", payload: { withSessionId } };
  });
  if (rows.length > 0) insertEvents(store, rows, hostId);
}

/** successor -> predecessor, of every `continued_in` event; the latest event of a successor wins. */
export function readPredecessors(reader: Reader): Map<string, string> {
  const predecessorOf = new Map<string, string>();
  for (const link of reader.db
    .prepare(
      `SELECT session_id AS predecessor, json_extract(payload, '$.successorSessionId') AS successor
       FROM events WHERE type = 'continued_in' ORDER BY ts_utc, session_id`,
    )
    .all()) {
    if (typeof link.successor === "string" && link.successor !== String(link.predecessor)) {
      predecessorOf.set(link.successor, String(link.predecessor));
    }
  }
  return predecessorOf;
}

function readShared(reader: Reader): SharedRequests[] {
  return reader.db
    .prepare(
      `SELECT session_id, json_extract(payload, '$.withSessionId') AS other, ts_utc
       FROM events WHERE type = 'shared_requests' ORDER BY ts_utc, session_id, other`,
    )
    .all()
    .map((row) => ({ sessions: [String(row.session_id), String(row.other)], until: String(row.ts_utc) }));
}

export interface Forks {
  /** the sessions that keep no figure of their own: Claude Code's holds the source's cost again */
  copies: ReadonlySet<string>;
  /** rows to move, in this order: the requests of `from` up to `until` were made by `to` */
  moves: { from: string; to: string; until: string }[];
}

/**
 * What the events say about forks. A session and the ones that continue it (`continued_in`) are one conversation: they share
 * requests and are no fork of each other. Conversations that share requests make a group, and one of a group is its source: one
 * that carries no fork mark before one that does, then one that a mark names, then the smaller id.
 */
export function readForks(reader: Reader): Forks {
  const shared = readShared(reader);
  if (shared.length === 0) return { copies: new Set(), moves: [] };
  const predecessorOf = readPredecessors(reader);
  /** the first session of the conversation */
  const headOf = (session: string): string => {
    const seen = new Set([session]);
    let head = session;
    for (;;) {
      const before = predecessorOf.get(head);
      if (before === undefined || seen.has(before)) return head;
      seen.add(before);
      head = before;
    }
  };
  const marked = new Set<string>();
  const named = new Set<string>();
  for (const row of reader.db
    .prepare(
      `SELECT session_id, json_extract(payload, '$.sourceSessionId') AS source FROM events WHERE type = 'forked_from'`,
    )
    .all()) {
    marked.add(String(row.session_id));
    if (typeof row.source === "string") named.add(headOf(row.source));
  }
  const rank = (head: string): string => `${marked.has(head) ? 1 : 0}${named.has(head) ? 0 : 1}${head}`;
  const better = (a: string, b: string): boolean => rank(a) < rank(b);

  // groups of conversations: each points at a better one of its group, the best at itself
  const parent = new Map<string, string>();
  const sourceOf = (head: string): string => {
    let at = head;
    for (let next = parent.get(at); next !== undefined && next !== at; next = parent.get(at)) at = next;
    return at;
  };
  const moves: (Forks["moves"][number] & { rank: string })[] = [];
  const heads = new Map<string, string>();
  for (const { sessions, until } of shared) {
    const [a, b] = sessions;
    const [headA, headB] = [headOf(a), headOf(b)];
    heads.set(a, headA).set(b, headB);
    if (headA === headB) continue;
    const [sourceA, sourceB] = [sourceOf(headA), sourceOf(headB)];
    if (sourceA !== sourceB) {
      if (better(sourceA, sourceB)) parent.set(sourceB, sourceA);
      else parent.set(sourceA, sourceB);
    }
    const [from, to] = better(headA, headB) ? [b, a] : [a, b];
    moves.push({ from, to, until, rank: rank(headOf(to)) });
  }
  // earliest shared stretch first, and to the best session first: what the source ran is on it before a copy of it is asked
  moves.sort((x, y) => (x.until === y.until ? (x.rank < y.rank ? -1 : 1) : x.until < y.until ? -1 : 1));

  const copies = new Set<string>();
  for (const [session, head] of heads) if (sourceOf(head) !== head) copies.add(session);
  // a session that goes on from a copy restores the copied figure too, also when it shares no request itself
  for (const successor of predecessorOf.keys()) {
    const head = headOf(successor);
    if (sourceOf(head) !== head) copies.add(successor);
  }
  return { copies, moves: moves.map(({ from, to, until }) => ({ from, to, until })) };
}
