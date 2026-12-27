import type { Config } from "../config/index.js";
import {
  WINDOW_SCHEMA,
  WINDOWS_SCHEMA,
  type WindowFamily,
  type WindowListObject,
  type WindowObject,
  type WindowSession,
  type WindowSpan,
  type WindowStep,
  type WindowUse,
} from "../contract/window.js";
import { costLogged, type TokenCounts, totalTokens } from "../pricing/cost.js";
import { GRANT_MIN_DROP } from "../rules/grant.js";
import { SAME_FIVE_HOURS_MS } from "../rules/reset.js";
import { type Families, readFamilies } from "../store/families.js";
import { fiveHourMarks, type SegmentReading } from "../store/limits.js";
import { readLastIngestAt } from "../store/rollup.js";
import type { Reader } from "../store/sources.js";
import { type MinuteUse, readFiveHourReadings, readMinuteUse, readSessionHeads } from "../store/window.js";
import { largestRemainder, totalCents } from "./cents.js";
import { projectNames } from "./names.js";
import { readSnapshot, type Snapshot, windowRows } from "./read.js";

// Where a 5-hour window of the plan limit went. The readings say how many points were used and when; the points are shared out
// by API-equivalent cost inside this window, so every share is an estimate. The cost is the one of `windowRows`, as everywhere;
// here it is only cut finer: by minute, and by main thread and sub-agents.

const MINUTE_MS = 60_000;
const WINDOW_MS = 5 * 60 * MINUTE_MS;
/** Readings nearer than this are one step. The endpoint is asked every ten minutes, and one may come a little early. */
const STEP_MS = 8 * MINUTE_MS;
/** How long after the work a reading may still be about it. */
const LAG_MS = 10 * MINUTE_MS;
/** A run reads the logs first and the limits right after: a reading this soon after the logs were read is explained by them. */
const READ_LAG_MS = 2 * MINUTE_MS;

/** One 5-hour window as its readings draw it. */
export interface FiveHourWindow {
  startsAt: string;
  /** when it reset: before its time when the next window says so */
  resetsAt: string;
  /** oldest first; never empty */
  readings: SegmentReading[];
}

export interface WindowContext {
  now: string;
  home: string;
}

type WindowConfig = Pick<Config, "timezone" | "aliases" | "groups"> & {
  sources?: { claudeCode: { enabled: boolean } };
};

const iso = (ms: number): string => new Date(ms).toISOString();
const nearestMinute = (at: string): number => Math.round(Date.parse(at) / MINUTE_MS) * MINUTE_MS;

/**
 * Every 5-hour window a reading was taken in, newest first; no two overlap. A reading from after its own reset (an idle session)
 * is left out. A limit can be reset before its time, and then its window ends where the next one begins (`cutAtNext`).
 */
export function fiveHourWindows(reader: Reader): FiveHourWindow[] {
  const windows: Named[] = [];
  // the windows a reading can still belong to: one that ended an hour ago is out of reach for every later reading
  let open: Named[] = [];
  for (const { resetsAt, ...reading } of readFiveHourReadings(reader)) {
    const at = Date.parse(reading.at);
    if (!(at < Date.parse(resetsAt))) continue;
    const reset = nearestMinute(resetsAt);
    open = open.filter((w) => w.reset > at - SAME_FIVE_HOURS_MS);
    const far = (w: Named): number => Math.abs(w.reset - reset);
    const known = open
      .filter((w) => far(w) < SAME_FIVE_HOURS_MS && !begunAnew(w, reset, reading.pct))
      .sort((a, b) => far(a) - far(b))[0];
    if (known !== undefined) {
      known.readings.push(reading);
      known.reset = Math.max(known.reset, reset);
      continue;
    }
    const window = { reset, readings: [reading] };
    windows.push(window);
    open.push(window);
  }
  return cutAtNext(windows.sort((a, b) => a.reset - b.reset)).reverse();
}

/** A window by the reset its readings name (epoch ms). */
interface Named {
  reset: number;
  readings: SegmentReading[];
}

/** Whether a reading is of a window begun after this one was reset in its first hour: it was read before the other began, and had more. */
function begunAnew(window: Named, reset: number, pct: number): boolean {
  const first = window.readings[0];
  return (
    first !== undefined &&
    Date.parse(first.at) < reset - WINDOW_MS &&
    window.readings.some((reading) => pct <= reading.pct - GRANT_MIN_DROP)
  );
}

/**
 * The windows, by reset, each ended where the next begins: at the start its reset gives it (told to ten minutes), or after the
 * last reading of the old one before its own first. What an idle session still prints of the old one after that is left out.
 */
function cutAtNext(windows: readonly Named[]): FiveHourWindow[] {
  let begins = Number.NEGATIVE_INFINITY;
  return windows.map(({ reset, readings }, i) => {
    const start = Math.max(begins, reset - WINDOW_MS);
    const next = windows[i + 1];
    const seen = Date.parse(next?.readings[0]?.at ?? "");
    let end = reset;
    // a next window read before it can have begun says nothing of this one
    if (next !== undefined && next.reset - WINDOW_MS < reset && seen >= next.reset - WINDOW_MS) {
      const last = readings.filter((r) => Date.parse(r.at) <= seen).at(-1);
      const read = Math.ceil(Date.parse(last?.at ?? "") / MINUTE_MS) * MINUTE_MS || start;
      end = Math.min(reset, Math.max(next.reset - WINDOW_MS, read));
      begins = end;
    }
    return {
      startsAt: iso(start),
      resetsAt: iso(end),
      readings: end === reset ? readings : readings.filter((r) => Date.parse(r.at) <= end),
    };
  });
}

interface Curve {
  span: Omit<WindowSpan, "unseen_points">;
  /** where each step ends (epoch ms, whole minutes) and what was used by then, oldest first */
  ends: { at: number; used: number }[];
  /** where the steps that the logs do not explain yet begin (epoch ms); null: they explain all */
  notReadFrom: number | null;
  /**
   * whether the work of a minute moved the figure as far as the readings tell: not after the newest one that the logs explain, not
   * at 100%
   */
  measured(minute: number): boolean;
}

const tenth = (n: number): number => Math.round(n * 10) / 10;

/** When the limit was used up; null: it was not, or points given back since then opened it again. */
export function fullAtOf(window: FiveHourWindow): string | null {
  let fullAt: string | null = null;
  for (const { at, level, grant } of fiveHourMarks(window.readings)) {
    if (grant !== null) fullAt = null;
    if (level >= 100) fullAt ??= at;
  }
  return fullAt;
}

/** `logsReadAt`: when the logs were last read to the end; null: nothing waits for them. */
function curveOf(window: FiveHourWindow, now: string, logsReadAt: string | null): Curve {
  const start = Date.parse(window.startsAt);
  let givenBack = 0;
  const marks = fiveHourMarks(window.readings).map(({ at, level, grant }) => {
    if (grant !== null) givenBack += grant.beforePct - grant.afterPct;
    return {
      read: logsReadAt === null || Date.parse(at) <= Date.parse(logsReadAt) + READ_LAG_MS,
      at: Math.max(nearestMinute(at), start + MINUTE_MS),
      used: tenth(level + givenBack),
      full: level >= 100,
    };
  });
  const newest = marks.at(-1);
  const explained = marks.filter((mark) => mark.read).at(-1);
  const notReadFrom = explained === newest ? null : (explained?.at ?? start);
  const full = marks.flatMap((mark, i) =>
    mark.full ? [{ from: mark.at, to: marks[i + 1]?.at ?? Number.POSITIVE_INFINITY }] : [],
  );
  const ends: Curve["ends"] = [];
  let from = start;
  for (const mark of marks) {
    if (mark.at - from < STEP_MS && mark !== newest && mark !== explained) continue;
    ends.push({ at: mark.at, used: mark.used });
    from = mark.at;
  }
  return {
    span: {
      starts_at: window.startsAt,
      resets_at: window.resetsAt,
      running: window.resetsAt > now,
      used_points: newest?.used ?? 0,
      given_back_points: tenth(givenBack),
      logs_read_at: logsReadAt,
      not_read_points: tenth((newest?.used ?? 0) - (explained?.used ?? 0)),
      not_read_from: notReadFrom === null ? null : iso(notReadFrom),
      read_at: fiveHourMarks(window.readings).at(-1)?.at ?? window.startsAt,
      full_at: fullAtOf(window),
    },
    ends,
    notReadFrom,
    measured: (minute) =>
      explained !== undefined &&
      minute < explained.at &&
      !full.some((stretch) => minute >= stretch.from && minute < stretch.to),
  };
}

/** Whether the work of a minute (epoch ms) moved the figure of this window, as far as its readings tell and the logs explain them. */
export function measuredMinutes(
  reader: Reader,
  config: WindowConfig,
  window: FiveHourWindow,
  now: string,
): (minute: number) => boolean {
  return curveOf(window, now, logsReadAtOf(reader, config)).measured;
}

/** The use of one session in one minute with one model and thread, with its part of the session's allocated cost. */
export interface Cell extends MinuteUse {
  costUsd: number;
  unpricedTokens: number;
}

/** What the cost of a session is shared out by: the logged cost, and the tokens where the model has no price. */
export const weightOf = (use: TokenCounts & { model: string }, at: string): number => {
  const logged = costLogged({ ...use, at });
  return logged.unpricedTokens > 0 ? totalTokens(use) : logged.costUsd;
};

/**
 * The cost of `windowRows`, shared out over the minutes and the two threads. Inside one session, project and model the
 * allocation is proportional to the logged cost, so the same proportion cuts it finer and the cells sum to the row.
 */
export function costCells(
  reader: Reader,
  snapshot: Snapshot,
  from: number,
  end: number,
): { cells: Cell[]; hosts: Map<string, string> } {
  const hosts = new Map<string, string>();
  if (end <= from) return { cells: [], hosts };
  const keyOf = (r: { sessionId: string; projectRoot: string | null; model: string }): string =>
    JSON.stringify([r.sessionId, r.projectRoot, r.model]);
  const rows = new Map<string, { costUsd: number; unpriced: boolean }>();
  // `windowRows` counts the minute of its end, so the end goes in one minute earlier
  for (const row of windowRows(reader, snapshot, { from: iso(from), to: iso(end - MINUTE_MS) })) {
    if (row.part !== "in") continue;
    if (row.remote !== undefined) hosts.set(row.sessionId, row.remote);
    const held = rows.get(keyOf(row)) ?? { costUsd: 0, unpriced: false };
    held.costUsd += row.costUsd;
    held.unpriced ||= row.unpricedTokens > 0 && row.costBasis !== "cc_allocated";
    rows.set(keyOf(row), held);
  }
  const uses = readMinuteUse(reader, iso(from), iso(end));
  const sums = new Map<string, { weight: number; requests: number }>();
  for (const use of uses) {
    const sum = sums.get(keyOf(use)) ?? { weight: 0, requests: 0 };
    sum.weight += weightOf(use, use.minute);
    sum.requests += use.requests;
    sums.set(keyOf(use), sum);
  }
  const cells = uses.map((use) => {
    const row = rows.get(keyOf(use));
    const sum = sums.get(keyOf(use)) ?? { weight: 0, requests: 1 };
    const part = sum.weight > 0 ? weightOf(use, use.minute) / sum.weight : use.requests / sum.requests;
    return {
      ...use,
      costUsd: (row?.costUsd ?? 0) * part,
      unpricedTokens: row?.unpriced === true ? totalTokens(use) : 0,
    };
  });
  return { cells, hosts };
}

/** What a session or a family adds up to, unrounded. */
interface Sum {
  costUsd: number;
  /** the part of `costUsd` that the points are shared by */
  measuredUsd: number;
  /** whether anything with a price is in that part: without it there are no points to know */
  measured: boolean;
  subagentUsd: number;
  requests: number;
  /** whether anything of it, and anything of its sub-agents, has a price; with no request there is nothing to miss one */
  priced: boolean;
  subagentPriced: boolean;
  subagentRequests: number;
  cacheW5m: number;
  cacheW1h: number;
  unpricedTokens: number;
  firstAt: string | null;
  lastAt: string | null;
}

const emptySum = (): Sum => ({
  costUsd: 0,
  measuredUsd: 0,
  measured: false,
  subagentUsd: 0,
  requests: 0,
  priced: false,
  subagentPriced: false,
  subagentRequests: 0,
  cacheW5m: 0,
  cacheW1h: 0,
  unpricedTokens: 0,
  firstAt: null,
  lastAt: null,
});

function addCell(sum: Sum, cell: Cell, measured: boolean): void {
  sum.costUsd += cell.costUsd;
  if (measured) {
    sum.measuredUsd += cell.costUsd;
    if (cell.unpricedTokens === 0) sum.measured = true;
  }
  if (cell.subagent) {
    sum.subagentUsd += cell.costUsd;
    sum.subagentRequests += cell.requests;
    if (cell.unpricedTokens === 0) sum.subagentPriced = true;
  }
  sum.requests += cell.requests;
  sum.cacheW5m += cell.cacheW5m;
  sum.cacheW1h += cell.cacheW1h;
  sum.unpricedTokens += cell.unpricedTokens;
  if (cell.unpricedTokens === 0) sum.priced = true;
  if (sum.firstAt === null || cell.minute < sum.firstAt) sum.firstAt = cell.minute;
  if (sum.lastAt === null || cell.minute > sum.lastAt) sum.lastAt = cell.minute;
}

/** `whole` hundredths or tenths shared out by `parts`, so that they add up to it. */
function shareOut(whole: number, parts: readonly number[]): number[] {
  const sum = parts.reduce((a, b) => a + b, 0);
  return sum > 0
    ? largestRemainder(
        parts.map((part) => (whole * part) / sum / 100),
        whole,
      )
    : parts.map(() => 0);
}

/** The rounded figures of `sums`: cents, tenths of a point and tenths of a percent, each adding up to the whole given. */
function usesOf(sums: readonly Sum[], whole: { cents: number; points: number; share: number }): WindowUse[] {
  const cents = largestRemainder(
    sums.map((s) => s.costUsd),
    whole.cents,
  );
  const measured = sums.map((s) => s.measuredUsd);
  const points = shareOut(whole.points, measured);
  const shares = shareOut(whole.share, measured);
  return sums.map((sum, i) => ({
    points: sum.measured ? (points[i] ?? 0) / 10 : null,
    share_pct: sum.measured ? (shares[i] ?? 0) / 10 : null,
    cost_usd: sum.priced ? (cents[i] ?? 0) / 100 : null,
    subagent_cost_usd:
      sum.subagentRequests > 0 && !sum.subagentPriced
        ? null
        : Math.min(totalCents([sum.subagentUsd]), cents[i] ?? 0) / 100,
    requests: sum.requests,
    cache_write_5m: sum.cacheW5m,
    cache_write_1h: sum.cacheW1h,
    unpriced_tokens: sum.unpricedTokens,
    first_at: sum.firstAt,
    last_at: sum.lastAt,
  }));
}

/** What every window of one command shares, read once. */
interface Shared {
  reader: Reader;
  config: WindowConfig;
  snapshot: Snapshot;
  families: Families;
  logsReadAt: string | null;
}

/** What names a session in every list of them. */
type SessionNaming = Pick<WindowSession, "session_id" | "project" | "host" | "started_at" | "started_by">;

/**
 * Names sessions and the families they are in. `roots` holds the sessions with work, each with the root of its family, the first
 * one first; `projects` the project that work is in. A family whose root the store does not hold is named by its first session.
 * `first` (for a family): the session whose computer it is on when its root has no work here.
 */
export function nameSessions(
  { reader, config, snapshot, families }: Omit<Shared, "logsReadAt">,
  work: {
    roots: ReadonlyMap<string, string>;
    projects: ReadonlyMap<string, string | null>;
    hosts: ReadonlyMap<string, string>;
  },
  home: string,
): (id: string, first?: string) => SessionNaming {
  const { roots, projects, hosts } = work;
  const ids = [...new Set([...roots.keys(), ...roots.values()])];
  const heads = readSessionHeads(reader, ids);
  const firstOf = new Map<string, string>();
  for (const [member, root] of roots) if (!firstOf.has(root)) firstOf.set(root, member);
  const projectOf = (id: string): string | null => {
    if (heads.has(id)) return heads.get(id)?.projectRoot ?? projects.get(id) ?? null;
    return projects.get(projects.has(id) ? id : (firstOf.get(id) ?? "")) ?? null;
  };
  const names = projectNames(new Set(ids.map(projectOf)), snapshot.projectCwds, config, home);
  return (id, first) => {
    const link = families.startedBy(id);
    return {
      session_id: id,
      project: names.get(projectOf(id)) ?? "unknown",
      host: hosts.get(id) ?? hosts.get(first ?? "") ?? null,
      started_at: heads.get(id)?.startedAt ?? null,
      started_by: link === null ? null : { session_id: link.parentSessionId, via: link.via },
    };
  };
}

function explain(shared: Shared, window: FiveHourWindow, { now, home }: WindowContext): WindowObject {
  const { reader, config, snapshot, families, logsReadAt } = shared;
  const { span, ends, notReadFrom, measured } = curveOf(window, now, logsReadAt);
  const start = Date.parse(window.startsAt);
  const end = Math.min(
    Date.parse(window.resetsAt),
    Math.floor(Date.parse(now) / MINUTE_MS) * MINUTE_MS + MINUTE_MS,
  );
  const { cells, hosts } = costCells(reader, snapshot, start, end);

  const bySession = new Map<string, Sum>();
  const byRoot = new Map<string, Sum>();
  const roots = new Map<string, string>();
  const rootsOfProject = new Map<string, string | null>();
  for (const cell of cells) {
    const root = roots.get(cell.sessionId) ?? families.rootOf(cell.sessionId);
    roots.set(cell.sessionId, root);
    if (!rootsOfProject.has(cell.sessionId)) rootsOfProject.set(cell.sessionId, cell.projectRoot);
    for (const [map, id] of [[bySession, cell.sessionId] as const, [byRoot, root] as const]) {
      const sum = map.get(id) ?? emptySum();
      addCell(sum, cell, measured(Date.parse(cell.minute)));
      map.set(id, sum);
    }
  }

  let from = start;
  let before = 0;
  let unseen = 0;
  const steps: WindowStep[] = ends.map(({ at, used }) => {
    if (notReadFrom !== null && from >= notReadFrom) {
      const step = {
        from: iso(from),
        to: iso(at),
        points: tenth(used - before),
        cost_usd: null,
        top_session_id: null,
      };
      from = at;
      before = used;
      return step;
    }
    const costs = new Map<string, number>();
    let requests = 0;
    let priced = false;
    let recent = false;
    for (const cell of cells) {
      const minute = Date.parse(cell.minute);
      if (minute >= from - LAG_MS && minute < at) recent = true;
      if (minute < from || minute >= at) continue;
      const root = roots.get(cell.sessionId) ?? cell.sessionId;
      costs.set(root, (costs.get(root) ?? 0) + cell.costUsd);
      requests += cell.requests;
      if (cell.unpricedTokens === 0) priced = true;
    }
    const top = [...costs].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
    const step = {
      from: iso(from),
      to: iso(at),
      points: tenth(used - before),
      cost_usd: requests > 0 && !priced ? null : totalCents([...costs.values()]) / 100,
      top_session_id: top !== undefined && top[1] > 0 ? top[0] : null,
    };
    if (!recent) unseen = tenth(unseen + step.points);
    from = at;
    before = used;
    return step;
  });

  const nameOf = nameSessions(shared, { roots, projects: rootsOfProject, hosts }, home);
  const sessionOf = (id: string, use: WindowUse, first?: string): WindowSession => ({
    ...nameOf(id, first),
    ...use,
  });

  const heaviest = (a: [string, Sum], b: [string, Sum]): number =>
    b[1].measuredUsd - a[1].measuredUsd ||
    b[1].costUsd - a[1].costUsd ||
    b[1].requests - a[1].requests ||
    (a[0] < b[0] ? -1 : 1);
  const totalSum = [...byRoot.values()];
  const cents = totalCents(totalSum.map((s) => s.costUsd));
  const rootList = [...byRoot].sort(heaviest);
  const rootUses = usesOf(
    rootList.map(([, sum]) => sum),
    { cents, points: Math.round((span.used_points - unseen - span.not_read_points) * 10), share: 1000 },
  );
  const familyList: WindowFamily[] = rootList.map(([root], i) => {
    const use = rootUses[i] as WindowUse;
    const members = [...bySession].filter(([id]) => roots.get(id) === root).sort(heaviest);
    const uses = usesOf(
      members.map(([, sum]) => sum),
      {
        cents: Math.round((use.cost_usd ?? 0) * 100),
        points: Math.round((use.points ?? 0) * 10),
        share: Math.round((use.share_pct ?? 0) * 10),
      },
    );
    return {
      ...sessionOf(root, use, members[0]?.[0]),
      sessions: members.map(([id], k) => sessionOf(id, uses[k] as WindowUse)),
    };
  });

  return {
    schema: WINDOW_SCHEMA,
    generated_at: now,
    timezone: config.timezone,
    window: { ...span, unseen_points: unseen },
    totals: {
      cost_usd: cells.length > 0 && !totalSum.some((s) => s.priced) ? null : cents / 100,
      cost_without_points_usd:
        totalCents([totalSum.reduce((a, s) => a + s.costUsd - s.measuredUsd, 0)]) / 100,
      requests: cells.reduce((a, c) => a + c.requests, 0),
      sessions: bySession.size,
      unpriced_tokens: cells.reduce((a, c) => a + c.unpricedTokens, 0),
    },
    steps,
    families: familyList,
  };
}

/** When the logs were last read to the end; null: never, or the config does not read them. */
function logsReadAtOf(reader: Reader, config: WindowConfig): string | null {
  const at = config.sources?.claudeCode.enabled === false ? null : readLastIngestAt(reader);
  return at === null || Number.isNaN(Date.parse(at)) ? null : at;
}

function shareReads(reader: Reader, config: WindowConfig, snapshot?: Snapshot): Shared {
  return {
    reader,
    config,
    snapshot: snapshot ?? readSnapshot(reader, config.timezone),
    families: readFamilies(reader),
    logsReadAt: logsReadAtOf(reader, config),
  };
}

/** One window: the curve, the steps, and the families that took it, the most points first. */
export function explainWindow(
  reader: Reader,
  config: WindowConfig,
  window: FiveHourWindow,
  context: WindowContext,
): WindowObject {
  return explain(shareReads(reader, config), window, context);
}

/** The windows given, each explained whole, over one read of the store; `snapshot`: one the caller has read already. */
export function explainWindows(
  reader: Reader,
  config: WindowConfig,
  windows: readonly FiveHourWindow[],
  context: WindowContext & { snapshot?: Snapshot },
): WindowObject[] {
  const shared = shareReads(reader, config, context.snapshot);
  return windows.map((window) => explain(shared, window, context));
}

/** The windows given, each with its cost and the family that took the most of it. */
export function listWindows(
  reader: Reader,
  config: WindowConfig,
  windows: readonly FiveHourWindow[],
  context: WindowContext,
): WindowListObject {
  return {
    schema: WINDOWS_SCHEMA,
    generated_at: context.now,
    timezone: config.timezone,
    windows: explainWindows(reader, config, windows, context).map(({ window, totals, families }) => {
      const top = families[0];
      return {
        ...window,
        cost_usd: totals.cost_usd,
        top:
          top === undefined
            ? null
            : {
                session_id: top.session_id,
                project: top.project,
                points: top.points,
                share_pct: top.share_pct,
              },
      };
    }),
  };
}
