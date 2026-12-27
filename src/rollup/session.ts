import type { Config } from "../config/index.js";
import {
  SESSION_SCHEMA,
  type SessionAgent,
  type SessionCache,
  type SessionCall,
  type SessionCalls,
  type SessionErrors,
  type SessionHeaviest,
  type SessionName,
  type SessionObject,
  type SessionPart,
  type SessionRun,
  type SessionSleep,
  type SessionStep,
  type SessionStreak,
  type SessionTime,
  type SessionTurns,
  type SessionWindow,
} from "../contract/session.js";
import type { WindowObject } from "../contract/window.js";
import { priceOf, totalTokens } from "../pricing/cost.js";
import { type Families, readFamilies } from "../store/families.js";
import { readLastIngestAt } from "../store/rollup.js";
import {
  type Decision,
  readPromptTimes,
  readSessionEvents,
  readSessionRequests,
  type SessionEvents,
  type SessionRequest,
  sessionsBelow,
} from "../store/session.js";
import type { Reader } from "../store/sources.js";
import { readTurns, type Turn } from "../store/turns.js";
import { readSessionHeads } from "../store/window.js";
import { largestRemainder, totalCents } from "./cents.js";
import { projectNames, publishedModel } from "./names.js";
import { readSnapshot, type Snapshot } from "./read.js";
import { clip, difference, length, type Span, union } from "./spans.js";
import {
  type Cell,
  costCells,
  explainWindows,
  type FiveHourWindow,
  fiveHourWindows,
  measuredMinutes,
  weightOf,
} from "./window.js";

// What one session did with its time and money, together with every session it started from a program. The cost is the one of
// `costCells`, cut to single requests; the points are the ones `meter window` gives the same sessions, shared out inside each
// window by cost, so they are estimates like those.

const MINUTE_MS = 60_000;
const STEPS = 48;

export type SessionConfig = Pick<Config, "timezone" | "aliases" | "groups"> & {
  sources?: { claudeCode: { enabled: boolean } };
};

// What the transcripts say, as plain data that the caller has read: this folder knows no log format. Epoch milliseconds.

export interface CallDetail {
  id: string;
  tool: string;
  /** it asks a person something and never runs */
  question: boolean;
  startedAt: number;
  startedRunningAt: number | null;
  /** the log itself says when it began to run */
  startSaid: boolean;
  endedAt: number | null;
  outcome: SessionCall["outcome"];
  repeated: boolean;
  repeatedAfterFailure: boolean;
  overOwnLimit: boolean;
}

export interface ThreadDetail {
  /** null: the main thread */
  agentId: string | null;
  calls: readonly CallDetail[];
  active: readonly Span[];
  /** the part of `active` in which the model was at work */
  waitedForModel: readonly Span[];
  backgrounds: readonly { id: string; kind: "command" | "monitor"; at: number }[];
  backgroundEnds: readonly { id: string; at: number }[];
  wakeUps: readonly { at: number; dueAt: number }[];
}

export interface SessionDetail {
  threads: readonly ThreadDetail[];
  retryMs: number | null;
}

/** `details`: of the session and of those below it, by id. One that is not there, or null, has no transcript here. */
export interface AskedSession {
  sessionId: string;
  details: ReadonlyMap<string, SessionDetail | null>;
}

export interface SessionContext {
  now: string;
  home: string;
  /** with every call, and the longest runs of calls */
  calls?: boolean;
  /** what the caller has read already */
  snapshot?: Snapshot;
  windows?: readonly WindowObject[];
}

const iso = (ms: number): string => new Date(ms).toISOString();
const minuteOf = (tsUtc: string): number => Math.floor(Date.parse(tsUtc) / MINUTE_MS) * MINUTE_MS;

// ---- the cache ---------------------------------------------------------------------------------------------------------

type CacheKind = "5m" | "1h";
const CACHE_LIVES_MS: Readonly<Record<CacheKind, number>> = { "5m": 5 * MINUTE_MS, "1h": 60 * MINUTE_MS };

/**
 * How many cached tokens a request no longer found because its thread had paused for longer than the cache lives; 0: the cache had
 * not run out. A cache is also lost for other reasons, after shorter pauses too: those are not this. After a long pause most of it
 * can still be there, so less than half has to be read.
 */
export function cacheRanOut(
  before: { tsUtc: string; cacheRead: number; cacheW5m: number; cacheW1h: number },
  request: { tsUtc: string; cacheRead: number },
  cache: CacheKind,
): number {
  const held = before.cacheRead + before.cacheW5m + before.cacheW1h;
  const pause = Date.parse(request.tsUtc) - Date.parse(before.tsUtc);
  return pause > CACHE_LIVES_MS[cache] && request.cacheRead < held / 2 ? held - request.cacheRead : 0;
}

export interface Rewrite {
  cache: CacheKind;
  tokens: number;
  /** since the request before it in its thread */
  pauseMs: number;
}

/** The requests that wrote again what had run out. The cache of a thread is the kind it wrote last. */
export function rewritesOf(requests: readonly SessionRequest[]): Map<SessionRequest, Rewrite> {
  const found = new Map<SessionRequest, Rewrite>();
  const threads = new Map<string, { before: SessionRequest; cache: CacheKind }>();
  for (const request of requests) {
    const thread = threadKey(request.sessionId, request.agentId);
    const known = threads.get(thread);
    const cache = known?.cache ?? (request.agentId === null ? "1h" : "5m");
    if (known !== undefined) {
      const lost = cacheRanOut(known.before, request, cache);
      const tokens = Math.min(lost, request.cacheW5m + request.cacheW1h);
      const pauseMs = Date.parse(request.tsUtc) - Date.parse(known.before.tsUtc);
      if (tokens > 0) found.set(request, { cache, tokens, pauseMs });
    }
    const wrote = request.cacheW1h > 0 ? "1h" : request.cacheW5m > 0 ? "5m" : cache;
    threads.set(thread, { before: request, cache: wrote });
  }
  return found;
}

const threadKey = (sessionId: string, agentId: string | null): string => JSON.stringify([sessionId, agentId]);

// ---- one request with its cost -----------------------------------------------------------------------------------------

/** A request with its part of the cost of its session. */
export interface Piece {
  request: SessionRequest;
  costUsd: number;
  /** whether the cost says anything: false for a model without a price */
  priced: boolean;
  /** the 5-hour windows (their index) whose figure this work moved */
  measuredIn: number[];
  /** the window it lies in; null: none that has a reading */
  window: number | null;
  rewrite: Rewrite | null;
}

/** The cells of `costCells` by what a request says of itself. */
export interface CellIndex {
  cells: Map<string, Cell>;
  hosts: Map<string, string>;
}

const cellKey = (
  r: Pick<SessionRequest, "sessionId" | "projectRoot" | "model">,
  at: number,
  agent: boolean,
): string => JSON.stringify([r.sessionId, r.projectRoot, r.model, at, agent]);

/** The cells from one minute to another, `end` not included (epoch ms): read once for all sessions in between. */
export function cellIndex(reader: Reader, snapshot: Snapshot, from: number, end: number): CellIndex {
  const { cells, hosts } = costCells(reader, snapshot, from, end);
  return {
    cells: new Map(cells.map((cell) => [cellKey(cell, Date.parse(cell.minute), cell.subagent), cell])),
    hosts,
  };
}

/** The cells of all these requests; none without one. */
function cellsOfRequests(reader: Reader, snapshot: Snapshot, requests: readonly SessionRequest[]): CellIndex {
  const minutes = requests.map((request) => minuteOf(request.tsUtc));
  const least = minutes.reduce((a, b) => Math.min(a, b), Number.POSITIVE_INFINITY);
  const most = minutes.reduce((a, b) => Math.max(a, b), Number.NEGATIVE_INFINITY);
  return minutes.length === 0
    ? { cells: new Map(), hosts: new Map() }
    : cellIndex(reader, snapshot, least, most + MINUTE_MS);
}

/** The cells cut to the requests they are made of, by the weight that made them. `requests`: all of a session or none of it. */
export function costOfRequests(
  requests: readonly SessionRequest[],
  { cells }: CellIndex,
): Map<SessionRequest, { costUsd: number; priced: boolean }> {
  const costs = new Map<SessionRequest, { costUsd: number; priced: boolean }>();
  const keyOf = (r: SessionRequest): string => cellKey(r, minuteOf(r.tsUtc), r.agentId !== null);
  const sums = new Map<string, { weight: number; requests: number }>();
  for (const request of requests) {
    const sum = sums.get(keyOf(request)) ?? { weight: 0, requests: 0 };
    sum.weight += weightOf(request, request.tsUtc);
    sum.requests += 1;
    sums.set(keyOf(request), sum);
  }
  for (const request of requests) {
    const cell = cells.get(keyOf(request));
    const sum = sums.get(keyOf(request)) ?? { weight: 0, requests: 1 };
    const part = sum.weight > 0 ? weightOf(request, request.tsUtc) / sum.weight : 1 / sum.requests;
    costs.set(request, {
      costUsd: (cell?.costUsd ?? 0) * part,
      priced: cell !== undefined && cell.unpricedTokens === 0,
    });
  }
  return costs;
}

/** What some requests wrote into the cache, what of it they wrote again after it had run out, and what that cost. */
export function cacheOf(
  group: readonly Pick<Piece, "request" | "costUsd" | "priced" | "rewrite">[],
): SessionCache {
  const again = group.filter((piece) => piece.rewrite !== null);
  const tokens = (cache: CacheKind): number =>
    again.reduce((sum, { rewrite }) => sum + (rewrite?.cache === cache ? rewrite.tokens : 0), 0);
  let rewritten = 0;
  let extra = 0;
  let known = again.length === 0;
  for (const { request, costUsd, priced, rewrite } of again) {
    const price = priceOf(request.model, request.tsUtc);
    const logged = weightOf(request, request.tsUtc);
    if (price === null || rewrite === null || !priced || !(logged > 0)) continue;
    const write = rewrite.cache === "1h" ? price.cacheW1h : price.cacheW5m;
    // a million tokens at list price, as the part of the request's cost that they are of its logged cost
    const scale = (rewrite.tokens / 1_000_000 / logged) * costUsd;
    rewritten += write * scale;
    extra += (write - price.cacheRead) * scale;
    known = true;
  }
  return {
    write_5m: group.reduce((sum, { request }) => sum + request.cacheW5m, 0),
    write_1h: group.reduce((sum, { request }) => sum + request.cacheW1h, 0),
    rewrites: again.length,
    rewritten_5m: tokens("5m"),
    rewritten_1h: tokens("1h"),
    rewritten_usd: known ? totalCents([rewritten]) / 100 : null,
    rewarm_extra_usd: known ? totalCents([extra]) / 100 : null,
  };
}

// ---- rounding ----------------------------------------------------------------------------------------------------------

/** What a group of requests adds up to, unrounded. */
interface Tally {
  costUsd: number;
  requests: number;
  priced: boolean;
  /** whether anything with a price moved a figure of the limit */
  measured: boolean;
}

function tallyOf(pieces: readonly Piece[]): Tally {
  return {
    costUsd: pieces.reduce((sum, piece) => sum + piece.costUsd, 0),
    requests: pieces.length,
    priced: pieces.some((piece) => piece.priced),
    measured: pieces.some((piece) => piece.priced && piece.measuredIn.length > 0),
  };
}

/** Cents as dollars; null when there was work and nothing of it has a price. */
const usd = (cents: number | undefined, tally: Pick<Tally, "requests" | "priced">): number | null =>
  tally.requests > 0 && !tally.priced ? null : (cents ?? 0) / 100;

/** Whole cents for each group, adding up to `cents`. */
const centsOf = (tallies: readonly Tally[], cents: number): number[] =>
  largestRemainder(
    tallies.map((tally) => tally.costUsd),
    cents,
  );

/** `whole` tenths of a point shared out by `parts`, so that they add up to it. */
function shareOut(whole: number, parts: readonly number[]): number[] {
  const sum = parts.reduce((a, b) => a + b, 0);
  if (!(sum > 0)) return parts.map(() => 0);
  return largestRemainder(
    parts.map((part) => (whole * part) / sum / 100),
    whole,
  );
}

function groupBy<T, K>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const held = groups.get(keyOf(item));
    if (held === undefined) groups.set(keyOf(item), [item]);
    else held.push(item);
  }
  return groups;
}

// ---- one session -------------------------------------------------------------------------------------------------------

/** What all sessions of one call share, read once. */
interface Shared {
  reader: Reader;
  config: SessionConfig;
  now: string;
  home: string;
  snapshot: Snapshot;
  families: Families;
  events: SessionEvents;
  /** the turns of the sessions asked for */
  turns: Map<string, Turn[]>;
  /** the cost of every minute from the first request of them all to the last */
  cells: CellIndex;
  logsReadAt: string | null;
  /** the windows with work of any of the sessions, oldest first */
  windows: { span: FiveHourWindow; object: WindowObject; measured: (minute: number) => boolean }[];
}

/** One session asked for with everything below it. */
interface Family {
  sessionId: string;
  details: AskedSession["details"];
  /** the sessions it started from a program, the nearest first */
  below: string[];
  /** of all of them, oldest first */
  requests: SessionRequest[];
}

const inWindow = (window: { startsAt: string; resetsAt: string }, minute: number): boolean =>
  minute >= Date.parse(window.startsAt) && minute < Date.parse(window.resetsAt);

/** The pieces of a family with what every part of the answer is made of. */
interface Account {
  family: Family;
  pieces: Piece[];
  hosts: Map<string, string>;
  /** in cents: all of it */
  total: number;
  tally: Tally;
  /** the main thread, the sub-agents and the runs: everything smaller is cut from these three */
  parts: Record<Part, { pieces: Piece[]; tally: Tally; cents: number }>;
  /** the points of each thread, in tenths */
  threadPoints: Map<string, number>;
  /** the points of each group of `keyOf`, in tenths, added over the windows */
  pointsBy(keyOf: (piece: Piece) => string): Map<string, number>;
}

function accountOf(shared: Shared, family: Family): Account {
  const { requests } = family;
  const costs = costOfRequests(requests, shared.cells);
  const rewrites = rewritesOf(requests);
  const pieces = requests.map((request): Piece => {
    const minute = minuteOf(request.tsUtc);
    const cost = costs.get(request) ?? { costUsd: 0, priced: false };
    const holding = shared.windows.flatMap(({ span }, i) => (inWindow(span, minute) ? [i] : []));
    return {
      request,
      ...cost,
      window: holding[0] ?? null,
      measuredIn: holding.filter((i) => shared.windows[i]?.measured(minute)),
      rewrite: rewrites.get(request) ?? null,
    };
  });
  const tally = tallyOf(pieces);

  const pointsBy: Account["pointsBy"] = (keyOf) => {
    const points = new Map<string, number>();
    for (const [i, { object }] of shared.windows.entries()) {
      const measured = groupBy(
        pieces.filter((piece) => piece.measuredIn.includes(i)),
        (piece) => piece.request.sessionId,
      );
      for (const session of object.families.flatMap((member) => member.sessions)) {
        const groups = [...groupBy(measured.get(session.session_id) ?? [], keyOf)];
        const shares = shareOut(
          Math.round((session.points ?? 0) * 10),
          groups.map(([, group]) => tallyOf(group).costUsd),
        );
        for (const [k, [key]] of groups.entries()) points.set(key, (points.get(key) ?? 0) + (shares[k] ?? 0));
      }
    }
    return points;
  };

  const total = totalCents([tally.costUsd]);
  const byPart = groupBy(pieces, (piece) => partOf(piece, family.sessionId));
  const tallies = PARTS.map((part) => tallyOf(byPart.get(part) ?? []));
  const cents = centsOf(tallies, total);
  const [main, subagents, runs] = PARTS.map((part, i) => ({
    pieces: byPart.get(part) ?? [],
    tally: tallies[i] as Tally,
    cents: cents[i] ?? 0,
  })) as [Account["parts"]["main"], Account["parts"]["main"], Account["parts"]["main"]];
  return {
    family,
    pieces,
    hosts: shared.cells.hosts,
    total,
    tally,
    parts: { main, subagents, runs },
    threadPoints: pointsBy(threadOf),
    pointsBy,
  };
}

const threadOf = (piece: Piece): string => threadKey(piece.request.sessionId, piece.request.agentId);

/** The points of some threads together, in tenths. */
const pointsOfThreads = (account: Account, pieces: readonly Piece[]): number =>
  [...new Set(pieces.map(threadOf))].reduce((sum, key) => sum + (account.threadPoints.get(key) ?? 0), 0);

const pointsOf = (tenths: number | undefined, tally: Tally): number | null =>
  tally.measured ? (tenths ?? 0) / 10 : null;

const PARTS = ["main", "subagents", "runs"] as const;
type Part = (typeof PARTS)[number];

/** Which of the three parts a request is of. */
const partOf = (piece: Piece, sessionId: string): Part =>
  piece.request.sessionId !== sessionId ? "runs" : piece.request.agentId === null ? "main" : "subagents";

/** The shortest step of which at most 48 have a request. */
function stepMinutes(requests: readonly SessionRequest[]): number {
  const steps = [5, 10, 15, 30, 60];
  for (;;) {
    const minutes = steps.shift() ?? 60;
    const size = minutes * MINUTE_MS;
    if (new Set(requests.map((r) => Math.floor(Date.parse(r.tsUtc) / size))).size <= STEPS) return minutes;
    if (steps.length === 0) steps.push(minutes * 2);
  }
}

function namesOf(shared: Shared, account: Account): (sessionId: string) => SessionName {
  const { reader, config, home, snapshot, families } = shared;
  const ids = [account.family.sessionId, ...account.family.below];
  const heads = readSessionHeads(reader, ids);
  const rootOfRequests = new Map<string, string | null>();
  for (const { sessionId, projectRoot } of account.family.requests) {
    if (!rootOfRequests.has(sessionId)) rootOfRequests.set(sessionId, projectRoot);
  }
  const projectOf = (id: string): string | null =>
    heads.get(id)?.projectRoot ?? rootOfRequests.get(id) ?? null;
  const names = projectNames(new Set(ids.map(projectOf)), snapshot.projectCwds, config, home);
  return (id) => {
    const link = families.startedBy(id);
    return {
      session_id: id,
      project: names.get(projectOf(id)) ?? "unknown",
      host: account.hosts.get(id) ?? null,
      started_at: heads.get(id)?.startedAt ?? null,
      started_by: link === null ? null : { session_id: link.parentSessionId, via: link.via },
    };
  };
}

function costsOf(shared: Shared, account: Account) {
  const { family, pieces, tally, total } = account;
  const { sessionId, requests } = family;
  const part = (name: Part): SessionPart => {
    const own = account.parts[name];
    return {
      cost_usd: usd(own.cents, own.tally),
      points: pointsOf(pointsOfThreads(account, own.pieces), own.tally),
      requests: own.tally.requests,
      cache: cacheOf(own.pieces),
    };
  };

  const minutes = stepMinutes(requests);
  const stepOf = (piece: Piece): number => {
    const size = minutes * MINUTE_MS;
    return Math.floor(Date.parse(piece.request.tsUtc) / size) * size;
  };
  const byStep = [...groupBy(pieces, stepOf)];
  const stepPoints = account.pointsBy((piece) => String(stepOf(piece)));
  const stepTallies = byStep.map(([, group]) => tallyOf(group));
  const stepCents = centsOf(stepTallies, total);
  const steps = byStep.map(([from, group], i): SessionStep => {
    const own = stepTallies[i] as Tally;
    const inside = groupBy(group, (piece) => partOf(piece, sessionId));
    const tallies = PARTS.map((name) => tallyOf(inside.get(name) ?? []));
    const cents = centsOf(tallies, stepCents[i] ?? 0);
    const [mainUsd, subagentsUsd, runsUsd] = tallies.map((own, k) => usd(cents[k], own));
    return {
      from: iso(from),
      cost_usd: usd(stepCents[i], own),
      points: pointsOf(stepPoints.get(String(from)), own),
      main_usd: mainUsd ?? null,
      subagents_usd: subagentsUsd ?? null,
      runs_usd: runsUsd ?? null,
    };
  });

  const byModel = [...groupBy(pieces, (piece) => publishedModel(piece.request.model))];
  const modelCents = centsOf(
    byModel.map(([, group]) => tallyOf(group)),
    total,
  );
  const models = byModel
    .map(([model, group], i) => ({
      model,
      cost_usd: usd(modelCents[i], tallyOf(group)),
      requests: group.length,
    }))
    .sort(
      (a, b) => (b.cost_usd ?? 0) - (a.cost_usd ?? 0) || b.requests - a.requests || byText(a.model, b.model),
    );

  const { windows, outside } = windowsOf(shared, account);
  return {
    use: {
      cost_usd: usd(total, tally),
      points: tally.measured ? sumTenths(windows.map((window) => window.points)) : null,
      requests: requests.length,
      sessions: countedSessions(family).length,
      sub_agents: subAgentsOf(requests),
      unpriced_tokens: pieces.reduce((sum, p) => sum + (p.priced ? 0 : totalTokens(p.request)), 0),
      compactions: [sessionId, ...family.below].reduce(
        (sum, id) => sum + (shared.events.compactions.get(id) ?? 0),
        0,
      ),
    },
    windows,
    cost_outside_windows_usd: outside,
    parts: { main: part("main"), subagents: part("subagents"), runs: part("runs") },
    models,
    step_minutes: minutes,
    steps,
  };
}

/** The session asked for, and those below it that have a request. */
function countedSessions({ sessionId, below, requests }: Family): string[] {
  const worked = new Set(requests.map((request) => request.sessionId));
  return [sessionId, ...below.filter((id) => worked.has(id))];
}

const subAgentsOf = (requests: readonly SessionRequest[]): number =>
  new Set(requests.flatMap((r) => (r.agentId === null ? [] : [threadKey(r.sessionId, r.agentId)]))).size;

const byText = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);

const sumTenths = (values: readonly (number | null)[]): number =>
  values.reduce<number>((sum, value) => sum + Math.round((value ?? 0) * 10), 0) / 10;

/** The windows with work of the family: their points are the figures of `meter window`, only added up. */
function windowsOf(shared: Shared, account: Account): { windows: SessionWindow[]; outside: number | null } {
  const byWindow = groupBy(account.pieces, (piece) => piece.window);
  const members = new Set([account.family.sessionId, ...account.family.below]);
  // a window that overlaps another can hold work and be the first of none of it
  const held = shared.windows.flatMap((window, i) => {
    const group = byWindow.get(i) ?? [];
    const has =
      group.length > 0 || account.pieces.some((p) => inWindow(window.span, minuteOf(p.request.tsUtc)));
    return has ? [{ window, tally: tallyOf(group) }] : [];
  });
  const none = tallyOf(byWindow.get(null) ?? []);
  const cents = centsOf([...held.map(({ tally }) => tally), none], account.total);
  const windows = held.map(({ window, tally }, i): SessionWindow => {
    const sessions = window.object.families
      .flatMap((family) => family.sessions)
      .filter((session) => members.has(session.session_id));
    const known = sessions.some((session) => session.points !== null);
    return {
      starts_at: window.object.window.starts_at,
      resets_at: window.object.window.resets_at,
      points: known ? sumTenths(sessions.map((session) => session.points)) : null,
      share_pct: known ? sumTenths(sessions.map((session) => session.share_pct)) : null,
      cost_usd: usd(cents[i], tally),
    };
  });
  return { windows, outside: usd(cents.at(-1), none) };
}

/** When the logs were last read to the end, as `window@1` says it. */
function logsReadAtOf(reader: Reader, config: SessionConfig): string | null {
  const at = config.sources?.claudeCode.enabled === false ? null : readLastIngestAt(reader);
  return at === null || Number.isNaN(Date.parse(at)) ? null : at;
}

/** Each session asked for with everything it started from a program, over one read of the store. */
export function explainSessions(
  reader: Reader,
  config: SessionConfig,
  asked: readonly AskedSession[],
  context: SessionContext,
): SessionObject[] {
  const { now, home } = context;
  const snapshot = context.snapshot ?? readSnapshot(reader, config.timezone);
  const families = readFamilies(reader);
  const belowOf = sessionsBelow(reader, families);
  const found = asked.map(({ sessionId, details }): Family => {
    const below = belowOf(sessionId);
    return { sessionId, details, below, requests: readSessionRequests(reader, [sessionId, ...below]) };
  });
  const minutes = new Set(found.flatMap(({ requests }) => requests.map((r) => minuteOf(r.tsUtc))));
  const spans = fiveHourWindows(reader)
    .filter((window) => [...minutes].some((minute) => inWindow(window, minute)))
    .reverse();
  const known = new Map((context.windows ?? []).map((object) => [object.window.resets_at, object]));
  const missing = spans.filter((span) => !known.has(span.resetsAt));
  for (const object of explainWindows(reader, config, missing, { now, home, snapshot })) {
    known.set(object.window.resets_at, object);
  }
  const shared: Shared = {
    reader,
    config,
    now,
    home,
    snapshot,
    families,
    events: readSessionEvents(reader),
    turns: readTurns(
      reader,
      asked.map(({ sessionId }) => sessionId),
    ),
    cells: cellsOfRequests(
      reader,
      snapshot,
      found.flatMap(({ requests }) => requests),
    ),
    logsReadAt: logsReadAtOf(reader, config),
    windows: spans.map((span) => ({
      span,
      object: known.get(span.resetsAt) as WindowObject,
      measured: measuredMinutes(reader, config, span, now),
    })),
  };
  return found.map((family) => explain(shared, accountOf(shared, family), context.calls === true));
}

// ---- the transcripts ---------------------------------------------------------------------------------------------------

/** A call as the answer needs it: how long it was open, how long it ran, and whether a person was asked. */
interface Call {
  detail: CallDetail;
  sessionId: string;
  agentId: string | null;
  outcome: SessionCall["outcome"];
  /** null: its end is not in the log */
  ms: number | null;
  queuedMs: number;
  asked: SessionCall["asked"];
  /** while it ran */
  running: Span[];
  /** while it waited for a person, as far as the log says so */
  told: Span[];
}

interface Thread {
  sessionId: string;
  agentId: string | null;
  /** when it worked, or was asked something */
  open: Span[];
  /** without the times it only waited for a person */
  active: Span[];
  waitedForModel: Span[];
  calls: Call[];
}

/** What the transcripts say of a family, each thing once and only what these sessions did themselves. */
interface Activity {
  /** the transcript of the session asked for is here */
  here: boolean;
  read: number;
  missing: number;
  /** the sessions whose transcript was read */
  known: ReadonlySet<string>;
  threads: Thread[];
  /** all calls by start */
  calls: Call[];
  sleeps: { span: Span; on: SessionSleep["on"][number] }[];
  backgroundWithoutEnd: number;
  retryMs: number | null;
}

/** The last millisecond of a session that is a copy of another one's: a fork and a continued session begin with one. */
function copiedUntil(ownerOf: SessionEvents["ownerOf"], sessionId: string, times: readonly number[]): number {
  const copied = (ms: number): boolean => ownerOf(sessionId, iso(ms), "turn") !== sessionId;
  let own = times.reduce((a, b) => Math.max(a, b), 0);
  let before = times.reduce((a, b) => Math.min(a, b), own);
  if (times.length === 0 || !copied(before)) return Number.NEGATIVE_INFINITY;
  if (copied(own)) return own;
  while (own - before > 1) {
    const middle = Math.floor((own + before) / 2);
    if (copied(middle)) before = middle;
    else own = middle;
  }
  return before;
}

/** A person was asked and the whole call is that wait: it never ran, or it was the question. */
const onlyAsked = (decision: Decision): boolean =>
  decision.kind === "question" || decision.answer === "reject" || decision.answer === "cancelled";

function callOf(
  detail: CallDetail,
  thread: { sessionId: string; agentId: string | null },
  decision: Decision | undefined,
  cut: number,
): Call {
  const { startedAt } = detail;
  const endedAt = detail.endedAt !== null && detail.endedAt <= cut ? detail.endedAt : null;
  const runsFrom = Math.min(detail.startedRunningAt ?? startedAt, endedAt ?? cut);
  const call: Call = {
    detail,
    ...thread,
    outcome: endedAt === null ? "no_result" : detail.outcome,
    ms: null,
    queuedMs: runsFrom - startedAt,
    asked: null,
    running: [],
    told: [],
  };
  if (endedAt === null) {
    // a question that was answered after the cut was still open then, and so was a permission that was refused after it
    if (detail.endedAt === null || !(detail.question || detail.outcome === "refused")) return call;
    return { ...call, queuedMs: cut - startedAt, asked: "told", told: [[startedAt, cut]] };
  }
  const neverRan = detail.question || detail.outcome === "refused" || (decision && onlyAsked(decision));
  const from = neverRan ? endedAt : runsFrom;
  call.ms = endedAt - from;
  call.queuedMs = from - startedAt;
  call.running = [[from, endedAt]];
  if (decision === undefined) return call;
  // the end of the Bash call before it says when this one could run, not when it was allowed to
  call.asked = neverRan || detail.startSaid ? "told" : "untold";
  if (call.asked === "told") call.told = [[startedAt, from]];
  return call;
}

/** `asked` first, then each session below it: a call that two files hold is the first one's, and a main thread comes first. */
function activityOf(shared: Shared, account: Account): Activity {
  const { family, hosts } = account;
  const { events, logsReadAt, now } = shared;
  const sessions = countedSessions(family);
  const detailOf = (id: string): SessionDetail | null =>
    hosts.has(id) ? null : (family.details.get(id) ?? null);
  // the store and the transcripts are not of one moment: what the store does not know yet is left out of both
  const newest = [logsReadAt, family.requests.at(-1)?.tsUtc].flatMap((t) => (t ? [Date.parse(t)] : []));
  const cut = newest.length === 0 ? Date.parse(now) : Math.max(...newest);

  const seen = new Set<string>();
  const known = new Set<string>();
  const threads: Thread[] = [];
  const sleeps: Activity["sleeps"] = [];
  let backgroundWithoutEnd = 0;
  let retryMs: number | null = 0;
  for (const sessionId of sessions) {
    const detail = detailOf(sessionId);
    if (detail === null || detail.retryMs === null || events.isCopy(sessionId)) retryMs = null;
    else if (retryMs !== null) retryMs += detail.retryMs;
    if (detail === null) continue;
    known.add(sessionId);
    const times = detail.threads.flatMap((thread) => [
      ...thread.active.flat(),
      ...thread.calls.map((call) => call.startedAt),
      ...thread.backgrounds.map((background) => background.at),
    ]);
    const from = copiedUntil(events.ownerOf, sessionId, times);
    const decisions = new Map(
      (events.decisions.get(sessionId) ?? []).map((d) => [
        JSON.stringify([d.agentId, d.askedTs, d.tsUtc]),
        d,
      ]),
    );
    const mainFirst = [...detail.threads].sort(
      (a, b) => Number(a.agentId !== null) - Number(b.agentId !== null),
    );
    for (const { agentId, ...thread } of mainFirst) {
      const calls = thread.calls.flatMap((call) => {
        if (seen.has(call.id) || call.startedAt <= from || call.startedAt > cut) return [];
        seen.add(call.id);
        const answered = JSON.stringify([agentId, iso(call.startedAt), iso(call.endedAt ?? 0)]);
        return [callOf(call, { sessionId, agentId }, decisions.get(answered), cut)];
      });
      const open = clip(thread.active, from, cut);
      const told = calls.flatMap((call) => call.told);
      threads.push({
        sessionId,
        agentId,
        open,
        active: difference(open, told),
        waitedForModel: clip(thread.waitedForModel, from, cut),
        calls,
      });
    }
    const ends = new Map<string, number>();
    for (const { id, at } of detail.threads.flatMap((thread) => thread.backgroundEnds)) {
      ends.set(id, Math.min(at, ends.get(id) ?? at));
    }
    const own = (at: number): boolean => at > from && at <= cut;
    for (const { id, kind, at } of detail.threads.flatMap((thread) => thread.backgrounds)) {
      if (!own(at)) continue;
      const end = ends.get(id);
      if (end === undefined || end > cut) backgroundWithoutEnd += 1;
      else sleeps.push({ span: [at, end], on: kind });
    }
    for (const { at, dueAt } of detail.threads.flatMap((thread) => thread.wakeUps)) {
      if (own(at)) sleeps.push({ span: [at, dueAt], on: "wakeup" });
    }
  }
  return {
    here: known.has(family.sessionId),
    read: known.size,
    missing: sessions.length - known.size,
    known,
    threads,
    calls: threads.flatMap((thread) => thread.calls).sort((a, b) => a.detail.startedAt - b.detail.startedAt),
    sleeps,
    backgroundWithoutEnd,
    retryMs,
  };
}

/** Every moment in the first of the six that fits; and the stretches of sleep, for they are listed. */
function timeOf(activity: Activity, sessionId: string): { time: SessionTime; asleep: Span[] } {
  const { threads, calls } = activity;
  const main = threads.filter((thread) => thread.sessionId === sessionId && thread.agentId === null);
  const agents = threads.filter((thread) => thread.sessionId === sessionId && thread.agentId !== null);
  const runs = threads.filter((thread) => thread.sessionId !== sessionId);
  const open = union(threads.flatMap((thread) => thread.open));
  const [from, to] = [open[0]?.[0] ?? 0, open.at(-1)?.[1] ?? 0];
  let left: Span[] = [[from, to]];
  const take = (spans: readonly Span[]): Span[] => {
    const rest = difference(left, spans);
    const taken = difference(left, rest);
    left = rest;
    return taken;
  };
  const activeOf = (some: readonly Thread[]): Span[] => some.flatMap((thread) => thread.active);
  const main_ms = length(take(activeOf(main)));
  const subagents_ms = length(take(activeOf(agents)));
  const runs_ms = length(take(activeOf(runs)));
  const told = calls.flatMap((call) => call.told);
  const asked_ms = length(take(told));
  const asleep = take(activity.sleeps.map((sleep) => sleep.span));
  const untold = calls.filter((call) => call.asked === "untold");
  const running = calls.flatMap((call) => call.running);
  return {
    time: {
      span_ms: to - from,
      main_ms,
      subagents_ms,
      runs_ms,
      asked_ms,
      asleep_ms: length(asleep),
      between_ms: length(left),
      only_calls_ms: length(
        difference(running, [...threads.flatMap((thread) => thread.waitedForModel), ...told]),
      ),
      asked_untold: { calls: untold.length, ms: length(untold.flatMap((call) => call.running)) },
    },
    asleep,
  };
}

const LISTED = 10;
const LONG_MS = MINUTE_MS;
const STREAKS = 5;

const callFields = (call: Call): SessionCall => ({
  session_id: call.sessionId,
  agent_id: call.agentId,
  tool: call.detail.tool,
  started_at: iso(call.detail.startedAt),
  ms: call.ms,
  queued_ms: call.queuedMs,
  asked: call.asked,
  outcome: call.outcome,
  // the time a person took to allow it is no sign of a Mac asleep
  over_own_limit: call.detail.overOwnLimit && call.ms !== null && call.asked !== "untold",
});

const howMany = (calls: readonly Call[], is: (call: Call) => boolean): number => calls.filter(is).length;
const ended =
  (outcome: Call["outcome"]) =>
  (call: Call): boolean =>
    call.outcome === outcome;
const repeated = (call: Call): boolean => call.detail.repeated;

function callsOf(calls: readonly Call[]): SessionCalls {
  return {
    count: calls.length,
    failed: howMany(calls, ended("failed")),
    refused: howMany(calls, ended("refused")),
    stopped: howMany(calls, ended("stopped")),
    no_result: howMany(calls, ended("no_result")),
    repeated: howMany(calls, repeated),
    repeated_after_failure: howMany(calls, (call) => call.detail.repeatedAfterFailure),
    over_minute: howMany(calls, (call) => (call.ms ?? 0) >= LONG_MS),
    by_tool: [...groupBy(calls, (call) => call.detail.tool)]
      .map(([tool, own]) => ({
        tool,
        count: own.length,
        failed: howMany(own, ended("failed")),
        refused: howMany(own, ended("refused")),
        repeated: howMany(own, repeated),
        busy_ms: length(own.flatMap((call) => call.running)),
      }))
      .sort((a, b) => b.busy_ms - a.busy_ms || b.count - a.count || byText(a.tool, b.tool)),
  };
}

function sleepsOf(activity: Activity, asleep: readonly Span[]): SessionSleep[] {
  return asleep
    .map(([from, to]): SessionSleep => {
      const on = activity.sleeps
        .filter(({ span }) => span[0] < to && span[1] > from)
        .map((sleep) => sleep.on);
      return { from: iso(from), to: iso(to), ms: to - from, on: [...new Set(on)].sort() };
    })
    .sort((a, b) => b.ms - a.ms || byText(a.from, b.from))
    .slice(0, LISTED);
}

/** Runs of calls of the whole family with no moment of a person between their starts, the most calls first. */
function streaksOf(calls: readonly Call[], persons: readonly string[]): SessionStreak[] {
  const moments = persons.map((at) => Date.parse(at)).sort((a, b) => a - b);
  let passed = 0;
  const streaks = groupBy(calls, (call) => {
    while ((moments[passed] ?? Number.POSITIVE_INFINITY) <= call.detail.startedAt) passed += 1;
    return passed;
  });
  return [...streaks.values()]
    .map((own): SessionStreak => {
      const from = own[0]?.detail.startedAt ?? 0;
      const to = own.reduce((last, c) => Math.max(last, c.detail.startedAt + c.queuedMs + (c.ms ?? 0)), from);
      return {
        from: iso(from),
        to: iso(to),
        ms: to - from,
        calls: own.length,
        failed: howMany(own, ended("failed")),
        repeated: howMany(own, repeated),
      };
    })
    .sort((a, b) => b.calls - a.calls || byText(a.from, b.from))
    .slice(0, STREAKS);
}

// ---- what the store says of time and errors ----------------------------------------------------------------------------

function turnsOf(turns: readonly Turn[], decisions: readonly Decision[]): SessionTurns {
  const figured = turns.filter((turn) => turn.record === "turn");
  const others = turns.filter((turn) => turn.record !== "turn");
  return {
    count: turns.length,
    worked_ms: figured.reduce((sum, turn) => sum + (turn.workedMs ?? 0), 0),
    without_figure: others.length,
    without_figure_ms: others.reduce((sum, turn) => sum + turn.wallMs, 0),
    answers: new Set(decisions.map((decision) => decision.tsUtc)).size,
    answered_ms: length(
      decisions.flatMap((d): Span[] =>
        onlyAsked(d) && d.askedTs !== null ? [[Date.parse(d.askedTs), Date.parse(d.tsUtc)]] : [],
      ),
    ),
  };
}

function errorsOf(
  shared: Shared,
  family: Family,
  turns: readonly Turn[],
  retryMs: number | null,
): SessionErrors {
  const errors = [family.sessionId, ...family.below].flatMap((id) => shared.events.errors.get(id) ?? []);
  const own = shared.events.errors.get(family.sessionId) ?? [];
  const requests = family.requests.filter((request) => request.sessionId === family.sessionId);
  const within =
    (turn: Turn) =>
    ({ tsUtc }: { tsUtc: string }): boolean =>
      tsUtc >= turn.startTs && tsUtc <= turn.endTs;
  const only = turns.filter((turn) => own.some(within(turn)) && !requests.some(within(turn)));
  return {
    count: errors.length,
    limit_hits: errors.filter((error) => error.limit).length,
    by: [...groupBy(errors, ({ error, status }) => JSON.stringify([error, status])).values()]
      .map((same) => ({
        error: same[0]?.error ?? null,
        status: same[0]?.status ?? null,
        count: same.length,
      }))
      .sort((a, b) => b.count - a.count || byText(a.error ?? "", b.error ?? "")),
    retry_ms: retryMs,
    only_errors: {
      turns: only.length,
      ms: only.reduce((sum, turn) => sum + (turn.workedMs ?? turn.wallMs), 0),
    },
  };
}

// ---- the sub-agents, the runs, the heaviest stretch ----------------------------------------------------------------------

/** The model with the most cost; of two equal ones the one with more requests. */
function modelOf(pieces: readonly Piece[]): string {
  const models = [...groupBy(pieces, (piece) => publishedModel(piece.request.model))].map(([model, own]) => ({
    model,
    ...tallyOf(own),
  }));
  models.sort((a, b) => b.costUsd - a.costUsd || b.requests - a.requests || byText(a.model, b.model));
  return models[0]?.model ?? "";
}

const activeMs = (threads: readonly Thread[]): number => length(threads.flatMap((thread) => thread.active));

/** The sub-agents and the runs. The cents of a session are its main thread's and its sub-agents' together. */
function membersOf(
  shared: Shared,
  account: Account,
  activity: Activity,
): { agents: SessionAgent[]; runs: SessionRun[] } {
  const nameOf = namesOf(shared, account);
  const agents: (SessionAgent & { costUsd: number })[] = [];
  const addAgents = (threads: [string | null, Piece[]][], cents: readonly number[]): void => {
    for (const [i, [agentId, own]] of threads.entries()) {
      if (agentId === null) continue;
      const [first, last] = [own[0] as Piece, own.at(-1) as Piece];
      const { sessionId } = first.request;
      const tally = tallyOf(own);
      const threads = activity.threads.filter((t) => t.sessionId === sessionId && t.agentId === agentId);
      const calls = threads.flatMap((thread) => thread.calls);
      const known = threads.length > 0;
      agents.push({
        agent_id: agentId,
        session_id: sessionId,
        type: own.find((piece) => piece.request.agentType !== null)?.request.agentType ?? null,
        started_at: first.request.tsUtc,
        last_at: last.request.tsUtc,
        active_ms: known ? activeMs(threads) : null,
        model: modelOf(own),
        cost_usd: usd(cents[i], tally),
        points: pointsOf(pointsOfThreads(account, own), tally),
        requests: own.length,
        calls: known ? calls.length : null,
        failed: known ? howMany(calls, ended("failed")) : null,
        cache: cacheOf(own),
        costUsd: tally.costUsd,
      });
    }
  };
  const threadsOf = (pieces: readonly Piece[]): [string | null, Piece[]][] => [
    ...groupBy(pieces, (piece) => piece.request.agentId),
  ];
  const share = (threads: [string | null, Piece[]][], cents: number): number[] =>
    centsOf(
      threads.map(([, own]) => tallyOf(own)),
      cents,
    );

  const { subagents, runs } = account.parts;
  const own = threadsOf(subagents.pieces);
  addAgents(own, share(own, subagents.cents));

  const bySession = [...groupBy(runs.pieces, (piece) => piece.request.sessionId)];
  const runCents = centsOf(
    bySession.map(([, pieces]) => tallyOf(pieces)),
    runs.cents,
  );
  const runList = bySession.map(([sessionId, pieces], i) => {
    const threads = threadsOf(pieces);
    addAgents(threads, share(threads, runCents[i] ?? 0));
    const tally = tallyOf(pieces);
    const run: SessionRun = {
      ...nameOf(sessionId),
      first_at: (pieces[0] as Piece).request.tsUtc,
      last_at: (pieces.at(-1) as Piece).request.tsUtc,
      active_ms: activity.known.has(sessionId)
        ? activeMs(activity.threads.filter((thread) => thread.sessionId === sessionId))
        : null,
      cost_usd: usd(runCents[i], tally),
      points: pointsOf(pointsOfThreads(account, pieces), tally),
      requests: pieces.length,
      sub_agents: threads.filter(([agentId]) => agentId !== null).length,
    };
    return { run, costUsd: tally.costUsd };
  });
  return {
    agents: agents
      .sort((a, b) => b.costUsd - a.costUsd || byText(a.started_at, b.started_at))
      .map(({ costUsd: _raw, ...agent }) => agent),
    runs: runList
      .sort((a, b) => b.costUsd - a.costUsd || byText(a.run.first_at, b.run.first_at))
      .map(({ run }) => run),
  };
}

/** The most stretches that hold one moment of `[from, to)`. */
function atOnce(threads: readonly Thread[], from: number, to: number): number {
  const edges = threads
    .flatMap((thread) => clip(thread.active, from, to))
    .flatMap(([start, end]) => [[start, 1] as const, [end, -1] as const])
    // one that ends as another begins is not at the same time
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0;
  return edges.reduce((most, [, step]) => {
    now += step;
    return Math.max(most, now);
  }, 0);
}

function heaviestOf(
  account: Account,
  activity: Activity,
  costs: { step_minutes: number; steps: SessionStep[] },
): SessionHeaviest | null {
  const [first, ...rest] = costs.steps;
  if (first === undefined) return null;
  // cents, so that two steps that read as equal are equal; the steps are in order
  const step = rest.reduce(
    (most, next) => ((next.cost_usd ?? 0) > (most.cost_usd ?? 0) ? next : most),
    first,
  );
  if (!((step.cost_usd ?? 0) > 0)) return null;
  const from = Date.parse(step.from);
  const to = from + costs.step_minutes * MINUTE_MS;
  const pieces = account.pieces.filter(({ request }) => {
    const at = Date.parse(request.tsUtc);
    return at >= from && at < to;
  });
  return {
    ...step,
    to: iso(to),
    requests: pieces.length,
    agents_at_once: activity.here ? atOnce(activity.threads, from, to) : null,
    model: modelOf(pieces),
    cache: cacheOf(pieces),
  };
}

function explain(shared: Shared, account: Account, listed: boolean): SessionObject {
  const { reader, config, events } = shared;
  const { family } = account;
  const { sessionId, requests } = family;
  const activity = activityOf(shared, account);
  const { here, calls } = activity;
  const costs = costsOf(shared, account);
  // a run whose transcript is gone may have worked while nothing else did
  const timed = here && activity.missing === 0 ? timeOf(activity, sessionId) : null;
  const turns = shared.turns.get(sessionId) ?? [];
  const decisions = events.decisions.get(sessionId) ?? [];
  const persons = (): string[] => [
    ...readPromptTimes(reader, sessionId),
    ...turns.filter((turn) => turn.origin === null || turn.origin === "human").map((turn) => turn.startTs),
    ...[sessionId, ...family.below].flatMap((id) => (events.decisions.get(id) ?? []).map((d) => d.tsUtc)),
  ];
  const long = calls.filter((call) => (call.ms ?? 0) >= LONG_MS);
  return {
    schema: SESSION_SCHEMA,
    generated_at: shared.now,
    timezone: config.timezone,
    logs_read_at: shared.logsReadAt,
    session: {
      ...namesOf(shared, account)(sessionId),
      first_at: requests[0]?.tsUtc ?? null,
      last_at: requests.at(-1)?.tsUtc ?? null,
    },
    transcripts: { read: activity.read, missing: activity.missing },
    ...costs,
    heaviest: heaviestOf(account, activity, costs),
    time: timed?.time ?? null,
    turns: turnsOf(turns, decisions),
    calls: here ? callsOf(calls) : null,
    waits: here
      ? long
          .sort((a, b) => (b.ms ?? 0) - (a.ms ?? 0) || a.detail.startedAt - b.detail.startedAt)
          .slice(0, LISTED)
          .map(callFields)
      : null,
    sleeps: timed === null ? null : sleepsOf(activity, timed.asleep),
    background_without_end: here ? activity.backgroundWithoutEnd : null,
    errors: errorsOf(shared, family, turns, here ? activity.retryMs : null),
    ...membersOf(shared, account, activity),
    ...(listed
      ? {
          call_list: here
            ? calls.map((call) => ({ ...callFields(call), repeated: call.detail.repeated }))
            : null,
          streaks: here ? streaksOf(calls, persons()) : null,
        }
      : {}),
  };
}
