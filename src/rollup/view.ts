import type { PeriodObject } from "../contract/period.js";
import { addDays } from "../rules/day.js";

// Plain-text and Markdown views of a period object, for `meter query` and `meter report`. They only reformat the
// object; every number is the one in the contract (SSOT).

export interface Group {
  name: string;
  /** cents-exact sum of the rows' costs; null when every row of the group is unpriced */
  cost: number | null;
  requests: number;
}

export function money(value: number | null): string {
  return value === null ? "n/a" : `$${value.toFixed(2)}`;
}

/** The period's rows grouped by project or by model, most expensive first. */
export function groupRows(period: PeriodObject, by: "project" | "model"): Group[] {
  const groups = new Map<string, { cents: number; known: boolean; requests: number }>();
  for (const row of period.rows) {
    const key = row[by];
    const group = groups.get(key) ?? { cents: 0, known: false, requests: 0 };
    if (row.cost_usd !== null) {
      group.cents += Math.round(row.cost_usd * 100);
      group.known = true;
    }
    group.requests += row.requests;
    groups.set(key, group);
  }
  return [...groups]
    .map(([name, g]) => ({ name, cost: g.known ? g.cents / 100 : null, requests: g.requests }))
    .sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function summaryLine(period: PeriodObject): string {
  const t = period.totals;
  return `≈ ${money(t.cost_usd)} API-equivalent · ${t.requests} requests · ${t.prompts} prompts · ${t.sessions} sessions · ${t.projects} projects`;
}

/** The days of a rolling period: its name and how many days end with its first one's count. */
const ROLLING: Readonly<Record<string, number>> = { last7: 7, last30: 30 };

/** `2026-11-11 to 2026-12-10 (last 30 days, UTC)`; a day or a month is its own name. */
export function heading(period: { period: string; kind: string; tz: string }): string {
  const days = ROLLING[period.kind];
  if (days === undefined) return `${period.period} (${period.kind}, ${period.tz})`;
  return `${period.period} to ${addDays(period.period, days - 1)} (last ${days} days, ${period.tz})`;
}

/**
 * Text as a terminal may have it: each control character is written as its escape (`\u001b`), so a folder name or a model id
 * cannot colour the terminal, set its title or break a line. Inside JSON the escape means the same character.
 */
export function visible(text: string): string {
  return text.replace(
    /[\p{Cc}\p{Zl}\p{Zp}]/gu,
    (char) => `\\u${(char.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`,
  );
}

function pad(cells: string[][]): string[] {
  const widths = (cells[0] ?? []).map((_, i) => Math.max(...cells.map((row) => (row[i] ?? "").length)));
  return cells.map((row) =>
    row
      .map((cell, i) => cell.padEnd(widths[i] ?? 0))
      .join("  ")
      .trimEnd(),
  );
}

/** A compact text table; the first row is the header. */
export function textTable(rows: string[][]): string {
  return pad(rows.map((row) => row.map(visible))).join("\n");
}

/** One cell of a Markdown table: a name in it is text, never the end of the cell, a link, code or a tag. */
export function markdownCell(text: string): string {
  return visible(text).replace(/[\\|[\]<`]/g, "\\$&");
}

/** A Markdown table; the first row is the header. */
export function markdownTable(rows: string[][], rightAligned: number[]): string {
  const [head = [], ...body] = rows;
  const line = (cells: string[]): string => `| ${cells.map(markdownCell).join(" | ")} |`;
  const rule = `|${head
    .map((_, i) => (rightAligned.includes(i) ? "---:" : "---"))
    .map((r) => ` ${r} `)
    .join("|")}|`;
  return [line(head), rule, ...body.map(line)].join("\n");
}
