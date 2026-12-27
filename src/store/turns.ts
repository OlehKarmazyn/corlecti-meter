import { readForks } from "./forks.js";
import type { Reader } from "./sources.js";

// The turns of a session, from the `turn` events. The rows are what each file holds, never corrected, so what they mean is
// said here: whose a copied turn is, where a turn begins that was typed during the one before it, and whether Claude Code's figure
// is the turn's own.

/** The events a fork or a continued session holds copies of. */
export type CopiedEvent = "turn" | "decision" | "compaction";

/** One turn of Claude Code: from what set it going to its end. */
export interface Turn {
  sessionId: string;
  startTs: string;
  endTs: string;
  wallMs: number;
  /** Claude Code's own figure of the time it worked; null unless `record` is `turn`: then it is not known */
  workedMs: number | null;
  /** what Claude Code's figure counts: this turn, a whole run of several turns, or `none`: there is no figure for this turn */
  record: "turn" | "run" | "none";
  /** Claude Code's word for who began it (`human`, `peer`, `task_notification`, ...); null: not said */
  origin: string | null;
  /** the sub-agents still running at its end (never background commands); null: not said */
  pendingBackground: number | null;
}

/** How much longer than the turn a figure may be and still be the turn's: the two are not measured at one moment. */
const FIGURE_MARGIN_MS = 5000;

/**
 * The session that ran what a transcript holds at a time: a fork and a continued session repeat what came before under their
 * own id. The links and their order are those by which `reconcileCopies` moves requests: forks first, then the continued
 * sessions, latest first. A link covers the time up to its last shared request: a copy cut off in a running turn has another
 * payload than the source, and is a copy still. After that time only an event with an equal payload is one: a refusal or an
 * API error is often the last thing before a fork, and no request follows it, while an equal time alone can be two turns that began
 * in one millisecond. All sessions that hold one event get the same answer. Without a link a session owns all it holds.
 * When the known links lead to two sources, the first in their order is taken, which may not be the one that has the requests.
 */
export function readOwners(reader: Reader): (sessionId: string, tsUtc: string, type: CopiedEvent) => string {
  const continued = reader.db
    .prepare(
      `SELECT session_id AS predecessor, json_extract(payload, '$.successorSessionId') AS successor, ts_utc
       FROM events WHERE type = 'continued_in' ORDER BY ts_utc DESC, session_id`,
    )
    .all()
    .map((link) => ({
      from: String(link.successor),
      to: String(link.predecessor),
      until: String(link.ts_utc),
    }));
  const links = [...readForks(reader).moves, ...continued].filter(({ from, to }) => from !== to);
  if (links.length === 0) return (sessionId) => sessionId;
  const linked = new Set(links.flatMap(({ from, to }) => [from, to]));
  /** type, time and session -> the payloads */
  const held = new Map<string, Set<string>>();
  for (const row of reader.db
    .prepare(
      "SELECT session_id, ts_utc, type, payload FROM events WHERE type IN ('turn', 'decision', 'compaction')",
    )
    .all()) {
    if (!linked.has(String(row.session_id))) continue;
    const key = `${row.type} ${row.ts_utc} ${row.session_id}`;
    held.set(key, (held.get(key) ?? new Set<string>()).add(String(row.payload)));
  }
  return (sessionId, tsUtc, type) => {
    if (!linked.has(sessionId)) return sessionId;
    const payloads = (session: string): string[] => [...(held.get(`${type} ${tsUtc} ${session}`) ?? [])];
    const holdsSame = (a: string, b: string): boolean => {
      const other = payloads(b);
      return payloads(a).some((payload) => other.includes(payload));
    };
    const covering = links.filter(({ from, to, until }) => tsUtc <= until || holdsSame(from, to));
    // everyone who has this event: up to the sources, and down to the copies that hold it, as a copy can know a better source
    const group = new Set([sessionId]);
    for (const session of group) {
      for (const { from, to } of covering) {
        if (from === session) group.add(to);
        else if (to === session && payloads(from).length > 0) group.add(from);
      }
    }
    const inGroup = covering.filter(({ from, to }) => group.has(from) && group.has(to));
    const copies = new Set(inGroup.map(({ from }) => from));
    const source = inGroup.find(({ to }) => !copies.has(to))?.to;
    // no source: a session alone, or links that lead round in a circle
    return source ?? [...group].reduce((least, id) => (id < least ? id : least));
  };
}

interface TurnRow {
  /** from the file of the session that ran the turn, not from a copy */
  own: boolean;
  openedTs: string;
  endTs: string;
  workedMs: number | null;
  origin: string | null;
  pendingBackground: number | null;
}

/**
 * The rows of one turn as one: the latest end, as the other files stopped before it. Its figure stays when the session that ran
 * the turn wrote it, or when all rows end there. Else the turn was cut off and went on in a continued session, whose figure
 * counts only from there: it does not cover the whole turn.
 */
function merged(rows: TurnRow[]): TurnRow {
  const endTs = rows.reduce((latest, row) => (row.endTs > latest ? row.endTs : latest), "");
  const last = rows.filter((row) => row.endTs === endTs);
  const figures = last.filter((row) => row.workedMs !== null);
  const best = figures.find((row) => row.own) ?? figures[0] ?? last[0] ?? (rows[0] as TurnRow);
  return best.own || last.length === rows.length ? best : { ...best, workedMs: null };
}

const byTime = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);

/**
 * The turns of these sessions, each session's in the order of their ends and never overlapping: a prompt typed while the turn
 * before was running starts when that one ends. A copied turn is with the session that ran it only. A session without turns is
 * not in the map.
 *
 * What a caller must not conclude:
 * - `wallMs` minus `workedMs` is not "waited for the person". A session that was killed in a turn and started again hours later
 *   is one turn over the whole pause, with the figure of the part after the restart.
 * - `workedMs` is not always work: a turn that holds only an API error counts the time of the retries. No request of the session
 *   lies in such a turn.
 */
export function readTurns(reader: Reader, sessionIds: readonly string[]): Map<string, Turn[]> {
  const asked = new Set(sessionIds);
  const ownerOf = readOwners(reader);
  /** session -> time of the opener -> the rows of that turn */
  const found = new Map<string, Map<string, TurnRow[]>>();
  for (const row of reader.db
    .prepare(
      `SELECT session_id, ts_utc, json_extract(payload, '$.endTs') AS end_ts, json_extract(payload, '$.workedMs') AS worked,
         json_extract(payload, '$.origin') AS origin, json_extract(payload, '$.pendingBackground') AS pending
       FROM events WHERE type = 'turn' ORDER BY ts_utc, session_id, payload, host_id`,
    )
    .all()) {
    const openedTs = String(row.ts_utc);
    const owner = ownerOf(String(row.session_id), openedTs, "turn");
    if (!asked.has(owner)) continue;
    const turn: TurnRow = {
      own: owner === String(row.session_id),
      openedTs,
      endTs: String(row.end_ts),
      workedMs: row.worked === null ? null : Number(row.worked),
      origin: row.origin === null ? null : String(row.origin),
      pendingBackground: row.pending === null ? null : Number(row.pending),
    };
    const turns = found.get(owner) ?? new Map<string, TurnRow[]>();
    turns.set(openedTs, [...(turns.get(openedTs) ?? []), turn]);
    found.set(owner, turns);
  }
  return new Map(
    [...found].map(([sessionId, turns]) => [sessionId, inOrder(sessionId, [...turns.values()].map(merged))]),
  );
}

function inOrder(sessionId: string, rows: TurnRow[]): Turn[] {
  rows.sort((a, b) => byTime(a.endTs, b.endTs) || byTime(a.openedTs, b.openedTs));
  let before = "";
  return rows.map(({ openedTs, endTs, workedMs: figure, origin, pendingBackground }) => {
    const free = openedTs > before ? openedTs : before;
    // a clock that was set back can put the opener after the end
    const startTs = free < endTs ? free : endTs;
    before = endTs;
    const wallMs = Date.parse(endTs) - Date.parse(startTs);
    const record = figure === null ? "none" : figure > wallMs + FIGURE_MARGIN_MS ? "run" : "turn";
    const workedMs = record === "turn" && figure !== null ? Math.min(figure, wallMs) : null;
    return { sessionId, startTs, endTs, wallMs, workedMs, record, origin, pendingBackground };
  });
}
