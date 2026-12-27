import { type Families, readFamilies } from "./families.js";
import { readForks, readPredecessors } from "./forks.js";
import type { TokenSums } from "./pricing.js";
import type { Reader } from "./sources.js";
import { sessionsBeginning } from "./summary.js";
import { readOwners } from "./turns.js";

// The read queries of `meter session`: the sessions an id can mean, what each one started, its requests one by one, and what the
// events say of it: answers of a person, compactions, API errors.

/** The sessions the store knows whose id begins with these letters, or the one that has exactly this id. */
export function findSessions(reader: Reader, beginning: string): string[] {
  const recorded = reader.db
    // the value twice, not `?1`: node:sqlite of Node 22.15 cannot bind a numbered placeholder
    .prepare("SELECT session_id FROM sessions WHERE substr(session_id, 1, length(?)) = ?")
    .all(beginning, beginning)
    .map((row) => String(row.session_id));
  const ids = [...new Set([...recorded, ...sessionsBeginning(reader.db, beginning)])].sort();
  return ids.includes(beginning) ? [beginning] : ids;
}

/** Gives for a session every one it started from a program, and what those started, the nearest first; itself is not in it. */
export function sessionsBelow(reader: Reader, families: Families): (sessionId: string) => string[] {
  const children = new Map<string, string[]>();
  for (const row of reader.db
    .prepare("SELECT DISTINCT session_id FROM events WHERE type = 'started_by' ORDER BY session_id")
    .all()) {
    const child = String(row.session_id);
    const link = families.startedBy(child);
    if (link?.via !== "subprocess") continue;
    children.set(link.parentSessionId, [...(children.get(link.parentSessionId) ?? []), child]);
  }
  return (sessionId) => {
    const found = new Set([sessionId]);
    for (const id of found) for (const child of children.get(id) ?? []) found.add(child);
    found.delete(sessionId);
    return [...found];
  };
}

/** The same for one session, for a caller that has read no families. */
export function readSessionsBelow(reader: Reader, sessionId: string): string[] {
  return sessionsBelow(reader, readFamilies(reader))(sessionId);
}

/** One request as a session's breakdown needs it. */
export interface SessionRequest extends TokenSums {
  sessionId: string;
  tsUtc: string;
  projectRoot: string | null;
  model: string;
  /** null: the main thread */
  agentId: string | null;
  /** what kind of sub-agent it was */
  agentType: string | null;
}

/** Every request of these sessions, oldest first. */
export function readSessionRequests(reader: Reader, sessionIds: readonly string[]): SessionRequest[] {
  const statement = reader.db.prepare(
    `SELECT ts_utc, project_root, model, agent_id, attribution_agent, input, output, cache_read, cache_w5m, cache_w1h
     FROM requests WHERE session_id = ? ORDER BY ts_utc, id`,
  );
  return sessionIds
    .flatMap((sessionId) =>
      statement.all(sessionId).map((r) => ({
        sessionId,
        tsUtc: String(r.ts_utc),
        projectRoot: r.project_root === null ? null : String(r.project_root),
        model: String(r.model),
        agentId: r.agent_id === null ? null : String(r.agent_id),
        agentType: r.attribution_agent === null ? null : String(r.attribution_agent),
        input: Number(r.input),
        output: Number(r.output),
        cacheRead: Number(r.cache_read),
        cacheW5m: Number(r.cache_w5m),
        cacheW1h: Number(r.cache_w1h),
      })),
    )
    .sort((a, b) => (a.tsUtc === b.tsUtc ? 0 : a.tsUtc < b.tsUtc ? -1 : 1));
}

/** An answer of a person to a question, a plan or a permission. */
export interface Decision {
  sessionId: string;
  agentId: string | null;
  /** when the call was made; null: not known */
  askedTs: string | null;
  tsUtc: string;
  kind: "question" | "permission";
  /** null: a word this program does not know */
  answer: string | null;
}

/** An API error that Claude Code gave up on; `limit`: it was a limit of the plan. */
export interface ApiError {
  sessionId: string;
  tsUtc: string;
  error: string | null;
  status: number | null;
  limit: boolean;
}

/** What the events say of sessions. Each event is with the session that ran it: a copy in a fork is not counted again. */
export interface SessionEvents {
  ownerOf: ReturnType<typeof readOwners>;
  /** a session that begins as a copy of another: a fork, or one that continues it */
  isCopy(sessionId: string): boolean;
  decisions: Map<string, Decision[]>;
  compactions: Map<string, number>;
  errors: Map<string, ApiError[]>;
}

const add = <T>(map: Map<string, T[]>, key: string, value: T): void => {
  const held = map.get(key);
  if (held === undefined) map.set(key, [value]);
  else held.push(value);
};

export function readSessionEvents(reader: Reader): SessionEvents {
  const ownerOf = readOwners(reader);
  const rows = (types: string): { type: string; sessionId: string; tsUtc: string; payload: string }[] =>
    reader.db
      .prepare(
        `SELECT DISTINCT type, session_id, ts_utc, payload FROM events WHERE type IN (${types}) AND session_id <> ''
         ORDER BY ts_utc, session_id, type, payload`,
      )
      .all()
      .map((row) => ({
        type: String(row.type),
        sessionId: String(row.session_id),
        tsUtc: String(row.ts_utc),
        payload: String(row.payload),
      }));

  const decisions: SessionEvents["decisions"] = new Map();
  const compactions: SessionEvents["compactions"] = new Map();
  const seen = new Set<string>();
  for (const { type, sessionId, tsUtc, payload } of rows("'decision', 'compaction'")) {
    const owner = ownerOf(sessionId, tsUtc, type === "decision" ? "decision" : "compaction");
    const key = JSON.stringify([type, owner, tsUtc, payload]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (type === "compaction") {
      compactions.set(owner, (compactions.get(owner) ?? 0) + 1);
      continue;
    }
    const said = JSON.parse(payload) as Partial<Record<string, unknown>>;
    const word = (value: unknown): string | null => (typeof value === "string" ? value : null);
    add(decisions, owner, {
      sessionId: owner,
      agentId: word(said.agentId),
      askedTs: word(said.askedTs),
      tsUtc,
      kind: said.kind === "question" ? "question" : "permission",
      answer: word(said.answer),
    });
  }

  // session -> the sessions it holds copies of
  const sources = new Map<string, string[]>();
  for (const { from, to } of readForks(reader).moves) add(sources, from, to);
  for (const [successor, predecessor] of readPredecessors(reader)) add(sources, successor, predecessor);
  const marked = new Set(rows("'forked_from'").map(({ sessionId }) => sessionId));

  // An error is no event that `readOwners` knows by its payload, and it is often the last thing before a fork, where no shared
  // request follows it. So an equal one in a source is the source's, at any time.
  const errorRows = rows("'api_error', 'rate_limit_429'");
  const held = new Set(
    errorRows.map((row) => JSON.stringify([row.type, row.sessionId, row.tsUtc, row.payload])),
  );
  const errors: SessionEvents["errors"] = new Map();
  for (const { type, sessionId, tsUtc, payload } of errorRows) {
    const above = new Set(sources.get(sessionId) ?? []);
    for (const source of above) for (const next of sources.get(source) ?? []) above.add(next);
    above.delete(sessionId);
    if ([...above].some((source) => held.has(JSON.stringify([type, source, tsUtc, payload])))) continue;
    if (ownerOf(sessionId, tsUtc, "turn") !== sessionId) continue;
    const said = JSON.parse(payload) as { apiErrorStatus?: unknown; error?: unknown };
    const limit = type === "rate_limit_429";
    const status = limit ? 429 : typeof said.apiErrorStatus === "number" ? said.apiErrorStatus : null;
    const error = limit ? "rate_limit" : typeof said.error === "string" ? said.error : null;
    // rows of an old version that say nothing: they were no errors
    if (status === null && error === null) continue;
    add(errors, sessionId, { sessionId, tsUtc, error, status, limit });
  }
  return {
    ownerOf,
    isCopy: (sessionId) => sources.has(sessionId) || marked.has(sessionId),
    decisions,
    compactions,
    errors,
  };
}

/** When a person typed something into a session. */
export function readPromptTimes(reader: Reader, sessionId: string): string[] {
  return reader.db
    .prepare("SELECT DISTINCT ts_utc FROM prompts WHERE session_id = ? ORDER BY ts_utc")
    .all(sessionId)
    .map((row) => String(row.ts_utc));
}
