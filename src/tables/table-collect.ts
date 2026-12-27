import type { Config, TableSwitches } from "../config/index.js";
import type { PeriodObject } from "../contract/period.js";
import { readLimitsView, readLimitWeeksView } from "../rollup/limits.js";
import { asOneHost, readSnapshot, rollupInputs, type Snapshot } from "../rollup/read.js";
import { promptsByModel, promptsByProject, rollup, sessionsStartedByDay } from "../rollup/rollup.js";
import { periodWindow } from "../rollup/time.js";
import { addDays, localDay } from "../rules/day.js";
import { readPromptModelMinutes } from "../store/rollup.js";
import type { Reader } from "../store/sources.js";
import {
  activityRows,
  hoursRows,
  type LimitsRows,
  limitCurveRows,
  limitsNowRows,
  limitsRows,
  promptsRows,
  TABLE_SLOTS,
  type TableRow,
  type TableRows,
  type TableSlot,
  usageRows,
} from "./tables.js";

// What the Map data tables are built from (the plan-limit weeks too, when limits may be published): ONE read of the store, ONE set of rollup inputs, one `kind: "day"` object per
// local date from the first day of data to today (each date exactly once, `usageRows` throws otherwise), and the one
// Activity object. Also the dates the store has something on (the "covered" dates: a stale ledger key is deleted only on one,
// so a store that knows less than the board never deletes what it cannot regenerate) and the local day of the first request
// (`requests` is unrecorded, not 0, before it).

export interface TableCollection {
  /** this computer's `host` cell: every activity row's, and the usage rows of this computer */
  host: string;
  /** every host the usage rows carry, this computer's first, then each pulled remote's (sorted); absent: `[host]` */
  hosts?: string[];
  /**
   * the labels of the pulled remotes that this target does not show (`namesOneHost`): an older build wrote rows under them, and
   * a ledger rebuilt from the table has to know those rows to remove them. Never sent.
   */
  hiddenHosts?: string[];
  usage: TableRows;
  activity: TableRows;
  /** local days with at least one request */
  coveredUsage: ReadonlySet<string>;
  /** local days with at least one request or prompt */
  coveredActivity: ReadonlySet<string>;
  /** the earliest local day (in the config zone) with a request in the snapshot; null only when the store holds no request */
  firstRequestDay: string | null;
  /**
   * the plan-limit weeks (`limits.enabled` and `limits.publish`, or the local page; a target with `projects: "all"`, and at
   * least one stored week); absent otherwise,
   * and then no third table exists. `covered` is the end date of every built row: a refused week is never deleted.
   */
  limits?: LimitsRows & { covered: ReadonlySet<string> };
  /** prompts per project and per model per day (`tables.prompts`); `covered` is the dates of the built rows plus `coveredActivity` */
  prompts?: TableRows & { covered: ReadonlySet<string> };
  /** requests per clock hour per day (an all-projects target with `tables.hours` and `byHour`) */
  hours?: TableRows & { covered: ReadonlySet<string> };
  /** the newest limit windows (as `limits`, with `tables.limitsNow` and a reading); `covered` is `{"current"}` */
  limitsNow?: LimitsRows & { covered: ReadonlySet<string> };
  /**
   * the curve of the newest 8 weeks (as `limits`, with `tables.limitCurve`); `covered` is the end date of every week the store
   * holds, kept or not: a ledgered row of an older stored week is a stale key and deleted, a week the store does not know is not
   */
  limitCurve?: TableRows & { covered: ReadonlySet<string> };
}

/** The local day of a UTC minute (`YYYY-MM-DDTHH:mm`); offsets are whole quarter hours, so a quarter hour is cached as one. */
function minuteDay(timezone: string): (minute: string) => string {
  const cache = new Map<string, string>();
  return (minute) => {
    const quarter = Math.floor(Number(minute.slice(14, 16)) / 15) * 15;
    const key = `${minute.slice(0, 14)}${String(quarter).padStart(2, "0")}`;
    let day = cache.get(key);
    if (day === undefined) {
      day = localDay(`${key}:00.000Z`, timezone);
      cache.set(key, day);
    }
    return day;
  };
}

const earliest = (days: Iterable<string>): string | null => {
  let first: string | null = null;
  for (const day of days) if (first === null || day < first) first = day;
  return first;
};

/** The local days the snapshot holds a request on, and a prompt on. */
function activeDays(snapshot: Snapshot): { requests: Set<string>; prompts: Set<string> } {
  const dayOf = minuteDay(snapshot.timezone);
  return {
    requests: new Set(snapshot.requestQuarters.filter((m) => m.requests > 0).map((m) => dayOf(m.minute))),
    prompts: new Set(snapshot.promptMinutes.filter((m) => m.prompts > 0).map((m) => dayOf(m.minute))),
  };
}

/**
 * Whether every row of a target carries one host label: it has a `hostLabel` of its own, or a project list, which marks a
 * restricted (public) board. The rows of a pulled remote are then added to this computer's and its label goes nowhere.
 */
export function namesOneHost(target: { projects: "all" | string[]; hostLabel?: string | null }): boolean {
  return target.projects !== "all" || (target.hostLabel ?? null) !== null;
}

export function collectTables(
  reader: Reader,
  config: Pick<Config, "timezone" | "hostLabel" | "aliases" | "groups"> & { limits?: Config["limits"] },
  target: {
    projects: "all" | string[];
    tables?: TableSwitches;
    byHour?: boolean;
    /** the target's own label, if any; the label written is `config.hostLabel` */
    hostLabel?: string | null;
  },
  options: {
    now: string;
    home: string;
    assumeEmbeddedPrices?: boolean;
    local?: boolean;
    /** a snapshot the caller already read (then `assumeEmbeddedPrices` is unused) */
    snapshot?: Snapshot;
  },
): TableCollection {
  const { now, home } = options;
  const all = target.projects === "all";
  const on = target.tables ?? {
    prompts: true,
    hours: true,
    limits: true,
    limitsNow: true,
    limitCurve: true,
  };
  const tz = config.timezone;
  const host = config.hostLabel;
  const read =
    options.snapshot ?? readSnapshot(reader, tz, { assumeEmbeddedPrices: options.assumeEmbeddedPrices });
  // a session can hold a cost and no request, so both are asked
  const remotes = [
    ...new Set([...read.rows, ...read.sessions].flatMap((r) => (r.remote === undefined ? [] : [r.remote]))),
  ].sort();
  const oneHost = namesOneHost(target);
  const snapshot = oneHost ? asOneHost(read) : read;
  const { requests, prompts } = activeDays(snapshot);
  const firstRequestDay = earliest(requests);
  const today = localDay(now, tz);
  const dataDays = [...requests, ...prompts, ...snapshot.rows.map((r) => r.day)];
  const firstData = earliest(dataDays);
  const window = periodWindow({ kind: "today", tz }, now);
  const base = rollupInputs(snapshot, window, firstData ?? window.previous.start);
  // a session with a cost and no request can be older than all of that; status.json counts it, so the local page has its day too
  const first =
    options.local === true && base.firstDay !== null ? earliest([...dataDays, base.firstDay]) : firstData;
  // prompts per model are read only for a target that publishes them: the dashboard's own figure, not every run's
  const inputs = on.prompts ? { ...base, promptModelMinutes: readPromptModelMinutes(reader) } : base;
  const dims = { tz, host, aliases: config.aliases, groups: config.groups, home };

  const days: PeriodObject[] = [];
  if (first !== null) {
    const last = dataDays.reduce((a, b) => (b > a ? b : a), today);
    for (let date = first; date <= last; date = addDays(date, 1)) {
      days.push(rollup(inputs, { ...dims, kind: "day", period: date, tableDays: true }, { now }));
    }
  }
  const activity = rollup(inputs, { ...dims, kind: "activity" }, { now });
  // the account's figures (sessions, hours, limits) go only to a target that publishes every project: a project list marks a
  // restricted (public) board, and folding cannot restrict an account-wide count. Limits leave the Mac only with their own
  // opt-in, `limits.publish`; the local page (`local`) never leaves it. The split only with `limits.oauthUsage`.
  const limitsOn =
    config.limits?.enabled === true && (config.limits.publish || options.local === true) && all;
  const split = { split: config.limits?.oauthUsage === true };
  const weeks =
    limitsOn && (on.limits || on.limitCurve) ? readLimitWeeksView(reader, snapshot, now, split) : [];
  const limits = weeks.length === 0 || !on.limits ? null : limitsRows(weeks, tz);
  const limitCurve = weeks.length === 0 || !on.limitCurve ? null : limitCurveRows(weeks, tz);
  const limitsNow =
    limitsOn && on.limitsNow ? limitsNowRows(readLimitsView(reader, snapshot, { ...split, now })) : null;
  const coveredActivity = new Set([...requests, ...prompts]);
  // the covered dates of an optional by-day table: the dates of its built rows and everything activity covers
  const coveredWith = (built: TableRows): ReadonlySet<string> =>
    new Set([...built.rows.map((r) => String(r.values.date)), ...coveredActivity]);
  const promptsBuilt = on.prompts
    ? promptsRows(
        days.map((d) => {
          const dayDims = { ...dims, kind: "day" as const, period: d.period };
          return {
            date: d.period,
            byProject: promptsByProject(inputs, dayDims, { now }),
            byModel: promptsByModel(inputs, dayDims, { now }),
          };
        }),
        host,
        target.projects,
      )
    : null;
  const hoursBuilt =
    all && on.hours && target.byHour !== false ? hoursRows(days, host, firstRequestDay) : null;
  return {
    host,
    ...(remotes.length === 0 ? {} : oneHost ? { hiddenHosts: remotes } : { hosts: [host, ...remotes] }),
    // each usage row carries its own host (this computer's label, or a pulled remote's where the target shows them); activity has no host split
    usage: usageRows(days, { projects: target.projects }),
    activity: activityRows(activity, host, firstRequestDay, all ? sessionsStartedByDay(inputs) : null),
    coveredUsage: requests,
    coveredActivity,
    firstRequestDay,
    ...(promptsBuilt === null ? {} : { prompts: { ...promptsBuilt, covered: coveredWith(promptsBuilt) } }),
    ...(hoursBuilt === null ? {} : { hours: { ...hoursBuilt, covered: coveredWith(hoursBuilt) } }),
    ...(limitsNow === null || limitsNow.rows.length === 0
      ? {}
      : { limitsNow: { ...limitsNow, covered: new Set(["current"]) } }),
    ...(limits === null
      ? {}
      : // only built rows are covered: a refused week's row on the board is never a stale key, so it is never deleted
        { limits: { ...limits, covered: new Set(limits.rows.map((r) => r.key)) } }),
    ...(limitCurve === null
      ? {}
      : {
          limitCurve: {
            ...limitCurve,
            covered: new Set(weeks.map((week) => localDay(week.resetsAt, tz))),
          },
        }),
  };
}

/** The rows one slot holds this run (built, with its refusals) and the dates the store covers for it; an absent slot holds none. */
export function slotRows(
  collection: TableCollection,
  slot: TableSlot,
): {
  built: { rows: TableRow[]; refused: { date: string; reason: string }[] };
  covered: ReadonlySet<string>;
} {
  if (slot === "usage") return { built: collection.usage, covered: collection.coveredUsage };
  if (slot === "activity") return { built: collection.activity, covered: collection.coveredActivity };
  const part = collection[slot];
  return part === undefined
    ? { built: { rows: [], refused: [] }, covered: new Set() }
    : { built: part, covered: part.covered };
}

/**
 * The slots this run publishes, in `TABLE_SLOTS` order: `usage` and `activity` always; an optional table only when the
 * collection carries its part (a switched-off or ineligible slot sends nothing at all).
 */
export function presentSlots(collection: TableCollection): TableSlot[] {
  return TABLE_SLOTS.filter(
    (slot) => slot === "usage" || slot === "activity" || collection[slot] !== undefined,
  );
}
