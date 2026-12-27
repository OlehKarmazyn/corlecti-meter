import type {
  ActivityDay,
  ActivityObject,
  CostBasisLabel,
  PeriodDay,
  PeriodKind,
  PeriodObject,
  PeriodRow,
  UsageKind,
} from "../contract/period.js";
import { PERIOD_SCHEMA } from "../contract/period.js";
import type { AllocatedRow } from "../pricing/allocate.js";
import { costLogged } from "../pricing/cost.js";
import { localDay } from "../rules/day.js";
import { largestRemainder, totalCents } from "./cents.js";
import { nameRoots, type ProjectCwd, projectNames, publishedModel } from "./names.js";
import { type DayRange, localHour, periodWindow } from "./time.js";

// Pure aggregation: already-read rows in, a contract object out. No SQL, no clock (the caller passes `now`), no fs.

const TOOL = "claude_code";
const TOP_DAY_ROWS = 10;

export interface RollupInputs {
  /** every allocated row of the store; the rollup keeps those inside the period and its previous period */
  rows: AllocatedRow[];
  /** requests per UTC minute (`YYYY-MM-DDTHH:mm`) of the whole store */
  requestMinutes: { minute: string; requests: number }[];
  /** prompts that are not slash commands per UTC minute of the whole store */
  promptMinutes: { minute: string; prompts: number }[];
  /** the same prompts per UTC minute and project root (null: no root); only the dashboard asks for it, never a map block */
  promptRootMinutes?: { minute: string; root: string | null; prompts: number }[];
  /** the same prompts per UTC minute and the model that answered them (null: none did); dashboard only, like the roots */
  promptModelMinutes?: { minute: string; model: string | null; prompts: number }[];
  /** 429 events; resetsAt is epoch seconds as logged */
  rateLimitHits: { tsUtc: string; resetsAt: number | null }[];
  projectCwds: ProjectCwd[];
  calibration: {
    overall: number | null;
    window: { from: string; to: string };
    byModel: Record<string, number>;
  };
  pricingVersion: string;
  /**
   * The first local day with usage of the whole store, on any host; null without one. A previous period that starts before it
   * is only partly covered, so there is no change against it. `rows` cannot say this: the read path leaves out sessions
   * outside the window it was asked for.
   */
  firstDay: string | null;
  /** facts about the inputs that belong in every usage period's warnings (e.g. cost-state that could not be placed) */
  warnings?: string[];
}

export interface RollupDims {
  kind: PeriodKind;
  /** YYYY-MM-DD for `day`, YYYY-MM for `month`; ignored by the other kinds */
  period?: string;
  tz: string;
  /** the contract's `host` of this computer's rows (config `hostLabel`); a pulled remote's rows carry its own label */
  host: string;
  aliases: Record<string, string>;
  /** display name -> path prefixes (config `groups`): passed with `aliases` wherever a root is named */
  groups: Record<string, string[]>;
  /** the user's home directory: a project rooted there is published as `home`, not under the user name */
  home?: string | null;
  /**
   * Data tables: a usage object's `days[].rows` come unfolded (every project x model entry, no `other` row) and each row
   * carries its `cost_basis`. Without it the output is byte-identical. Meant for `kind: "day"`, whose cents depend on that
   * day's inputs alone.
   */
  tableDays?: boolean;
}

/** Local day and hour of a UTC minute; offsets are whole quarter hours, so a quarter hour is cached as one. */
function minuteClock(timezone: string): {
  day(minute: string): string;
  hour(minute: string): number;
} {
  const cache = new Map<string, { day: string; hour: number }>();
  const at = (minute: string): { day: string; hour: number } => {
    const quarter = Math.floor(Number(minute.slice(14, 16)) / 15) * 15;
    const key = `${minute.slice(0, 14)}${String(quarter).padStart(2, "0")}`;
    let found = cache.get(key);
    if (found === undefined) {
      const ts = `${key}:00.000Z`;
      found = { day: localDay(ts, timezone), hour: localHour(ts, timezone) };
      cache.set(key, found);
    }
    return found;
  };
  return { day: (minute) => at(minute).day, hour: (minute) => at(minute).hour };
}

interface Entry {
  host: string;
  project: string;
  model: string;
  requests: number;
  cost: number;
  logged: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  unpriced: number;
  bases: Set<string>;
}

function aggregate(
  rows: AllocatedRow[],
  nameOf: (root: string | null) => string,
  localHost: string,
): Entry[] {
  const entries = new Map<string, Entry>();
  for (const r of rows) {
    const host = r.remote ?? localHost;
    const project = nameOf(r.projectRoot);
    const model = publishedModel(r.model);
    const key = entryKey({ host, project, model });
    const entry = entries.get(key) ?? {
      host,
      project,
      model,
      requests: 0,
      cost: 0,
      logged: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      unpriced: 0,
      bases: new Set<string>(),
    };
    entry.requests += r.requests;
    entry.cost += r.costUsd;
    entry.logged += costLogged(r).costUsd;
    entry.input += r.input;
    entry.output += r.output;
    entry.cacheRead += r.cacheRead;
    entry.cacheWrite += r.cacheW5m + r.cacheW1h;
    entry.unpriced += r.unpricedTokens;
    entry.bases.add(r.costBasis);
    entries.set(key, entry);
  }
  const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return [...entries.values()].sort(
    (a, b) =>
      b.cost - a.cost ||
      compare(a.project, b.project) ||
      compare(a.model, b.model) ||
      compare(a.host, b.host),
  );
}

const cost = (cents: number): number => cents / 100;

/** Whole cents of already rounded costs, as dollars: 0 without any, null when every one of them is unknown. */
function sumOfCosts(costs: (number | null)[]): number | null {
  if (costs.length > 0 && costs.every((c) => c === null)) return null;
  return cost(costs.reduce<number>((a, c) => a + Math.round((c ?? 0) * 100), 0));
}

const entryKey = (e: Pick<Entry, "host" | "project" | "model">): string =>
  JSON.stringify([e.host, e.project, e.model]);

/** null when the entry's model has no price and nothing was allocated to it: unknown, not zero. */
function costOrNull(entry: Entry, cents: number): number | null {
  return entry.unpriced > 0 && cents === 0 ? null : cost(cents);
}

function loggedOrNull(entry: Entry, cents: number): number | null {
  return entry.unpriced > 0 ? null : cost(cents);
}

function basisOfEntry(entry: Entry): CostBasisLabel {
  return entry.bases.size === 1 ? ([...entry.bases][0] as CostBasisLabel) : "mixed";
}

function periodRow(
  entry: Entry,
  costUsd: number | null,
  loggedUsd: number | null,
  withBasis = false,
): PeriodRow {
  return {
    host: entry.host,
    tool: TOOL,
    project: entry.project,
    model: entry.model,
    requests: entry.requests,
    cost_usd: costUsd,
    cost_logged_usd: loggedUsd,
    input: entry.input,
    output: entry.output,
    cache_read: entry.cacheRead,
    cache_write: entry.cacheWrite,
    unpriced_tokens: entry.unpriced,
    ...(withBasis ? { cost_basis: basisOfEntry(entry) } : {}),
  };
}

/** The unfolded rows of one local day, rounded so that they sum to the day's own rounded total. The only rounding of a cost. */
function roundedDay(entries: Entry[], withBasis: boolean): PeriodRow[] {
  const costs = entries.map((e) => e.cost);
  const logged = entries.map((e) => e.logged);
  const costCents = largestRemainder(costs, totalCents(costs));
  const loggedCents = largestRemainder(logged, totalCents(logged));
  return entries.map((e, i) =>
    periodRow(e, costOrNull(e, costCents[i] ?? 0), loggedOrNull(e, loggedCents[i] ?? 0), withBasis),
  );
}

/** The rounded rows of every local day that has one. */
function roundedDays(
  rows: AllocatedRow[],
  nameOf: (root: string | null) => string,
  localHost: string,
  withBasis = false,
): Map<string, PeriodRow[]> {
  const byDay = new Map<string, AllocatedRow[]>();
  for (const r of rows) {
    const list = byDay.get(r.day);
    if (list === undefined) byDay.set(r.day, [r]);
    else list.push(r);
  }
  return new Map(
    [...byDay].map(([day, list]) => [day, roundedDay(aggregate(list, nameOf, localHost), withBasis)]),
  );
}

/**
 * The period's rows: each cost is the sum of that entry's days in whole cents, so a period costs what its days cost
 * wherever they are added up (the page, a data table). Most expensive first.
 */
function summedRows(entries: Entry[], days: Iterable<PeriodRow[]>): PeriodRow[] {
  const dayRowsOf = new Map<string, PeriodRow[]>();
  for (const row of [...days].flat()) {
    const key = entryKey(row);
    const list = dayRowsOf.get(key);
    if (list === undefined) dayRowsOf.set(key, [row]);
    else list.push(row);
  }
  return entries
    .map((e) => {
      const own = dayRowsOf.get(entryKey(e)) ?? [];
      return periodRow(
        e,
        sumOfCosts(own.map((r) => r.cost_usd)),
        sumOfCosts(own.map((r) => r.cost_logged_usd)),
      );
    })
    .sort((a, b) => (b.cost_usd ?? 0) - (a.cost_usd ?? 0));
}

/**
 * The day's rows: top 10 by cost plus one `other` row for the rest, so that they sum to the day. The `other` row carries
 * `host` (this computer's label): it may sum several hosts.
 */
function dayRows(host: string, all: PeriodRow[]): PeriodRow[] {
  if (all.length <= TOP_DAY_ROWS) return all;
  const rest = all.slice(TOP_DAY_ROWS);
  const sum = (pick: (r: PeriodRow) => number): number => rest.reduce((a, r) => a + pick(r), 0);
  const other: PeriodRow = {
    host,
    tool: TOOL,
    project: "other",
    model: "other",
    requests: sum((r) => r.requests),
    cost_usd: sumOfCosts(rest.map((r) => r.cost_usd)),
    cost_logged_usd: sumOfCosts(rest.map((r) => r.cost_logged_usd)),
    input: sum((r) => r.input),
    output: sum((r) => r.output),
    cache_read: sum((r) => r.cache_read),
    cache_write: sum((r) => r.cache_write),
    unpriced_tokens: sum((r) => r.unpriced_tokens),
  };
  return [...all.slice(0, TOP_DAY_ROWS), other];
}

function inRange(day: string, range: DayRange): boolean {
  return day >= range.start && day <= range.end;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** In whole cents, as the page computes it: dollars would round some ties the other way. */
function changePct(cents: number, previousCents: number): number {
  return Math.round(((cents - previousCents) / previousCents) * 1000) / 10;
}

function basisOf(rows: AllocatedRow[]): CostBasisLabel {
  const bases = new Set(rows.map((r) => r.costBasis));
  if (bases.size === 0) return "logged";
  return bases.size === 1 ? (rows[0]?.costBasis as CostBasisLabel) : "mixed";
}

/** The labels of the pulled remotes that have rows among `rows`, sorted; this computer's label is never among them. */
function remotesOf(rows: AllocatedRow[]): string[] {
  const labels = new Set<string>();
  for (const r of rows) if (r.remote !== undefined) labels.add(r.remote);
  return [...labels].sort();
}

/**
 * Whether a window of `kind` counts the prompts of the local day `day`. Claude Code keeps its list of prompts longer than
 * the chats, so a new store has prompts with no request and no cost beside them. A rolling window counts its prompts from the
 * first day with usage, as far back as its other figures go; a day and a month keep every prompt, as the daily tables do.
 */
function countsPrompts(inputs: Pick<RollupInputs, "firstDay">, kind: UsageKind, day: string): boolean {
  const rolling = kind === "today" || kind === "last7" || kind === "last30";
  return !rolling || inputs.firstDay === null || day >= inputs.firstDay;
}

function usage(
  inputs: RollupInputs,
  dims: RollupDims & { kind: UsageKind },
  options: { now: string },
): PeriodObject {
  const window = periodWindow({ kind: dims.kind, period: dims.period, tz: dims.tz }, options.now);
  const names = nameRoots(
    new Set(inputs.rows.map((r) => r.projectRoot)),
    inputs.projectCwds,
    { aliases: dims.aliases, groups: dims.groups },
    dims.home ?? null,
  );
  const nameOf = (root: string | null): string => names.get(root)?.name ?? "unknown";
  const current = inputs.rows.filter((r) => inRange(r.day, window));
  const previous = inputs.rows.filter((r) => inRange(r.day, window.previous));
  const clock = minuteClock(dims.tz);

  const entries = aggregate(current, nameOf, dims.host);

  // days: every local day with a request, a cost or a prompt
  const byDay = roundedDays(current, nameOf, dims.host, dims.tableDays);
  const rows = summedRows(entries, byDay.values());
  const promptsByDay = new Map<string, number>();
  let prompts = 0;
  for (const p of inputs.promptMinutes) {
    const ts = `${p.minute}:00.000Z`;
    if (ts < window.startUtc || ts >= window.endUtc) continue;
    const day = clock.day(p.minute);
    if (!inRange(day, window) || !countsPrompts(inputs, dims.kind, day)) continue;
    promptsByDay.set(day, (promptsByDay.get(day) ?? 0) + p.prompts);
    prompts += p.prompts;
    if (!byDay.has(day)) byDay.set(day, []);
  }
  const hoursByDay = new Map<string, number[]>();
  for (const m of inputs.requestMinutes) {
    const ts = `${m.minute}:00.000Z`;
    if (ts < window.startUtc || ts >= window.endUtc) continue;
    const day = clock.day(m.minute);
    if (!inRange(day, window)) continue;
    const hours = hoursByDay.get(day) ?? new Array<number>(24).fill(0);
    hours[clock.hour(m.minute)] = (hours[clock.hour(m.minute)] ?? 0) + m.requests;
    hoursByDay.set(day, hours);
  }
  const dates = [...byDay.keys()].sort();
  const days: PeriodDay[] = dates.map((date) => {
    const list = byDay.get(date) ?? [];
    return {
      date,
      cost_usd: sumOfCosts(list.map((r) => r.cost_usd)),
      cost_logged_usd: sumOfCosts(list.map((r) => r.cost_logged_usd)),
      requests: list.reduce((a, r) => a + r.requests, 0),
      prompts: promptsByDay.get(date) ?? 0,
      by_hour: hoursByDay.get(date) ?? new Array<number>(24).fill(0),
      rows: dims.tableDays ? list : dayRows(dims.host, list),
    };
  });

  const before = [...roundedDays(previous, nameOf, dims.host).values()].flat();
  const previousCost = sumOfCosts(before.map((r) => r.cost_usd));
  const hits = inputs.rateLimitHits.filter((h) => h.tsUtc >= window.startUtc && h.tsUtc < window.endUtc);
  const resets = hits.flatMap((h) => (h.resetsAt === null ? [] : [h.resetsAt]));

  const warnings: string[] = [];
  const unpricedByModel = new Map<string, number>();
  for (const e of entries) {
    if (e.unpriced > 0) unpricedByModel.set(e.model, (unpricedByModel.get(e.model) ?? 0) + e.unpriced);
  }
  for (const [model, tokens] of [...unpricedByModel].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    warnings.push(`unpriced model "${model}": ${tokens} tokens carry no logged cost`);
  }
  warnings.push(...(inputs.warnings ?? []));
  const rootsByName = new Map<string, Set<string | null>>();
  for (const r of current) {
    const name = nameOf(r.projectRoot);
    rootsByName.set(name, (rootsByName.get(name) ?? new Set()).add(r.projectRoot));
  }
  for (const [name, roots] of [...rootsByName].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    // a group's sum is deliberate: silent only while every root carrying its name is a member of it
    const grouped = [...roots].every((root) => names.get(root)?.group === name);
    if (roots.size > 1 && !grouped) {
      warnings.push(`display name "${name}" is shared by ${roots.size} projects; their usage is summed`);
    }
  }

  const totalCost = sumOfCosts(rows.map((r) => r.cost_usd));
  const result: PeriodObject = {
    schema: PERIOD_SCHEMA,
    period: window.label,
    kind: dims.kind,
    tz: dims.tz,
    sources: [dims.host, ...remotesOf(current)].map((host) => ({
      host,
      tool: TOOL,
      coverage: "full" as const,
    })),
    totals: {
      cost_usd: totalCost,
      cost_logged_usd: sumOfCosts(rows.map((r) => r.cost_logged_usd)),
      cost_basis: basisOf(current),
      requests: entries.reduce((a, e) => a + e.requests, 0),
      prompts,
      tokens: {
        input: entries.reduce((a, e) => a + e.input, 0),
        output: entries.reduce((a, e) => a + e.output, 0),
        cache_read: entries.reduce((a, e) => a + e.cacheRead, 0),
        cache_write: entries.reduce((a, e) => a + e.cacheWrite, 0),
      },
      unpriced_tokens: entries.reduce((a, e) => a + e.unpriced, 0),
      sessions: new Set(current.map((r) => r.sessionId)).size,
      projects: new Set(entries.map((e) => e.project)).size,
    },
    rows,
    days,
    non_additive: ["sessions", "projects"],
    pricing_version: inputs.pricingVersion,
    calibration: {
      factor: inputs.calibration.overall === null ? null : round4(inputs.calibration.overall),
      window: { from: inputs.calibration.window.from, to: inputs.calibration.window.to },
      by_model: Object.fromEntries(
        Object.entries(inputs.calibration.byModel).map(([model, factor]) => [model, round4(factor)]),
      ),
    },
    rate_limits: {
      hits: hits.length,
      last_reset_at: resets.length === 0 ? null : new Date(Math.max(...resets) * 1000).toISOString(),
    },
    trend: {
      previous_period: window.previous.label,
      cost_usd: previousCost,
      requests: previous.reduce((a, r) => a + r.requests, 0),
      // unknown on either side is unknown, never a change against 0 or against days before the store began, and a cost
      // that leaves out requests without a price is a part, never a side of a comparison; the page's model has the same rule (tests/sinks/dashboard-parity.test.ts holds the two together)
      cost_change_pct:
        inputs.firstDay !== null &&
        window.previous.start >= inputs.firstDay &&
        previousCost !== null &&
        previousCost > 0 &&
        totalCost !== null &&
        ![...rows, ...before].some((r) => r.unpriced_tokens > 0)
          ? changePct(Math.round(totalCost * 100), Math.round(previousCost * 100))
          : null,
    },
    generated_at: options.now,
  };
  // no size warning here: the size of a map block is the rendered body, measured once by the publish guard
  if (warnings.length > 0) result.warnings = warnings;
  return result;
}

/**
 * Prompts of a window per project display name: the same window and day rules as `totals.prompts`, so the values sum to
 * it when `promptRootMinutes` is given. Never part of a `PeriodObject` (it would be published). A root that has only
 * prompts is named like any other; roots that share a name are summed.
 */
export function promptsByProject(
  inputs: RollupInputs,
  dims: RollupDims & { kind: UsageKind },
  options: { now: string },
): Map<string, number> {
  const window = periodWindow({ kind: dims.kind, period: dims.period, tz: dims.tz }, options.now);
  const minutes = inputs.promptRootMinutes ?? [];
  const names = projectNames(
    new Set(minutes.map((m) => m.root)),
    inputs.projectCwds,
    { aliases: dims.aliases, groups: dims.groups },
    dims.home ?? null,
  );
  const clock = minuteClock(dims.tz);
  const result = new Map<string, number>();
  for (const p of minutes) {
    const ts = `${p.minute}:00.000Z`;
    if (ts < window.startUtc || ts >= window.endUtc) continue;
    const day = clock.day(p.minute);
    if (!inRange(day, window) || !countsPrompts(inputs, dims.kind, day)) continue;
    const name = names.get(p.root) ?? "unknown";
    result.set(name, (result.get(name) ?? 0) + p.prompts);
  }
  return result;
}

/**
 * Sessions per local day on which they start: a session counts once, on the smallest `day` of its rows, so the figure adds
 * across days and hosts (a count of sessions active per day would not).
 */
export function sessionsStartedByDay(inputs: Pick<RollupInputs, "rows">): Map<string, number> {
  const first = new Map<string, string>();
  for (const r of inputs.rows) {
    const held = first.get(r.sessionId);
    if (held === undefined || r.day < held) first.set(r.sessionId, r.day);
  }
  const byDay = new Map<string, number>();
  for (const day of first.values()) byDay.set(day, (byDay.get(day) ?? 0) + 1);
  return byDay;
}

/** The key of the prompts no request answered, in `promptsByModel`: never a model id (a model id is never empty). */
export const NO_REPLY = "";

/**
 * Prompts of a window per published model id, with the window and day rules of `promptsByProject`, so the values sum to
 * `totals.prompts` when `promptModelMinutes` is given. Prompts that no request answered are under `NO_REPLY`. Never part
 * of a `PeriodObject`.
 */
export function promptsByModel(
  inputs: RollupInputs,
  dims: RollupDims & { kind: UsageKind },
  options: { now: string },
): Map<string, number> {
  const window = periodWindow({ kind: dims.kind, period: dims.period, tz: dims.tz }, options.now);
  const clock = minuteClock(dims.tz);
  const result = new Map<string, number>();
  for (const p of inputs.promptModelMinutes ?? []) {
    const ts = `${p.minute}:00.000Z`;
    if (ts < window.startUtc || ts >= window.endUtc) continue;
    const day = clock.day(p.minute);
    if (!inRange(day, window) || !countsPrompts(inputs, dims.kind, day)) continue;
    const name = p.model === null ? NO_REPLY : publishedModel(p.model);
    result.set(name, (result.get(name) ?? 0) + p.prompts);
  }
  return result;
}

function activity(inputs: RollupInputs, dims: RollupDims, options: { now: string }): ActivityObject {
  const clock = minuteClock(dims.tz);
  const prompts = new Map<string, number>();
  for (const p of inputs.promptMinutes) {
    const day = clock.day(p.minute);
    prompts.set(day, (prompts.get(day) ?? 0) + p.prompts);
  }
  const requests = new Map<string, number>();
  for (const m of inputs.requestMinutes) {
    const day = clock.day(m.minute);
    requests.set(day, (requests.get(day) ?? 0) + m.requests);
  }
  const first = [...prompts.keys()].sort()[0];
  const month = first === undefined ? localDay(options.now, dims.tz).slice(0, 7) : first.slice(0, 7);
  const dates = new Set([...prompts.keys(), ...requests.keys()]);
  const days: ActivityDay[] = [...dates]
    .filter((date) => first !== undefined && date >= `${month}-01`)
    .sort()
    .map((date) => ({ date, prompts: prompts.get(date) ?? 0, requests: requests.get(date) ?? 0 }));
  return {
    schema: PERIOD_SCHEMA,
    period: month,
    kind: "activity",
    tz: dims.tz,
    days,
    generated_at: options.now,
  };
}

export function rollup(
  inputs: RollupInputs,
  dims: RollupDims & { kind: UsageKind },
  options: { now: string },
): PeriodObject;
export function rollup(
  inputs: RollupInputs,
  dims: RollupDims & { kind: "activity" },
  options: { now: string },
): ActivityObject;
export function rollup(
  inputs: RollupInputs,
  dims: RollupDims,
  options: { now: string },
): PeriodObject | ActivityObject {
  return dims.kind === "activity"
    ? activity(inputs, dims, options)
    : usage(inputs, dims as RollupDims & { kind: UsageKind }, options);
}
