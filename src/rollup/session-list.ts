import type { Config } from "../config/index.js";
import type { PeriodObject } from "../contract/period.js";
import {
  type ListedFamily,
  type ListedSession,
  SESSIONS_SCHEMA,
  type SessionsObject,
} from "../contract/sessions.js";
import type { WindowObject } from "../contract/window.js";
import type { AllocatedRow } from "../pricing/allocate.js";
import { localDay } from "../rules/day.js";
import { readFamilies } from "../store/families.js";
import type { Reader } from "../store/sources.js";
import { largestRemainder, totalCents } from "./cents.js";
import { readSnapshot, resolvePeriod, rollupInputs, type Snapshot } from "./read.js";
import { rollup } from "./rollup.js";
import { PeriodError, periodWindow } from "./time.js";
import {
  costCells,
  explainWindows,
  type FiveHourWindow,
  fiveHourWindows,
  measuredMinutes,
  nameSessions,
} from "./window.js";

// The sessions of a period. A row is a family, as in a 5-hour window: a session
// with everything it started from a program. The cost is the one of `meter query`, cut to sessions inside each local day, so the
// rows add up to its total. The points are the ones `meter window` gives.

const MINUTE_MS = 60_000;

type ListConfig = Pick<Config, "timezone" | "hostLabel" | "aliases" | "groups"> & {
  sources?: { claudeCode: { enabled: boolean } };
};

export interface ListContext {
  now: string;
  home: string;
  snapshot: Snapshot;
}

/** A 5-hour window with what `explainWindows` says of it. */
export interface ExplainedWindow {
  window: FiveHourWindow;
  object: WindowObject;
}

/** What one session adds up to: whole cents, and tenths of a point (null: nothing of it was measured). */
interface Use {
  cents: number;
  priced: boolean;
  tenths: number | null;
  requests: number;
}

const plus = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : a + b);

/** `whole` shared out by `parts`, in whole units that add up to it. */
const shareOut = (whole: number, parts: readonly number[]): number[] => {
  const sum = parts.reduce((a, b) => a + b, 0);
  return sum > 0
    ? largestRemainder(
        parts.map((part) => (whole * part) / sum / 100),
        whole,
      )
    : parts.map(() => 0);
};

/** The sessions of `rows`, their costs rounded so that they add up to the rounded total of the rows. */
function usesOf(rows: readonly AllocatedRow[]): Map<string, Use> {
  const costs = new Map<string, number>();
  const uses = new Map<string, Use>();
  for (const row of rows) {
    const use = uses.get(row.sessionId) ?? { cents: 0, priced: false, tenths: null, requests: 0 };
    use.requests += row.requests;
    use.priced ||= row.unpricedTokens === 0 || row.costBasis === "cc_allocated";
    uses.set(row.sessionId, use);
    costs.set(row.sessionId, (costs.get(row.sessionId) ?? 0) + row.costUsd);
  }
  const values = [...costs.values()];
  const cents = largestRemainder(values, totalCents(values));
  [...uses.values()].forEach((use, i) => {
    use.cents = cents[i] ?? 0;
  });
  return uses;
}

/** Folds sessions into families and names them; every list of sessions is made here. */
function familyLister(
  reader: Reader,
  config: ListConfig,
  rows: readonly AllocatedRow[],
  { home, snapshot }: ListContext,
): (uses: ReadonlyMap<string, Use>) => ListedFamily[] {
  const families = readFamilies(reader);
  const roots = new Map<string, string>();
  const projects = new Map<string, string | null>();
  const hosts = new Map<string, string>();
  for (const row of rows) {
    if (row.remote !== undefined) hosts.set(row.sessionId, row.remote);
    if (roots.has(row.sessionId)) continue;
    roots.set(row.sessionId, families.rootOf(row.sessionId));
    projects.set(row.sessionId, row.projectRoot);
  }
  const nameOf = nameSessions({ reader, config, snapshot, families }, { roots, projects, hosts }, home);
  const listed = (id: string, use: Use, first?: string): ListedSession => ({
    ...nameOf(id, first),
    cost_usd: use.priced ? use.cents / 100 : null,
    points: use.tenths === null ? null : use.tenths / 10,
    requests: use.requests,
  });
  return (uses) => {
    const byRoot = new Map<string, ListedSession[]>();
    const sums = new Map<string, Use>();
    for (const [id, use] of uses) {
      const root = roots.get(id) ?? id;
      const sum = sums.get(root) ?? { cents: 0, priced: false, tenths: null, requests: 0 };
      sums.set(root, {
        cents: sum.cents + use.cents,
        priced: sum.priced || use.priced,
        tenths: plus(sum.tenths, use.tenths),
        requests: sum.requests + use.requests,
      });
      byRoot.set(root, [...(byRoot.get(root) ?? []), listed(id, use)]);
    }
    return [...sums]
      .map(([root, sum]) => {
        const sessions = (byRoot.get(root) ?? []).sort(dearestFirst);
        return { ...listed(root, sum, sessions[0]?.session_id), sessions };
      })
      .sort(dearestFirst);
  };
}

const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The most cost first, then the one that began earlier (one whose beginning is not known last), then the id. */
function dearestFirst(a: ListedSession, b: ListedSession): number {
  return (
    (b.cost_usd ?? -1) - (a.cost_usd ?? -1) ||
    order(a.started_at ?? "~", b.started_at ?? "~") ||
    order(a.session_id, b.session_id)
  );
}

/**
 * The points of a window's sessions by local day, in tenths. A window over midnight is cut there by the cost that its points were
 * shared out by, so its days add up to it; a session has no figure for a day on which nothing of it was measured.
 */
function windowTenths(
  reader: Reader,
  config: ListConfig,
  { window, object }: ExplainedWindow,
  { now, snapshot }: ListContext,
): Map<string, Map<string, number>> {
  const dayOf = (at: string): string => localDay(at, config.timezone);
  const whole = new Map(
    object.families
      .flatMap((family) => family.sessions)
      .flatMap((s) => (s.points === null ? [] : [[s.session_id, Math.round(s.points * 10)] as const])),
  );
  const last = new Date(Date.parse(window.resetsAt) - MINUTE_MS).toISOString();
  if (dayOf(window.startsAt) === dayOf(last)) return new Map([[dayOf(window.startsAt), whole]]);

  const measured = measuredMinutes(reader, config, window, now);
  const end = Math.min(
    Date.parse(window.resetsAt),
    Math.floor(Date.parse(now) / MINUTE_MS) * MINUTE_MS + MINUTE_MS,
  );
  const costs = new Map<string, Map<string, { usd: number; priced: boolean }>>();
  for (const cell of costCells(reader, snapshot, Date.parse(window.startsAt), end).cells) {
    if (!whole.has(cell.sessionId) || !measured(Date.parse(cell.minute))) continue;
    const days = costs.get(cell.sessionId) ?? new Map<string, { usd: number; priced: boolean }>();
    const day = days.get(dayOf(cell.minute)) ?? { usd: 0, priced: false };
    day.usd += cell.costUsd;
    day.priced ||= cell.unpricedTokens === 0;
    costs.set(cell.sessionId, days.set(dayOf(cell.minute), day));
  }
  const byDay = new Map<string, Map<string, number>>();
  for (const [id, days] of costs) {
    const known = [...days].filter(([, { priced }]) => priced);
    const parts = shareOut(
      whole.get(id) ?? 0,
      known.map(([, { usd }]) => usd),
    );
    known.forEach(([day], i) => {
      byDay.set(day, (byDay.get(day) ?? new Map<string, number>()).set(id, parts[i] ?? 0));
    });
  }
  return byDay;
}

/**
 * Gives the families with work on the local days `start` to `end`, both included, the most cost first. `rows` are the ones of
 * `rollupInputs`, `windows` the 5-hour windows whose points count. Cost and points are rounded inside each day and added up.
 */
export function sessionsByDay(
  reader: Reader,
  config: ListConfig,
  rows: readonly AllocatedRow[],
  windows: readonly ExplainedWindow[],
  context: ListContext,
): (start: string, end: string) => ListedFamily[] {
  const rowsOfDay = new Map<string, AllocatedRow[]>();
  for (const row of rows) {
    const list = rowsOfDay.get(row.day);
    if (list === undefined) rowsOfDay.set(row.day, [row]);
    else list.push(row);
  }
  const usesOfDay = new Map([...rowsOfDay].map(([day, list]) => [day, usesOf(list)]));
  for (const window of windows) {
    for (const [day, tenths] of windowTenths(reader, config, window, context)) {
      for (const [id, points] of tenths) {
        const use = usesOfDay.get(day)?.get(id);
        if (use !== undefined) use.tenths = plus(use.tenths, points);
      }
    }
  }
  const familiesOf = familyLister(reader, config, rows, context);
  return (start, end) => {
    const sums = new Map<string, Use>();
    for (const [day, uses] of usesOfDay) {
      if (day < start || day > end) continue;
      for (const [id, use] of uses) {
        const sum = sums.get(id);
        sums.set(id, {
          cents: (sum?.cents ?? 0) + use.cents,
          priced: use.priced || sum?.priced === true,
          tenths: plus(sum?.tenths ?? null, use.tenths),
          requests: (sum?.requests ?? 0) + use.requests,
        });
      }
    }
    return familiesOf(sums);
  };
}

/**
 * One usage period and its sessions, for `query --by session`; `windows` is how many 5-hour windows its points are from.
 * Throws PeriodError for `activity`.
 */
export function periodSessions(
  reader: Reader,
  config: ListConfig,
  arg: string | undefined,
  { now, home }: { now: string; home: string },
): { period: PeriodObject; windows: number; list: SessionsObject } {
  const tz = config.timezone;
  const spec = resolvePeriod(arg, tz, now);
  if (spec.kind === "activity") throw new PeriodError("--by session needs a usage period, not activity");
  const snapshot = readSnapshot(reader, tz);
  const window = periodWindow({ kind: spec.kind, period: spec.period, tz }, now);
  const inputs = rollupInputs(snapshot, window);
  const { aliases, groups } = config;
  const period = rollup(
    inputs,
    { kind: spec.kind, period: spec.period, tz, host: config.hostLabel, aliases, groups, home },
    { now },
  );
  const context = { now, home, snapshot };
  const found = fiveHourWindows(reader).filter(
    (w) => w.resetsAt > window.startUtc && w.startsAt < window.endUtc,
  );
  const explained = explainWindows(reader, config, found, context).map((object, i) => ({
    window: found[i] as FiveHourWindow,
    object,
  }));
  const rows = inputs.rows.filter((row) => row.day >= window.start && row.day <= window.end);
  return {
    period,
    windows: explained.filter(({ object }) => object.families.some((f) => f.points !== null)).length,
    list: {
      schema: SESSIONS_SCHEMA,
      generated_at: now,
      timezone: tz,
      period: { kind: spec.kind, start: window.start, end: window.end },
      totals: { cost_usd: period.totals.cost_usd, sessions: period.totals.sessions },
      families: sessionsByDay(reader, config, rows, explained, context)(window.start, window.end),
    },
  };
}
