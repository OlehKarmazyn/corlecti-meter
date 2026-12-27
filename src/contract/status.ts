// `status.json` (corlecti-meter/status@1): everything the menu bar shows, written by `meter status` and `meter sync`.
// The SwiftBar plugin only reads this file.

import type { MenuBar } from "../config/menubar.js";
import { valueMultiple } from "../pricing/cost.js";
import type { LastRun } from "../store/last-run.js";
import type { PeriodObject, Tokens } from "./period.js";

export const STATUS_SCHEMA = "corlecti-meter/status@1";

export interface StatusWindow {
  /** null when nothing in the window could be priced (the menu bar shows n/a), never a made-up 0 */
  cost_usd: number | null;
  requests: number;
  prompts: number;
  /** the period's token totals; `output` is a lower bound (docs/contract-period-v1.md). Absent in a file of an older build. */
  tokens?: Tokens;
  /** `totals.sessions` of the period. New fields of a window are all optional: a file of an older build lacks them. */
  sessions?: number;
  /** `totals.unpriced_tokens` of the period */
  unpriced_tokens?: number;
  /** the 5 most expensive projects of the window (period-level rows, so never the day remainder `other`) */
  top_projects?: StatusTop[];
  top_models?: StatusTop[];
  /** last7 and last30 only: the previous period of equal length. Absent on `today` (its previous is a whole day, a misleading percentage). */
  trend?: { previous_cost_usd: number | null; cost_change_pct: number | null };
  /** today only: requests per local hour of the day (24 numbers); absent when the record has none */
  by_hour?: number[];
  /** last7 and last30 only: cost per day, in date order */
  daily?: { date: string; cost_usd: number | null }[];
}

/** One grouped entry as `groupRows` returns it (`cost` is null when everything of the entry is unpriced). */
export interface StatusGroup {
  name: string;
  cost: number | null;
  requests: number;
}

export interface StatusGroups {
  projects: StatusGroup[];
  models: StatusGroup[];
}

export interface StatusTop {
  name: string;
  /** null when all of the entry's usage is unpriced */
  cost_usd: number | null;
  requests: number;
}

export interface StatusRateLimit {
  hits: number;
  /** ISO time of the latest 429 */
  lastAt: string;
  /** ISO time the limit resets, or null when the log did not say */
  resetsAt: string | null;
}

/** One project of a target: its display name, its cost of the last 30 days and whether the target publishes it. */
export interface StatusProject {
  name: string;
  /** null when all of the project's usage is unpriced; 0 when it had none */
  cost30: number | null;
  on: boolean;
  /** present only when more than one project root has this display name (a list publishes all of them, summed) */
  roots?: number;
}

/** What the newest real `meter sync` did for one target: the menu shows a refusal here, not in a log nobody reads. */
export type StatusLastRun = LastRun;

/** One publish target as the menu reads it: its board link, its last publish and every project. */
export interface StatusTarget {
  name: string;
  /** the target's kind when it is not `corlecti-map` (absent on a Map target, as in every file of an older build) */
  kind?: "file";
  /** `false` only on a Map target that names no board: nothing is published there; absent otherwise, and in older files */
  board?: false;
  mapUrl: string | null;
  lastPublishAt: string | null;
  projects: StatusProject[];
  /**
   * `all`: the target publishes every project (its rows cannot be switched one by one); `list`: only the projects it lists. Absent in a file
   * of an older build, which a reader treats as `list`.
   */
  projectsMode?: "all" | "list";
  /** null when no `meter sync` ever ran for this target; added by `meter status` only, absent in `meter projects --json` */
  lastRun?: StatusLastRun | null;
  /** `false` only when the target is off (config `publish.<name>.enabled`); absent while it is on, and in older files */
  enabled?: false;
  /**
   * The switchable items of the target (`publish.<name>.byHour`, `.tables.<slot>`) with the config value and whether the
   * target really receives each; added by `meter status` only. Absent in a file of an older build.
   */
  items?: StatusItem[];
}

/** One switch of a target: its dotted key, its words, the config value and the effective result. */
export interface StatusItem {
  key: string;
  label: string;
  on: boolean;
  sent: boolean;
}

/** A remote (config `remotes`) whose last pull failed: the menu bar says `<label>: not reached since <since>`. */
export interface StatusRemote {
  label: string;
  /** ISO time of the first failed pull since the last one that worked */
  since: string;
}

/** One window of the subscription's limits (config `limits`), as its newest reading of any source reported it. */
export interface StatusLimitWindow {
  /** the window's key: `five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet`, or a scoped `seven_day_<scope>` */
  window: string;
  /** percent of the window's limit used, 0-100 */
  utilization: number;
  /** ISO time the window resets; null when the reading named none */
  resetsAt: string | null;
  /** where the newest reading came from; local only (never published); absent in files of an older build */
  source?: "statusline" | "manual" | "oauth";
}

/** One product's part of the week and its API-equivalent dollars. */
export interface StatusLimitBreakdownRow {
  /** the endpoint's key (`claude_code`, `chat`, `cowork`, `other`, or one this build does not know) */
  key: string;
  displayName: string;
  /** share of the week's use, 0-100 */
  percent: number;
  /** points of the weekly limit */
  percentOfLimit: number;
  /** API-equivalent dollars, rounded to the cent; null while the estimate is withheld */
  usd: number | null;
  /** `measured`: Claude Code's cost as the meter measures it; `estimate`: its points times the price of one point */
  basis: "measured" | "estimate";
}

/**
 * The week's split by product (the endpoint's `seven_day_breakdown`) with its dollar estimate: Claude Code's measured cost
 * over the split's window divided by its points of the limit is the price of one point (`usdPerPercent`); every other
 * product and the whole limit (`limitUsd`, 100 points) are that price times their points. Withheld (`withheld` names why,
 * every dollar null) when the base is too small or the meter does not cover the window.
 */
export interface StatusLimitBreakdown {
  /** ISO start of the window the split covers */
  windowStartedAt: string;
  /** ISO time the endpoint computed the split */
  asOf: string;
  rows: StatusLimitBreakdownRow[];
  usdPerPercent: number | null;
  limitUsd: number | null;
  withheld: string | null;
}

/**
 * The subscription's limit use (config `limits`): per window the newest reading of any source (status line, typed, endpoint)
 * and, when the figures are not current, why and since when (`stale`, or the endpoint's failure). The figures of a run
 * with a problem are the last good ones: `fetchedAt` is their age.
 */
export interface StatusLimits {
  /** the newest shown reading; null when no window is shown */
  fetchedAt: string | null;
  windows: StatusLimitWindow[];
  problem: { reason: string; since: string } | null;
  /** config `limits.publish`: whether boards with all projects may receive the plan-limit tables; absent in files of an older build */
  publish?: boolean;
  /**
   * config `limits.notify`: the notifications before a limit runs out, for the menu's switches; absent in files of an older
   * build, as are `speed` (a 5-hour limit that burns fast) and `back` (a used-up limit that has reset)
   */
  notify?: { fiveHour: boolean; week: boolean; speed?: boolean; back?: boolean };
  /** the newest endpoint fetch's split by product; absent without `limits.oauthUsage` or when that answer had none */
  breakdown?: StatusLimitBreakdown;
  /** the plan of the newest reading: the typed `limits.plan`, else Anthropic's name (`planDisplayName`), else the raw tier (in words where the meter knows it, `Max 5x`); absent when it had none */
  plan?: string;
  /** where `plan` came from: Claude Code's profile, or the config (local only: never published); present with `plan` */
  planOrigin?: "claude_code" | "user";
  /**
   * The logs hold no use after `since` (the week's newest reading, or work that is part of it) and were read up to `until`, at
   * least an hour later: the figure of the week still stands then, as far as this Mac knows. Absent else.
   */
  idle?: { since: string; until: string };
  /**
   * What may be said of the running week at the average pace so far: whether it `lasts` until its reset, will be `close` or may
   * fall `short`, the sentence the page and the menu say it with, and the reset it is about. Absent while nothing can be said
   * (too few readings, or one a day old with work after it) and in files of an older build.
   */
  forecast?: { verdict: "lasts" | "close" | "short"; text: string; resetsAt: string };
  /**
   * The grants of the running windows, by window then time: part of a window's limit given back before its reset (a reading
   * at least 5 points under the level, the reset unchanged), the level before and the reading after. Local only (the tables
   * carry `level_pct` and `granted_pct` instead). Absent when there is none.
   */
  grants?: StatusLimitGrant[];
}

/** One grant of a running window (`StatusLimits.grants`). */
export interface StatusLimitGrant {
  window: string;
  /** ISO time of the reading that showed the lower figure */
  at: string;
  /** the level before the grant, 0-100 */
  beforePct: number;
  /** the reading after it, 0-100 */
  afterPct: number;
}

/** How often the job reads and publishes, and after how many seconds without either the menu calls it late. */
export interface StatusRhythm {
  readSeconds: number;
  publishSeconds: number;
  readLateSeconds: number;
  publishLateSeconds: number;
}

/** One session that waits, as `corlecti-meter/waiting@1` has it, without its id. */
export interface StatusWait {
  /** display name; null: the history does not know the session */
  project: string | null;
  kind: "command" | "tool" | "background_command" | "wakeup";
  inSubAgent: boolean;
  /** when the call, the command or the wake-up was made */
  openedAt: string;
  /** nothing has happened in the session since then */
  since: string;
  /** `waits`: it cannot go on before that ends; `runs`: a background command runs and the session is silent */
  certainty: "waits" | "runs";
  /** when a wake-up is due; null for every other kind */
  until: string | null;
}

/** Config `notify`; `problem`: a notification is switched on and does not come, since when and why. Absent while they work. */
export interface StatusNotify {
  asleepMinutes: number | null;
  /** the notices that a session is done and that it waits for the person; absent in files of an older build */
  sessionDone?: boolean;
  sessionAsks?: boolean;
  /**
   * what became of the hooks those two come through: `installed`, `not installed`, `by hand`, `switched off`, or a sentence
   * about what is gone
   */
  hooks?: string;
  /** config `notify.cacheExpires`; absent in files of an older build */
  cacheExpires?: boolean;
  problem?: { reason: string; since: string };
}

/** Which sessions of Claude Code had waited for `afterMinutes` or longer at `generatedAt`, the certain ones first, then the longest. */
export interface StatusWaiting {
  afterMinutes: number;
  /** empty: nobody waits */
  sessions: StatusWait[];
}

export interface StatusObject {
  schema: typeof STATUS_SCHEMA;
  generatedAt: string;
  today: StatusWindow;
  last7: StatusWindow;
  last30: StatusWindow;
  /** the last successful ingest run, even a quiet one; null if never */
  lastIngestAt: string | null;
  lastPublishAt: string | null;
  /** the latest 429 of the last 7 days; null when there was none */
  rateLimit: StatusRateLimit | null;
  valueMultiple: number | null;
  mapUrl: string | null;
  /** every publish target, in config order; absent in files written by an older build */
  targets?: StatusTarget[];
  /** the resolved `menuBar` of the config, for the plugin's Display submenu; absent in files of an older build */
  display?: MenuBar;
  /** the meter's configured IANA zone (`config.timezone`): the plugin dates the slots of its spark line in it; absent in files of an older build */
  timezone?: string;
  /** the rhythm of the background job, for the menu; absent in files of an older build */
  rhythm?: StatusRhythm;
  /** the enabled remotes whose last pull failed; absent when none did (and always without remotes) */
  remotes?: StatusRemote[];
  /** the subscription's limit use; present only when the config's `limits.enabled` is true */
  limits?: StatusLimits;
  /** config `notify`: the minutes of the notice about a waiting session, null while it is off; absent in files of an older build */
  notify?: StatusNotify;
  /** absent: it could not be told which sessions live, the Claude Code source is off, or an older build wrote the file */
  waiting?: StatusWaiting;
  /** the config file the meter read, for the menu's `Open config.json`; present only when the file exists */
  configPath?: string;
  /**
   * when every figure of the file but `limits` was counted, and a hash of what they were counted from (program, config, newest
   * read and publish). The job reads it: while it holds, a run that reads the plan limits alone writes only `limits` anew.
   * Absent in files of an older build
   */
  figures?: { at: string; of: string };
  /**
   * what the config holds that this copy of the meter does not know, one sentence each: a typing error, or a setting of a newer
   * version. While it is there nothing is published. Absent when everything is known, and in files of an older build
   */
  unknownSettings?: string[];
  /** `true` only while no log was ever read and Claude Code has left none on this Mac: "no ingest yet" is then not a failure */
  noLogs?: true;
  warnings: string[];
}

export interface StatusInputs {
  now: string;
  today: PeriodObject;
  last7: PeriodObject;
  last30: PeriodObject;
  /**
   * The grouped rows of each window (project and model, already cut to the top and ordered by the caller from `groupRows`);
   * the contract only renames `cost` to `cost_usd`. Absent: the windows carry no top lists.
   */
  tops?: { today: StatusGroups; last7: StatusGroups; last30: StatusGroups };
  lastIngestAt: string | null;
  lastPublishAt: string | null;
  rateLimit: StatusRateLimit | null;
  planPriceUsd: number | null;
  /** the first target's: `mapUrl` of the file is its board */
  publish: { url: string; boardId: string | null };
  targets?: StatusTarget[];
  /** passed in by the caller (this module stays pure): the config's resolved `menuBar` */
  display?: MenuBar;
  /** passed in by the caller: the config's resolved `timezone` */
  timezone?: string;
  rhythm?: StatusRhythm;
  /** the remotes whose last pull failed; an empty list is left out of the file */
  remotes?: StatusRemote[];
  /** absent (the module is off): the file has no `limits` */
  limits?: StatusLimits;
  /** passed in by the caller: the config's resolved `notify` */
  notify?: StatusNotify;
  /** absent: not told */
  waiting?: StatusWaiting;
  /** the config file's path, only when it exists */
  configPath?: string;
  figures?: StatusObject["figures"];
  /** the config's `unknownSettings`; absent: everything is known */
  unknownSettings?: string[];
  /** passed in by the caller; absent: not said */
  noLogs?: true;
  warnings: string[];
}

function tops(group: StatusGroups | undefined): Pick<StatusWindow, "top_projects" | "top_models"> {
  if (group === undefined) return {};
  const rename = (g: StatusGroup): StatusTop => ({ name: g.name, cost_usd: g.cost, requests: g.requests });
  return { top_projects: group.projects.map(rename), top_models: group.models.map(rename) };
}

function window(period: PeriodObject, kind: "today" | "span", group: StatusGroups | undefined): StatusWindow {
  const base: StatusWindow = {
    cost_usd: period.totals.cost_usd,
    requests: period.totals.requests,
    prompts: period.totals.prompts,
    tokens: period.totals.tokens,
    sessions: period.totals.sessions,
    unpriced_tokens: period.totals.unpriced_tokens,
    ...tops(group),
  };
  if (kind === "today") {
    const byHour = period.days[0]?.by_hour;
    return byHour === undefined ? base : { ...base, by_hour: byHour };
  }
  return {
    ...base,
    trend: { previous_cost_usd: period.trend.cost_usd, cost_change_pct: period.trend.cost_change_pct },
    daily: period.days.map((d) => ({ date: d.date, cost_usd: d.cost_usd })),
  };
}

/**
 * "Open map" target: the board page on the host of `publish.url`, or null without a board id (there is no config key
 * for it). Only https URLs qualify; anything else is null rather than a link to somewhere unintended.
 */
export function mapUrlOf(publish: { url: string; boardId: string | null }): string | null {
  if (publish.boardId === null) return null;
  try {
    const url = new URL(publish.url);
    return url.protocol === "https:" ? `${url.origin}/board/${encodeURIComponent(publish.boardId)}` : null;
  } catch {
    return null;
  }
}

/** The latest 429 inside `[fromUtc, toUtc)` with the hit count; null when there was none. */
export function latestRateLimit(
  hits: { tsUtc: string; resetsAt: number | null }[],
  range: { fromUtc: string; toUtc: string },
): StatusRateLimit | null {
  const inside = hits
    .filter((h) => h.tsUtc >= range.fromUtc && h.tsUtc < range.toUtc)
    .sort((a, b) => (a.tsUtc < b.tsUtc ? -1 : a.tsUtc > b.tsUtc ? 1 : 0));
  const latest = inside[inside.length - 1];
  if (latest === undefined) return null;
  return {
    hits: inside.length,
    lastAt: latest.tsUtc,
    resetsAt: latest.resetsAt === null ? null : new Date(latest.resetsAt * 1000).toISOString(),
  };
}

/** Pure: the numbers of three rolled-up windows plus the bookkeeping times, as the menu bar reads them. */
export function buildStatus(inputs: StatusInputs): StatusObject {
  const last30Cost = inputs.last30.totals.cost_usd;
  const multiple = last30Cost === null ? null : valueMultiple(last30Cost, inputs.planPriceUsd);
  return {
    schema: STATUS_SCHEMA,
    generatedAt: inputs.now,
    today: window(inputs.today, "today", inputs.tops?.today),
    last7: window(inputs.last7, "span", inputs.tops?.last7),
    last30: window(inputs.last30, "span", inputs.tops?.last30),
    lastIngestAt: inputs.lastIngestAt,
    lastPublishAt: inputs.lastPublishAt,
    rateLimit: inputs.rateLimit,
    valueMultiple: multiple === null ? null : Math.round(multiple * 100) / 100,
    mapUrl: mapUrlOf(inputs.publish),
    ...(inputs.targets === undefined ? {} : { targets: inputs.targets }),
    ...(inputs.display === undefined ? {} : { display: inputs.display }),
    ...(inputs.timezone === undefined ? {} : { timezone: inputs.timezone }),
    ...(inputs.rhythm === undefined ? {} : { rhythm: inputs.rhythm }),
    ...(inputs.remotes === undefined || inputs.remotes.length === 0 ? {} : { remotes: inputs.remotes }),
    ...(inputs.limits === undefined ? {} : { limits: inputs.limits }),
    ...(inputs.notify === undefined ? {} : { notify: inputs.notify }),
    ...(inputs.waiting === undefined ? {} : { waiting: inputs.waiting }),
    ...(inputs.configPath === undefined ? {} : { configPath: inputs.configPath }),
    ...(inputs.figures === undefined ? {} : { figures: inputs.figures }),
    ...(inputs.unknownSettings === undefined ? {} : { unknownSettings: inputs.unknownSettings }),
    ...(inputs.noLogs === undefined ? {} : { noLogs: inputs.noLogs }),
    warnings: [...new Set(inputs.warnings)],
  };
}
