import { dayShort, localTime } from "../../../rules/date-text.js";
import type { PlanOriginWord } from "./model.js";

// Plain text formatting shared by the page's parts. Every figure and string of the page is made here, in TypeScript;
// the page's one script never formats anything.

export function esc(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function grouped(n: number): string {
  return n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** `≈ $1,234.50 API`; an unknown cost is `n/a`, never $0. */
export function api(cost: number | null): string {
  return cost === null ? "≈ n/a API" : `≈ $${grouped(cost)} API`;
}

export function dollars(cost: number | null): string {
  return cost === null ? "n/a" : `$${grouped(cost)}`;
}

/** A count with thousands separators; an absent figure (null: its table is not there) is `n/a`, never 0. */
export function count(n: number | null): string {
  return n === null ? "n/a" : n.toLocaleString("en-US");
}

export function plural(n: number | null, one: string, many: string): string {
  return n === null ? `n/a ${many}` : `${count(n)} ${n === 1 ? one : many}`;
}

// The menu's rules (`src/menu/text.ts`): 999 | 850K | 1.2M | 2.5B.
export function compact(n: number): string {
  if (n >= 999_950_000) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 999_500) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}K`;
  return String(n);
}

/** A limit's use in whole percent; 100 is said only when it is used up. */
export function limitPercent(used: number): number {
  return used < 100 ? Math.min(99, Math.round(used)) : Math.round(used);
}

/** The same in words: a use that would round to 0 is not nothing. */
export function percentText(used: number): string {
  return used > 0 && limitPercent(used) === 0 ? "under 1%" : `${limitPercent(used)}%`;
}

/** An hourly request count short enough for a tip: 640, 1.6K, 15K, 1.2M. The exact figures are in the name of the bars' picture. */
export function hourCount(n: number): string {
  if (n >= 999_500) return `${(n / 1e6).toFixed(1)}M`.replace(".0M", "M");
  if (n >= 10_000) return `${Math.round(n / 1000)}K`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`.replace(".0K", "K");
  return String(n);
}

/** `October 2026` from a date or a month label. */
export function monthName(date: string): string {
  return new Date(`${date.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** `↑ 12.4%`: a change with its direction as an arrow, never as a colour alone. */
export function arrowed(pct: number): string {
  return `${pct > 0 ? "↑" : pct < 0 ? "↓" : "→"} ${Math.abs(pct).toFixed(1)}%`;
}

/** Both ends of a window: `16 – 22 Dec`, `23 Nov – 22 Dec`, `23 Nov 2025 – 5 Jan 2026`. */
export function rangeText(start: string, end: string): string {
  if (start === end) return dayShort(end, end);
  if (start.slice(0, 7) === end.slice(0, 7)) return `${Number(start.slice(8, 10))} – ${dayShort(end, end)}`;
  return `${dayShort(start, end)} – ${dayShort(end, start)}`;
}

/** `22 Dec, 15:01`: the time of a reading in the page's zone. */
export function stampText(iso: string, tz: string, today: string): string {
  const at = localTime(iso, tz);
  return `${dayShort(at.slice(0, 10), today)}, ${at.slice(11)}`;
}

/** Attributes of a part that is only true between two instants; hidden when `at` is outside them. */
export function between(after: number | null, before: number | null, at: number): string {
  const iso = (ms: number): string => new Date(ms).toISOString();
  const on = (after === null || at >= after) && (before === null || at < before);
  return `${after === null ? "" : ` data-after="${iso(after)}"`}${before === null ? "" : ` data-before="${iso(before)}"`}${on ? "" : " hidden"}`;
}

/** Where a plan's name came from, in words. */
export function planOriginText(origin: PlanOriginWord): string {
  return origin === "user" ? "set by you" : "from Claude Code";
}

/**
 * "Back to this limit week" in the header of the table or the details: the chart and the cards have the way back from a day, so
 * this one is for a page where both are hidden (interact.ts).
 */
export function awayButton(panel: "tables" | "details"): string {
  return `<button type="button" class="btn" data-act="period" data-far="${panel}" hidden>Back to <span class="back-name"></span></button>`;
}

/** A block of the page: its heading with the tools beside it, and its body. The `<section class="block">` is the panel's. */
export function frame(title: string, tools: string, body: string): string {
  return `<header><h2>${title}</h2>${tools}</header>
<div class="in">
${body}
</div>`;
}
