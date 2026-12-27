import type { StatusLimits } from "../../../contract/status.js";
import { dayShort, weekdayName } from "../../../rules/date-text.js";
import { localDay } from "../../../rules/day.js";
import { FORECAST_LABEL, type WeekForecast } from "../../../rules/forecast.js";
import {
  runningWeek,
  WEEK_HOUR_MS,
  WEEK_HOURS,
  weekForecast,
  weekLastHour,
  weekLevels,
  weeklyNow,
  weekProjection,
} from "../../../rules/week.js";
import { between, dollars, esc, percentText, planOriginText } from "./format.js";
import type { WeekCurvePoint, WeekView } from "./model.js";

// The week chart (page side): one week of the weekly limit as steps, the compare week, the even pace and, for the
// running week, the projection at the average pace so far. View geometry over published cells only: the page has no clock,
// draws nothing past the last reading, never 0 for an hour without a reading, and adds no figure to the board. Colours are
// CSS classes (style.ts); the lines differ by dash and legend text, never by colour alone.

/** The plot's scale: x = 4 per hour of the week (0-672), y = 200 - 2 per percent. */
const WEEK_X = 4;
const WEEK_PLOT_W = WEEK_HOURS * WEEK_X;
const WEEK_PLOT_H = 200;
/** The published comparison is of the hour it was made in: this long after the page's data it is not "this hour" any more. */
const WEEK_FRESH = WEEK_HOUR_MS;
const WEEK_EVEN_PACE = `M0 ${WEEK_PLOT_H} L${WEEK_PLOT_W} 0`;
const WEEK_NO_CURVE =
  "No hourly readings for this week (the table Plan limit by hour of week is off, or the week is older than 8 weeks).";

/** A coordinate with at most one decimal (no float noise in a path). */
function weekNum(n: number): string {
  return String(Math.round(n * 10) / 10);
}

function weekY(pct: number): number {
  return WEEK_PLOT_H - 2 * pct;
}

/**
 * A week's line as steps: from its first point's hour, up at each new running maximum (a lower point draws nothing), down
 * at an hour that holds a grant (the level after it), to `endHour`. `M`/`H`/`V` only.
 */
function weekPath(curve: readonly WeekCurvePoint[], endHour: number): string {
  const first = curve[0];
  if (first === undefined) return "";
  let peak = first.pct;
  let x = first.hour * WEEK_X;
  const parts = [`M${weekNum(x)} ${weekNum(weekY(peak))}`];
  for (const point of curve.slice(1)) {
    const granted = (point.granted ?? 0) > 0;
    if (!granted && point.pct <= peak) continue;
    if (granted && point.pct === peak) continue;
    const to = point.hour * WEEK_X;
    if (to > x) parts.push(`H${weekNum(to)}`);
    parts.push(`V${weekNum(weekY(point.pct))}`);
    x = to;
    peak = point.pct;
  }
  const end = Math.max(x, endHour * WEEK_X);
  if (end > x) parts.push(`H${weekNum(end)}`);
  return parts.join(" ");
}

/** The hour a week's line runs to: the reset for a finished week, the time its figure stands to for the running one. */
function weekEndHour(week: WeekView, stands: number | undefined): number {
  return week.complete ? WEEK_HOURS : Math.min(WEEK_HOURS, weekLastHour(week, stands) ?? 0);
}

/** `2 Dec – 9 Dec`: the week from its first day to its reset day, the day the table names it by. */
function weekLabel(week: WeekView, today: string): string {
  return `${dayShort(week.weekStart, today)} – ${dayShort(week.weekEnd, today)}`;
}

/** The compare week: the list predecessor at most 8 days earlier on the same plan; else why there is none. */
function weekCompare(
  weeks: readonly WeekView[],
  at: number,
): { week: WeekView; note: null } | { week: null; note: string } {
  const before = weeks[at - 1];
  const week = weeks[at] as WeekView;
  const gap =
    before === undefined ? Number.POSITIVE_INFINITY : Date.parse(week.weekEnd) - Date.parse(before.weekEnd);
  if (before === undefined || !(gap <= 8 * 86_400_000))
    return { week: null, note: "No previous week to compare." };
  if (before.plan !== week.plan) {
    return {
      week: null,
      note: `The previous week was on another plan (${before.plan ?? "none"}); not compared.`,
    };
  }
  // older than the kept 8 weeks (or the curve table is off): said in one line, never a silent gap
  if (before.curve === null) return { week: null, note: "Previous week has no hourly curve." };
  return { week: before, note: null };
}

function weekSigned(n: number): string {
  const v = Math.round(n * 10) / 10;
  return `${v > 0 ? "+" : ""}${v} pts`;
}

/**
 * The numbers under the curve; names are HTML. A running week is compared only with the hour the last one was at, never with the
 * whole of it; a comparison that does not exist is left out (the note under the legend says why), and so is a cost no week has.
 */
function weekFacts(week: WeekView, weeks: readonly WeekView[], running: boolean, at: number): string {
  const synced = at + WEEK_FRESH;
  const besideNow = `<span${between(null, synced, at)}>vs last week at this hour</span><span${between(synced, null, at)}>vs last week at the last update</span>`;
  const facts: [string, string][] = [
    ["Peak", percentText(week.peakPct)],
    ...((week.grantedPct ?? 0) > 0
      ? ([["Given back", `+${Math.round((week.grantedPct ?? 0) * 10) / 10} pts`]] as [string, string][])
      : []),
    ...(running && week.pacePct !== null
      ? ([[besideNow, weekSigned(week.pacePct)]] as [string, string][])
      : []),
    ...(week.complete && week.deltaPct !== null
      ? ([["vs the week before", weekSigned(week.deltaPct)]] as [string, string][])
      : []),
    ...(weeks.some((w) => w.costUsd !== null)
      ? ([["≈ API $ in week", week.costUsd === null ? "—" : `≈ ${dollars(week.costUsd)}`]] as [
          string,
          string,
        ][])
      : []),
    ...(weeks.some((w) => w.usdPerPct !== null)
      ? ([["$ per 1%", week.usdPerPct === null ? "—" : dollars(week.usdPerPct)]] as [string, string][])
      : []),
  ];
  // the running week's plan stands beside the sentence (limits.ts)
  const plan =
    week.plan === null || running
      ? ""
      : `\n<p class="note">${esc(
          `Plan ${week.plan}${week.planOrigin === null ? "" : ` · ${planOriginText(week.planOrigin)}`}`,
        )}</p>`;
  return `<dl class="wk-nums">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>${plan}`;
}

/** A legend swatch: a short line of the same class as the line it names. */
function weekSwatch(cls: string): string {
  return `<svg class="wk-swatch" viewBox="0 0 24 8" aria-hidden="true"><path class="${cls}" d="M0 4 H24"/></svg>`;
}

/**
 * `running`: the week goes on, so its newest figure is named; `stands`: up to when that figure stands; `forecast`: the verdict
 * of the sentence and until when it is on show, as attributes (`between`), so that the page's clock ends both; null: none is drawn.
 */
function weekChart(
  week: WeekView,
  compare: WeekView | null,
  now: {
    running: boolean;
    stands: number | undefined;
    forecast: { shown: string; verdict: WeekForecast["verdict"] } | null;
  },
  tz: string,
  today: string,
): string {
  const curve = week.curve ?? [];
  const label = `Weekly limit, ${weekLabel(week, today)}: peak ${percentText(week.peakPct)}`;
  const grid = [0, 50, 100]
    .map(
      (pct) =>
        `<line class="grid" x1="0" y1="${weekY(pct)}" x2="${WEEK_PLOT_W}" y2="${weekY(pct)}"/><text class="axis" x="-6" y="${weekY(pct) + 3}" text-anchor="end">${pct}%</text>`,
    )
    .join("");
  // the weekday most of a 24-hour step lies in: the week starts at a reset, inside a day
  const dayName = (i: number, x: number): string =>
    week.startsAt === null
      ? `Day ${i + 1}`
      : weekdayName(
          localDay(new Date(Date.parse(week.startsAt) + (x / WEEK_X + 12) * WEEK_HOUR_MS).toISOString(), tz),
        );
  const days = Array.from({ length: 7 }, (_, i) => {
    const x = i * 24 * WEEK_X;
    return `<line class="grid" x1="${x}" y1="0" x2="${x}" y2="${WEEK_PLOT_H}"/><text class="axis" x="${x + 48}" y="${WEEK_PLOT_H + 18}" text-anchor="middle">${esc(dayName(i, x))}</text>`;
  }).join("");
  const cmp =
    compare?.curve != null && compare.curve.length > 0
      ? `<path class="wk-cmp wk-cmp-line" d="${weekPath(compare.curve, WEEK_HOURS)}"/>`
      : "";
  const projection = now.forecast === null ? null : weekProjection(week, now.stands);
  const hLast = weekLastHour(week, now.stands);
  const verdictLabel = now.forecast === null ? "" : FORECAST_LABEL[now.forecast.verdict];
  let proj = "";
  if (projection !== null && hLast !== null && now.forecast !== null) {
    const { level } = weekLevels(week);
    const [x2, pct2] = projection.h100 <= WEEK_HOURS ? [projection.h100, 100] : [WEEK_HOURS, projection.end];
    const ex = x2 * WEEK_X;
    const ey = weekY(pct2);
    proj = `<g class="wk-fore${now.forecast.verdict === "short" ? " hot" : ""}"${now.forecast.shown}><line class="wk-proj" x1="${weekNum(hLast * WEEK_X)}" y1="${weekNum(weekY(level))}" x2="${weekNum(ex)}" y2="${weekNum(ey)}"><title>${esc(verdictLabel)}</title></line></g>`;
  }
  const line = weekPath(curve, weekEndHour(week, now.stands));
  const start = (curve[0]?.hour ?? 0) * WEEK_X;
  const wash = line === "" ? "" : `<path class="wk-wash" d="${line} V${WEEK_PLOT_H} H${weekNum(start)} Z"/>`;
  // the newest reading of the running week, named beside its point
  let dot = "";
  if (now.running && hLast !== null && hLast <= WEEK_HOURS && line !== "") {
    const { level } = weekLevels(week);
    const x = hLast * WEEK_X;
    const left = x > WEEK_PLOT_W - 80;
    // on the left the line itself falls away under the name: it stands lower there
    const y = Math.min(WEEK_PLOT_H - 6, weekY(level) + (left ? 48 : 18));
    dot = `<circle class="wk-dot" cx="${weekNum(x)}" cy="${weekNum(weekY(level))}" r="4"/><text class="wk-now" x="${weekNum(left ? x - 10 : x + 10)}" y="${weekNum(y)}" text-anchor="${left ? "end" : "start"}">${percentText(level)}</text>`;
  }
  const svg = `<svg class="wk-chart" viewBox="0 0 728 240" role="img" aria-label="${esc(label)}"><g transform="translate(40,12)">${grid}${days}<path class="wk-even" d="${WEEK_EVEN_PACE}"/>${wash}${cmp}<path class="wk-line" d="${line}"/>${proj}${dot}</g></svg>`;
  const legend = [
    `<li>${weekSwatch("wk-line")}${now.running ? "This week" : "The week"}</li>`,
    cmp === "" || compare === null
      ? ""
      : `<li class="wk-cmp">${weekSwatch("wk-cmp-line")}${esc(`Previous week (${weekLabel(compare, today)})`)}</li>`,
    `<li>${weekSwatch("wk-even")}Even pace</li>`,
    proj === ""
      ? ""
      : `<li class="wk-key-proj"${now.forecast?.shown}>${weekSwatch("wk-proj")}${esc(verdictLabel)}</li>`,
  ].join("");
  return `<div class="plot wk-plot">${svg}</div>\n<ul class="wk-legend">${legend}</ul>`;
}

function weekBlock(
  weeks: readonly WeekView[],
  at: number,
  now: {
    shown: WeekView | null;
    current: WeekView | null;
    stands: number | undefined;
    forecast: ReturnType<typeof weekForecast>;
  },
  tz: string,
  moment: number,
): string {
  const today = localDay(new Date(moment).toISOString(), tz);
  const week = weeks[at] as WeekView;
  const compare = weekCompare(weeks, at);
  const running = week === now.shown && !week.complete;
  const isCurrent = running && week === now.current;
  const forecast =
    isCurrent && now.forecast !== null
      ? { shown: between(null, now.forecast.until, moment), verdict: now.forecast.verdict }
      : null;
  const pager = `<nav class="wk-pager" aria-label="Week" data-js hidden>
<button type="button" data-act="week-prev" aria-label="Previous week"${at === 0 ? " disabled" : ""}>‹</button>
<span class="wk-label">${esc(weekLabel(week, today))}</span>
<button type="button" data-act="week-next" aria-label="Next week"${at === weeks.length - 1 ? " disabled" : ""}>›</button>
</nav>`;
  const body =
    week.curve === null
      ? `<p class="note">${esc(WEEK_NO_CURVE)}</p>`
      : `${weekChart(week, compare.week, { running, stands: isCurrent ? now.stands : undefined, forecast }, tz, today)}${
          compare.note === null ? "" : `\n<p class="note wk-cmp">${esc(compare.note)}</p>`
        }`;
  const stale =
    week.complete && week.stalenessH !== null && week.stalenessH > 0
      ? `\n<p class="note">${esc(`Last reading ${week.stalenessH} h before the reset; use after it is not counted.`)}</p>`
      : "";
  return `<div class="week" data-week="${esc(week.weekEnd)}"${week === now.shown ? " data-now" : " hidden"}>
<div class="wk-head"><h3>${running ? "This week" : "Past week"}</h3>${pager}</div>
${body}
${weekFacts(week, weeks, running, moment)}${stale}
</div>`;
}

/**
 * "The week's curve": one block per week (oldest first in the markup; the running one shown, `runningWeek`) with its pager, and
 * one switch for the compare week, applied by the script as a class on <html>. `at` is the moment the page's data is from.
 */
export function weekPanel(weeks: readonly WeekView[], tz: string, at: number, limits?: StatusLimits): string {
  const running = runningWeek(limits, weeks, tz);
  const weekly = running === null ? null : weeklyNow(limits, weeks, tz);
  const current = weekly?.week ?? running;
  const all = weeks.map((week) => (week === running && current !== null ? current : week));
  // the newest reading may name a reset no week here has: the week read last is shown then, without a forecast
  const now = {
    current,
    shown: current ?? runningWeek(undefined, weeks, tz),
    stands: weekly?.stands,
    forecast: weekly === null ? null : weekForecast(weekly),
  };
  return `<div class="curve">
<label class="cmp" data-js hidden><input type="checkbox" data-week-cmp checked> Compare with last week</label>
${all.map((_, i) => weekBlock(all, i, now, tz, at)).join("\n")}
</div>`;
}
