import { createHash } from "node:crypto";
import type { ActivityObject, PeriodObject, PeriodRow } from "../../contract/period.js";
import { MAX_BLOCK_BYTES, PERIOD_SCHEMA } from "../../contract/period.js";
import { type PricingTable, tableAsWritten } from "../../pricing/cost.js";
import { markdownCell } from "../../rollup/view.js";
import { ACTIVITY_TABLE_TITLE, looksLikePath, USAGE_TABLE_TITLE } from "../../tables/tables.js";
import type { SinkObject, SinkPeriod } from "../types.js";
import { HOWTO_BODY, ROOT_BODY } from "./agent-doc.js";
import { SinkRefusal } from "./client.js";

// The one module that knows what a Corlecti Map block looks like: contract objects in, `{title,
// metaDescription, content}` out, pure. A fork that wants another layout replaces this file; nothing else knows it.
// A change to anything a reader can see raises LAYOUT_VERSION, which changes every hash and republishes.
// The board's text, beside the two data tables: the root; `Summary` with `Today` / `Last 7 days` / `Last 30 days`, each
// a full record (figures, by project, largest rows); the agent guide and the price table; `Usage` with one block per calendar
// month, the newest first; and `Activity since <month>`, prompts per month, the newest first. No JSON and no clock in a body:
// the tables are the machine-readable copy, and an hour that changed nothing renders byte for byte what is already there.

export const LAYOUT_VERSION = "5";

export const ROOT_TITLE = "AI Usage — Corlecti Meter";
export const SUMMARY_TITLE = "Summary";
export const USAGE_TITLE = "Usage";
export const ACTIVITY_PLACEHOLDER_TITLE = "Activity";
export const HOWTO_TITLE = "How agents read this map";
export const PRICING_TITLE = "Pricing & basis";

// The block body (64 KB of `content`; a block over it is refused alone, never sent) is defined in the contract.
export { MAX_BLOCK_BYTES };

/** Rows of the "Largest rows" table; the rest are in `Usage by day`. */
const TABLE_ROWS = 10;
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export interface BlockText {
  title: string;
  metaDescription: string;
  content: string;
}

export interface Slot {
  /** key of the parent slot; null for the root */
  parent: string | null;
  /** 0 root, 1 its children, 2 theirs: blocks are created tier by tier */
  depth: number;
  /** sibling order (`position.x`) */
  order: number;
  role: "root" | "phase" | "note" | "reference";
  /** how an existing block is recognised: a title prefix for a title that carries a date (Today) */
  titlePrefix: string | null;
  /** the title of the block `map init` makes for a slot whose real title carries a date; recognised beside the prefix */
  placeholderTitle: string | null;
  /** width of the block when it is created; an existing block is never resized (the owner's hand-set size stays) */
  width: number;
}

const FIXED: Record<string, Slot> = {
  root: {
    parent: null,
    depth: 0,
    order: 0,
    role: "root",
    titlePrefix: null,
    placeholderTitle: null,
    width: 400,
  },
  summary: {
    parent: "root",
    depth: 1,
    order: 0,
    role: "phase",
    titlePrefix: null,
    placeholderTitle: null,
    width: 300,
  },
  today: {
    parent: "summary",
    depth: 2,
    order: 0,
    role: "note",
    titlePrefix: "Today · ",
    placeholderTitle: "Today",
    width: 820,
  },
  last7: {
    parent: "summary",
    depth: 2,
    order: 1,
    role: "note",
    titlePrefix: null,
    placeholderTitle: null,
    width: 820,
  },
  last30: {
    parent: "summary",
    depth: 2,
    order: 2,
    role: "note",
    titlePrefix: null,
    placeholderTitle: null,
    width: 820,
  },
  howto: {
    parent: "summary",
    depth: 2,
    order: 3,
    role: "reference",
    titlePrefix: null,
    placeholderTitle: null,
    width: 520,
  },
  pricing: {
    parent: "summary",
    depth: 2,
    order: 4,
    role: "reference",
    titlePrefix: null,
    placeholderTitle: null,
    width: 760,
  },
  usage: {
    parent: "root",
    depth: 1,
    order: 1,
    role: "phase",
    titlePrefix: null,
    placeholderTitle: null,
    width: 300,
  },
  activity: {
    parent: "root",
    depth: 1,
    order: 2,
    role: "note",
    titlePrefix: "Activity since ",
    placeholderTitle: ACTIVITY_PLACEHOLDER_TITLE,
    width: 520,
  },
};

const MONTH_KEY = /^month:(\d{4})-(0[1-9]|1[0-2])$/;

/** True for a month slot key (`month:2026-10`). */
export function isMonthKey(key: string): boolean {
  return MONTH_KEY.test(key);
}

/**
 * Where a slot sits in the map. Throws for a key the layout does not know. A month hangs under `Usage`; its order is the
 * month counted backwards, so the newest month sorts first among its siblings.
 */
export function slotOf(key: string): Slot {
  const fixed = FIXED[key];
  if (fixed !== undefined) return fixed;
  const month = key.match(MONTH_KEY);
  if (month !== null) {
    const order = -(Number(month[1]) * 12 + Number(month[2]));
    return {
      parent: "usage",
      depth: 2,
      order,
      role: "note",
      titlePrefix: null,
      placeholderTitle: null,
      width: 820,
    };
  }
  throw new Error(`unknown slot "${key}"`);
}

// ---- formatting -----------------------------------------------------------------------------------------------

function num(value: number): string {
  return value.toLocaleString("en-US");
}

/** A cost with thousands separators, like the token and request counts beside it: `$18,216.24`; null is `n/a`, never $0. */
function usd(value: number | null): string {
  if (value === null) return "n/a";
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function compact(value: number): string {
  if (value >= 1e9) return `${(value / 1e9).toFixed(1)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
  return String(value);
}

function monthName(period: string): string {
  const [year = "", month = "1"] = period.split("-");
  return `${MONTHS[Number(month) - 1] ?? month} ${year}`;
}

/** The slot key of a month block's title (`October 2026` → `month:2026-10`); null for any other title. */
export function monthKeyOfTitle(title: string): string | null {
  const match = title.match(/^([A-Z][a-z]+) (\d{4})$/);
  if (match === null) return null;
  const index = MONTHS.indexOf(match[1] ?? "");
  return index === -1 ? null : `month:${match[2]}-${String(index + 1).padStart(2, "0")}`;
}

/** A table cell: no line break, no markup. */
function cell(text: string): string {
  return markdownCell(text.replace(/\s+/g, " ").trim());
}

function fenced(json: string): string {
  return `\`\`\`json\n${json}\n\`\`\``;
}

function titleOf(object: SinkObject): string {
  switch (object.kind) {
    case "month":
      return monthName(object.period);
    case "activity":
      return `Activity since ${monthName(object.period)}`;
    case "today":
      return `Today · ${object.period}`;
    case "last7":
      return "Last 7 days";
    case "last30":
      return "Last 30 days";
    default:
      return object.period;
  }
}

function byCostDesc(a: PeriodRow, b: PeriodRow): number {
  const ca = a.cost_usd ?? -1;
  const cb = b.cost_usd ?? -1;
  if (ca !== cb) return cb - ca;
  return a.project === b.project ? (a.model < b.model ? -1 : 1) : a.project < b.project ? -1 : 1;
}

function topProject(rows: PeriodRow[]): string | null {
  const cents = new Map<string, number>();
  for (const r of rows) {
    if (r.cost_usd === null || r.project === "other") continue;
    cents.set(r.project, (cents.get(r.project) ?? 0) + Math.round(r.cost_usd * 100));
  }
  let best: string | null = null;
  for (const [project, value] of cents) {
    const bestValue = best === null ? -1 : (cents.get(best) ?? -1);
    if (value > bestValue || (value === bestValue && best !== null && project < best)) best = project;
  }
  return best;
}

interface ProjectTotal {
  project: string;
  requests: number;
  /** the sum of the rows' cents (rows are already rounded to cents); null when no row of the project is priced */
  cents: number | null;
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
}

function byProjectCostDesc(a: ProjectTotal, b: ProjectTotal): number {
  const ca = a.cents ?? -1;
  const cb = b.cents ?? -1;
  if (ca !== cb) return cb - ca;
  return a.project < b.project ? -1 : a.project > b.project ? 1 : 0;
}

/** One entry per project, every host, tool and model summed; a null-cost row adds nothing, and all-null stays null. */
function projectTotals(rows: PeriodRow[]): ProjectTotal[] {
  const totals = new Map<string, ProjectTotal>();
  for (const r of rows) {
    const total = totals.get(r.project) ?? {
      project: r.project,
      requests: 0,
      cents: null,
      input: 0,
      output: 0,
      cache_read: 0,
      cache_write: 0,
    };
    total.requests += r.requests;
    total.input += r.input;
    total.output += r.output;
    total.cache_read += r.cache_read;
    total.cache_write += r.cache_write;
    if (r.cost_usd !== null) total.cents = (total.cents ?? 0) + Math.round(r.cost_usd * 100);
    totals.set(r.project, total);
  }
  return [...totals.values()].sort(byProjectCostDesc);
}

/** The "By project" table: every project, no row cap (the block body limit is the guard). */
function byProjectTable(rows: PeriodRow[]): string {
  return [
    "| Project | Requests | API cost | Input | Output | Cache read | Cache write |",
    "|---|---:|---:|---:|---:|---:|---:|",
    ...projectTotals(rows).map(
      (p) =>
        `| ${cell(p.project)} | ${num(p.requests)} | ${usd(p.cents === null ? null : p.cents / 100)} | ${num(p.input)} | ${num(p.output)} | ${num(p.cache_read)} | ${num(p.cache_write)} |`,
    ),
  ].join("\n");
}

function moreRows(count: number): string {
  return count === 1 ? "1 more row" : `${count} more rows`;
}

function totalTokens(object: PeriodObject): number {
  const t = object.totals;
  return t.tokens.input + t.tokens.output + t.tokens.cache_read + t.tokens.cache_write;
}

/**
 * The text of a usage period (Today, Last 7 days, Last 30 days, a month): the headline figures, the table by project and
 * the largest project × model rows. No JSON and no `generated_at`: the days are in the data tables, and nothing in the text
 * carries a clock, so an hour that changed nothing renders byte for byte what is already there.
 */
export function renderUsagePeriod(object: PeriodObject): BlockText {
  const title = titleOf(object);
  const t = object.totals;
  const top = topProject(object.rows);
  const metaDescription = [
    `≈ ${usd(t.cost_usd)} API`,
    `${compact(totalTokens(object))} tokens`,
    `${num(t.requests)} requests`,
    ...(top === null ? [] : [`top: ${top}`]),
  ].join(" · ");
  const figures = [
    `≈ ${usd(t.cost_usd)} API-equivalent`,
    `${num(t.requests)} requests`,
    `${num(t.prompts)} prompts`,
    `${compact(totalTokens(object))} tokens`,
    `cost basis ${t.cost_basis}`,
    ...(t.unpriced_tokens > 0 ? [`${num(t.unpriced_tokens)} unpriced tokens`] : []),
  ].join(" · ");
  const sorted = [...object.rows].sort(byCostDesc);
  const shown = sorted.slice(0, TABLE_ROWS);
  const tables =
    shown.length === 0
      ? "_No usage rows in this period._"
      : [
          "## By project",
          "",
          byProjectTable(object.rows),
          "",
          "## Largest rows (project × model)",
          "",
          "| Project | Model | Requests | API cost | Input | Output | Cache read | Cache write |",
          "|---|---|---:|---:|---:|---:|---:|---:|",
          ...shown.map(
            (r) =>
              `| ${cell(r.project)} | ${cell(r.model)} | ${num(r.requests)} | ${usd(r.cost_usd)} | ${num(r.input)} | ${num(r.output)} | ${num(r.cache_read)} | ${num(r.cache_write)} |`,
          ),
          ...(sorted.length > shown.length
            ? ["", `_${moreRows(sorted.length - shown.length)} in \`${USAGE_TABLE_TITLE}\`._`]
            : []),
        ].join("\n");
  return {
    title,
    metaDescription,
    content: `# ${title}\n${figures}\n\n${tables}\n\nEvery day, project and model is in the tables \`${USAGE_TABLE_TITLE}\` and \`${ACTIVITY_TABLE_TITLE}\` on this board.\n`,
  };
}

/** Prompts, requests and active days per month since the first prompt, the newest month first. */
export function renderActivity(object: ActivityObject): BlockText {
  const title = titleOf(object);
  const months = new Map<string, { prompts: number; requests: number; active: number }>();
  for (const d of object.days) {
    const m = months.get(d.date.slice(0, 7)) ?? { prompts: 0, requests: 0, active: 0 };
    m.prompts += d.prompts;
    m.requests += d.requests;
    if (d.prompts > 0) m.active += 1;
    months.set(d.date.slice(0, 7), m);
  }
  const all = [...months.values()];
  const prompts = all.reduce((a, m) => a + m.prompts, 0);
  const requests = all.reduce((a, m) => a + m.requests, 0);
  const active = all.reduce((a, m) => a + m.active, 0);
  const table = [
    "| Month | Prompts | Requests | Active days |",
    "|---|---:|---:|---:|",
    ...[...months]
      .sort(([a], [b]) => (a < b ? 1 : -1))
      .map(([month, m]) => `| ${month} | ${num(m.prompts)} | ${num(m.requests)} | ${num(m.active)} |`),
  ].join("\n");
  return {
    title,
    metaDescription: `${num(prompts)} prompts on ${num(active)} active days since ${monthName(object.period)}`,
    content: `# ${title}\n${num(prompts)} prompts on ${num(active)} active days · ${num(requests)} requests\n\n${table}\n\nEvery day is in the table \`${ACTIVITY_TABLE_TITLE}\` on this board.\n`,
  };
}

/** The block text of one contract object: a usage period or the Activity record. */
export function renderPeriod(object: SinkObject): BlockText {
  return object.kind === "activity" ? renderActivity(object) : renderUsagePeriod(object);
}

/** What a headline block says until the first publish fills it (`map init`). */
export function renderPlaceholder(title: string): BlockText {
  return {
    title,
    metaDescription: "Filled by the first publish",
    content: "No usage published yet. `meter publish` fills this block.\n",
  };
}

export function renderRoot(): BlockText {
  return {
    title: ROOT_TITLE,
    metaDescription: "API-equivalent AI usage, written by Corlecti Meter. Start here.",
    content: ROOT_BODY,
  };
}

export function renderSummary(): BlockText {
  return {
    title: SUMMARY_TITLE,
    metaDescription: "Today, last 7 and 30 days, how to read this map, pricing",
    content: `Rolling views of the usage, rewritten when usage changes: \`Today\`, \`Last 7 days\`, \`Last 30 days\`, the explanation \`How agents read this map\`, and \`Pricing & basis\`. Month by month the usage is under \`${USAGE_TITLE}\`; day by day it is in two data tables: \`${USAGE_TABLE_TITLE}\` and \`${ACTIVITY_TABLE_TITLE}\`.\n`,
  };
}

export function renderUsage(): BlockText {
  return {
    title: USAGE_TITLE,
    metaDescription: "One block per calendar month, the newest first",
    content:
      "One block per calendar month, named `<Month> <year>`, the newest first. The current and the previous month are rewritten when usage changes; an older month keeps what it last showed. Every day is in the table `Usage by day`.\n",
  };
}

export function renderActivityPlaceholder(): BlockText {
  return {
    title: ACTIVITY_PLACEHOLDER_TITLE,
    metaDescription: "Prompts per month; filled by the first publish",
    content: "No activity published yet. `meter publish` fills this block.\n",
  };
}

export function renderHowTo(): BlockText {
  return {
    title: HOWTO_TITLE,
    metaDescription: "How to read the data tables: columns, keys, money, coverage, privacy",
    content: HOWTO_BODY,
  };
}

export function renderPricing(table: PricingTable): BlockText {
  const models = Object.entries(table.models);
  // a later price of a model says from when it holds; the first holds from the beginning and says nothing
  const rows = models.flatMap(([model, prices]) =>
    prices.map(({ from, ...p }) => ({
      name: from === "" ? model : `${model} (from ${from.replace("T", " ")} UTC)`,
      p,
    })),
  );
  const content = [
    `# ${PRICING_TITLE}`,
    `Price table version ${table.version} · USD per million tokens · source: ${table.source}`,
    "",
    "| Model | Input | Output | Cache read | Cache write 5m | Cache write 1h |",
    "|---|---:|---:|---:|---:|---:|",
    ...rows.map(
      ({ name, p }) =>
        `| ${cell(name)} | ${p.input} | ${p.output} | ${p.cacheRead} | ${p.cacheW5m} | ${p.cacheW1h} |`,
    ),
    "",
    "## Cost basis",
    "",
    "- `cc_allocated`: Claude Code's own session figure, spread over days and projects in proportion to list-price cost.",
    "- `logged_calibrated`: list price of the logged tokens times the calibration factor (sessions without a figure).",
    "- `logged`: list price of the logged tokens alone.",
    "- `mixed`: the rows of the total use different bases.",
    "",
    "Costs are API-equivalent list prices, not a bill. A model without a price here is never guessed: its tokens are reported as `unpriced_tokens`.",
    "",
    fenced(JSON.stringify(tableAsWritten(table))),
    "",
  ].join("\n");
  return {
    title: PRICING_TITLE,
    metaDescription: `price table ${table.version} · ${models.length} models`,
    content,
  };
}

// ---- hashes ---------------------------------------------------------------------------------------------------

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** The same for a block made of fixed text. */
export function textHash(text: string): string {
  return sha256(`${text}\n${LAYOUT_VERSION}`);
}

// ---- privacy ----------------------------------------------------------------------------------------------

type Numbers = Pick<
  PeriodRow,
  "requests" | "input" | "output" | "cache_read" | "cache_write" | "unpriced_tokens"
>;
const NUMBER_FIELDS: (keyof Numbers)[] = [
  "requests",
  "input",
  "output",
  "cache_read",
  "cache_write",
  "unpriced_tokens",
];

function addNullable(a: number | null, b: number | null): number | null {
  return a === null ? b : b === null ? a : a + b;
}

function foldRows(rows: PeriodRow[], allowed: Set<string>, hidden: Set<string>): PeriodRow[] {
  const out = new Map<string, PeriodRow>();
  for (const original of rows) {
    const visible = original.project === "other" || allowed.has(original.project);
    if (!visible) hidden.add(original.project);
    const next: PeriodRow = visible ? { ...original } : { ...original, project: "other" };
    const key = JSON.stringify([next.host, next.tool, next.project, next.model]);
    const found = out.get(key);
    if (found === undefined) {
      out.set(key, next);
      continue;
    }
    for (const field of NUMBER_FIELDS) found[field] += next[field];
    found.cost_usd = addNullable(found.cost_usd, next.cost_usd);
    found.cost_logged_usd = addNullable(found.cost_logged_usd, next.cost_logged_usd);
  }
  return [...out.values()];
}

/**
 * The allowlist of `publish.projects`: rows of every other project are folded into `other` (rows and day rows alike),
 * and a warning that names a hidden project (as a whole quoted name) is dropped. Applied before hashing and rendering, so a hidden project
 * never reaches the wire or the hash. `"all"` passes through untouched.
 */
export function restrictProjects(object: SinkObject, allowed: "all" | string[]): SinkObject {
  if (allowed === "all" || object.kind === "activity") return object;
  const allow = new Set(allowed);
  const hidden = new Set<string>();
  const rows = foldRows(object.rows, allow, hidden);
  const days = object.days.map((d) => ({ ...d, rows: foldRows(d.rows, allow, hidden) }));
  const restricted: PeriodObject = { ...object, rows, days };
  if (object.warnings !== undefined) {
    // a warning names a project in quotes (`display name "<name>" is shared by ...`): a hidden name is matched as that whole
    // quoted name, so a one-letter project cannot take the unpriced or omitted notices of the public record with it
    const kept = object.warnings.filter((w) => ![...hidden].some((name) => w.includes(`"${name}"`)));
    if (kept.length > 0) restricted.warnings = kept;
    else delete restricted.warnings;
  }
  return restricted;
}

// ---- fail-closed checks before the first request ----------------------------------------------------------

function expectedKind(key: string): string {
  if (key === "today" || key === "last7" || key === "last30" || key === "activity") return key;
  if (isMonthKey(key)) return "month";
  throw new SinkRefusal(`refusing to publish: unknown period key "${key}"`);
}

/** Refuses an unknown contract version, a key/kind mismatch, or a project name that looks like a path. */
export function assertPublishable(periods: SinkPeriod[]): void {
  for (const { key, object } of periods) {
    if (object.schema !== PERIOD_SCHEMA) {
      throw new SinkRefusal(
        `refusing ${key}: unknown schema "${String(object.schema)}" (this build writes ${PERIOD_SCHEMA})`,
      );
    }
    if (object.kind !== expectedKind(key)) {
      throw new SinkRefusal(`refusing ${key}: the object has kind "${object.kind}"`);
    }
    if (object.kind === "activity") continue; // an Activity record carries no project
    const names = [...object.rows, ...object.days.flatMap((d) => d.rows)].map((r) => r.project);
    const bad = names.find(looksLikePath);
    if (bad !== undefined) throw new SinkRefusal(`refusing ${key}: a project name looks like a path`);
  }
}
