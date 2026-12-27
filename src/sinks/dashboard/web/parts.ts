import { dayShort, dayText, localTime, monthShort } from "../../../rules/date-text.js";
import { addDays, localDay } from "../../../rules/day.js";
import { FIGURES, type Figure, type Figures, figureText, TIP_FIGURES } from "./columns.js";
import { awayButton, compact, count, dollars, esc, frame, hourCount, monthName } from "./format.js";
import type { PageInput, PeriodView, WindowView } from "./model.js";
import { dayComparisons, figuresOf, hasUsage, type PagePeriod, unpricedText } from "./periods.js";
import { dashboardGroups, dayContext } from "./view.js";

// The period cards, the details of a period or a day, and the chart. Pure string builders; the numbers are the period
// objects' own (SSOT).

/** Parts of a panel by key, each made when it is asked for. */
export type Parts = ReadonlyMap<string, () => string>;

const pad2 = (n: number): string => String(n).padStart(2, "0");

/** Name and value rows: short names on the left, figures on the right. */
function facts(rows: readonly (readonly [string, string])[]): string {
  return `<dl class="facts">${rows.map(([name, value]) => `<dt>${esc(name)}</dt><dd>${esc(value)}</dd>`).join("")}</dl>`;
}

/** The five cards: one choice for everything below them. Each says both ends of its period. */
export function periodCards(periods: readonly PagePeriod[], chosen: PagePeriod): string {
  const cards = periods.map(
    (p) =>
      `<button type="button" class="per" data-set-win="${p.id}" data-range="${p.chart}" data-since="${p.start}" data-key="${p.id === "today" ? p.end : p.id}" data-name="${esc(p.name)}" aria-pressed="${p.id === chosen.id}"><span class="n">${esc(p.name)}</span><span class="v">${dollars(p.window.period.totals.cost_usd)}</span><span class="d">${esc(p.line)}</span><span class="r">${esc(p.range)}</span></button>`,
  );
  return `<div class="cards" role="group" aria-label="Period of everything below">
${cards.join("\n")}
</div>
<p class="note">What the same work would cost at API list prices. It is not your bill. Every period ends today and includes it.</p>`;
}

/** Requests per clock hour as 24 bars; every hour's figure is in the picture's name and in its tip. `now` is marked. */
function hourBars(hours: readonly number[], now: number | null): string {
  const max = Math.max(1, ...hours);
  const named = hours.flatMap((n, h) => (n > 0 ? [`${h}:00 ${count(n)}`] : []));
  const label = named.length === 0 ? "Requests by hour: none" : `Requests by hour: ${named.join(", ")}`;
  const bars = hours
    .map(
      (n, h) =>
        `<i${h === now ? ' class="now"' : ""} style="height:${Math.round((n / max) * 100)}%" data-tip="${h}:00 · ${hourCount(n)} ${n === 1 ? "request" : "requests"}"></i>`,
    )
    .join("");
  return `<h3>Requests by hour</h3>
<div class="hrs" role="img" aria-label="${esc(label)}">${bars}</div>
<div class="hx" aria-hidden="true"><span>0</span><span>6</span><span>12</span><span>18</span><span>23</span></div>
`;
}

function hoursOf(period: PeriodView): number[] {
  const sum = new Array<number>(24).fill(0);
  for (const day of period.days) {
    if (!Array.isArray(day.by_hour) || day.by_hour.length !== 24) continue;
    day.by_hour.forEach((n, h) => {
      sum[h] = (sum[h] ?? 0) + n;
    });
  }
  return sum;
}

/** The details of one period or day; `key` is a day's date or a period's id. */
function detailsBlock(
  key: string,
  title: string,
  window: WindowView,
  shown: boolean,
  options: { hours: boolean; now: number | null; comparisons: readonly (readonly [string, string])[] },
): string {
  const { period } = window;
  const f = figuresOf(period);
  const row = (figure: Figure): [string, string] => [figure.label, figureText(figure, f)];
  const idle = period.totals.requests === 0 && (period.totals.prompts ?? 0) === 0;
  const unpriced = unpricedText(period);
  return `<div class="det" data-view="${esc(key)}" data-title="${esc(title)}"${shown ? "" : " hidden"}>
${idle ? `<p class="note">No usage ${period.kind === "day" ? "on this day" : "in this period"}.</p>\n` : ""}${options.hours ? hourBars(hoursOf(period), options.now) : ""}${facts(FIGURES.filter((g) => g.unit !== "tokens").map(row))}
${unpriced === null ? "" : `<p class="note">${esc(unpriced)}</p>\n`}<details data-fold="tokens"><summary>Tokens</summary>${facts(FIGURES.filter((g) => g.unit === "tokens").map(row))}</details>
${options.comparisons.length === 0 ? "" : `<details data-fold="comparisons"><summary>Comparisons</summary>${facts(options.comparisons)}</details>\n`}</div>`;
}

/**
 * The details of every period and day by key, each made when it is asked for: the page is written with the chosen one, the
 * script asks for the others (views.ts). `chosen` is the one on show.
 */
export function detailsParts(input: PageInput, periods: readonly PagePeriod[], chosen: PagePeriod): Parts {
  const { days } = input;
  const history = days.map((d) => ({ date: d.period.period, cost: d.period.totals.cost_usd }));
  const first = history[0]?.date ?? "";
  const today = history[history.length - 1]?.date ?? "";
  const at = input.asOf.at;
  // "now" is the hour of the page's own data, and only while that is today
  const now =
    at !== null && localDay(at, input.tz) === today ? Number(localTime(at, input.tz).slice(11, 13)) : null;
  const hours = input.has.hours;
  return new Map<string, () => string>([
    ...periods
      .filter((p) => p.id !== "today")
      .map((p): [string, () => string] => [
        p.id,
        () =>
          detailsBlock(p.id, p.title, p.window, p.id === chosen.id, {
            hours,
            now: null,
            comparisons: p.comparison === null ? [] : [["Cost", p.comparison]],
          }),
      ]),
    ...days.map((d, i): [string, () => string] => [
      d.period.period,
      () =>
        detailsBlock(
          d.period.period,
          d.period.period === today ? "today" : dayText(d.period.period, today),
          d,
          false,
          {
            hours,
            now: d.period.period === today ? now : null,
            comparisons: dayComparisons(d.period, dayContext(history, i), first, today),
          },
        ),
    ]),
  ]);
}

/** "Details": the hours, the figures and the comparisons of the chosen period or day. */
export function detailsPanel(input: PageInput, periods: readonly PagePeriod[], chosen: PagePeriod): string {
  return frame(
    `Details, <span data-title-of="view">${esc(chosen.title)}</span>`,
    awayButton("details"),
    detailsParts(input, periods, chosen).get(chosen.id)?.() ?? "",
  );
}

/** The figures the page has: one whose table is absent is no Y axis, no row of the tooltip and no tick of its menu. */
export function offeredFigures(input: PageInput): Figure[] {
  // sessions only when some window carries them: the activity table's `sessions` column is optional
  const sessions =
    input.has.activity && [input.last30, ...input.days].some((w) => w.period.totals.sessions !== null);
  return FIGURES.filter(
    (f) => !(f.id === "prompts" && !input.has.activity) && !(f.id === "sessions" && !sessions),
  );
}

/** A whole step of 1, 2, 5 or 10 times a power of ten, at least 1, so that four steps reach `max`: a count has no fractions, and 2.5K would print as 3K. */
function countStep(max: number): number {
  const raw = max / 4;
  if (raw <= 1) return 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const f = raw / power;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * power;
}

/** A step of 1, 2, 2.5, 5 or 10 times a power of ten, so that four steps reach `max`. */
function niceStep(max: number): number {
  const raw = max / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const f = raw / power;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * power;
}

const NO_FIGURES: Figures = {
  cost: null,
  prompts: null,
  requests: null,
  sessions: null,
  input: null,
  output: null,
  cacheRead: null,
  cacheWrite: null,
};

/** A range of the chart: its value, what one bar stands for, and a slot per bar, oldest first. */
interface ChartRange {
  id: PagePeriod["chart"];
  /** how many lengths of the range before today it ends: 0 is the newest, the pager goes back from there */
  page: number;
  /** its first and last local day */
  from: string;
  to: string;
  unit: "day" | "month";
  slots: { key: string; fig: Figures | null; promptsOnly?: true }[];
  /** the range's own record, when there is one: its total is that record's, to the cent, not a sum of the bars */
  total?: Figures;
  /**
   * Prompts from before the first day with usage are among the bars: the first such day (`first` as a date, `since` as
   * shown) and the first day with usage, as shown.
   */
  earlier?: { first: string; since: string; usageFrom: string };
}

/** What a drawing and its table of values are known by: `30`, and `30:2` two pages back. */
function rangeKey({ id, page }: ChartRange): string {
  return page === 0 ? id : `${id}:${page}`;
}

/** `Tue 13 Oct` for a day, `October 2026` for a month; `last` is the newest slot of the drawing. */
function slotName(key: string, unit: ChartRange["unit"], last: string): string {
  return unit === "day" ? dayText(key, last) : monthName(key);
}

/**
 * The line above a drawing: the range's total, its average a day and its peak. Sessions are distinct counts, so they
 * have no total, and their average is over the bars; a range with an unknown figure and no record of its own has no
 * total and no average (never a smaller sum).
 */
function chartSummary(range: ChartRange, metric: Figure): string {
  const known = range.slots.flatMap(({ key, fig }) => {
    const v = fig === null ? null : metric.of(fig);
    return v === null ? [] : [{ key, v }];
  });
  if (known.length === 0) return "No figures in this range yet.";
  const unknown = range.slots.some(({ fig }) => fig !== null && metric.of(fig) === null);
  const worked = range.slots.some(({ fig }) => fig !== null && (fig.requests !== 0 || fig.cost !== 0));
  const lower = metric.id === "output" && worked ? "≥ " : "";
  const shown = (v: number): string =>
    metric.unit === "money"
      ? dollars(v)
      : `${lower}${metric.unit === "tokens" ? compact(Math.round(v)) : count(Math.round(v))}`;
  const own = range.total === undefined || metric.id === "sessions" ? null : metric.of(range.total);
  const sum = own ?? (unknown ? null : known.reduce((a, b) => a + b.v, 0));
  const peak = known.reduce((a, b) => (b.v > a.v ? b : a));
  const parts: string[] = [];
  const last = range.slots[range.slots.length - 1]?.key ?? "";
  if (metric.id !== "sessions") {
    // only the prompts have bars from before the first day with usage
    const since =
      metric.id === "prompts" && range.earlier !== undefined ? ` since ${range.earlier.since}` : "";
    parts.push(
      sum === null ? "Total n/a" : `Total ${metric.unit === "money" ? dollars(sum) : shown(sum)}${since}`,
    );
  }
  // with prompts from before the usage, every day since the first of them counts, the idle ones too
  const earlier = metric.id === "prompts" ? range.earlier : undefined;
  const over =
    earlier === undefined ? known.length : range.slots.filter((s) => s.key >= earlier.first).length;
  if (range.unit === "day" && sum !== null) parts.push(`${shown(sum / over)} a day on average`);
  parts.push(
    `peak ${shown(peak.v)} ${range.unit === "day" ? "on" : "in"} ${slotName(peak.key, range.unit, last)}`,
  );
  const text = parts.join(" · ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The labels under the axis. Days: the day of the month under every bar (under Mondays only once the bars are narrow) and
 * the month's name where it starts. Months: the month's name, and the year under January and under the first bar.
 */
function xLabels(range: ChartRange, left: number, slot: number, base: number): string {
  const text = (x: number, row: number, anchor: string, value: string): string =>
    `<text x="${x.toFixed(1)}" y="${base + 14 + row * 13}" text-anchor="${anchor}" class="axis xlabel">${esc(value)}</text>`;
  const out: string[] = [];
  const keys = range.slots.map((s) => s.key);
  if (range.unit === "month") {
    keys.forEach((key, i) => {
      const cx = left + i * slot + slot / 2;
      out.push(text(cx, 0, "middle", monthShort(key)));
      if (i === 0 || key.endsWith("-01")) out.push(text(cx, 1, "middle", key.slice(0, 4)));
    });
    return out.join("\n");
  }
  const every = slot >= 20;
  const firstStart = keys.findIndex((key, i) => i > 0 && key.endsWith("-01"));
  keys.forEach((key, i) => {
    const x0 = left + i * slot;
    const monday = new Date(`${key}T00:00:00Z`).getUTCDay() === 1;
    if (every || monday) out.push(text(x0 + slot / 2, 0, "middle", String(Number(key.slice(8)))));
    const starts = key.endsWith("-01");
    // the first bar names its month too, unless the next month starts too close for both names to fit
    const opens = i === 0 && !starts && (firstStart === -1 || firstStart * slot >= 30);
    if (starts || opens) {
      const name =
        key.slice(5, 7) === "01" && starts ? `${monthShort(key)} ${key.slice(0, 4)}` : monthShort(key);
      out.push(text(x0 + slot * 0.15, 1, "start", name));
    }
  });
  return out.join("\n");
}

/** What a drawing has to say beside its figure: why output is low, or why some prompts have no cost. */
function chartNote(range: ChartRange, metric: Figure): string {
  if (metric.id === "output") {
    return `\n<p class="note">The logs of Claude Code hold only part of the output, and some of its versions left out most of it, so a low stretch here can be the log, not your work. The cost does not lose this where Claude Code kept its own figure.</p>`;
  }
  if (metric.id !== "prompts" || range.earlier === undefined) return "";
  return `\n<p class="note">Before ${esc(range.earlier.usageFrom)} there are prompts only, usually because Claude Code had already deleted those chats. They have no cost, and the cards do not count them.</p>`;
}

/** One drawing of the chart for one range, its Y axis in `metric`: dollars for the cost, counts for the rest. */
function metricChart(
  range: ChartRange,
  panels: ReadonlyMap<string, PeriodView>,
  metric: Figure,
  shownRange: string,
  marked: (key: string) => boolean,
): string {
  const found = range.slots;
  const first = found[0]?.key ?? "";
  const last = found[found.length - 1]?.key ?? "";
  const span = `${slotName(first, range.unit, last)} to ${slotName(last, range.unit, last)}`;
  const values = found.flatMap(({ fig }) => {
    const v = fig === null ? null : metric.of(fig);
    return v === null ? [] : [v];
  });
  const trueMax = values.length === 0 ? null : Math.max(...values);
  const isCost = metric.unit === "money";
  const isTokens = metric.unit === "tokens";
  const step = trueMax !== null && trueMax > 0 ? (isCost ? niceStep(trueMax) : countStep(trueMax)) : null;
  const left = 56;
  const plotW = 720;
  const width = left + plotW + 16;
  const plotH = 150;
  const base = plotH + 12;
  const height = base + 36;
  const slot = plotW / found.length;
  const bw = Math.min(40, Math.max(2, slot * 0.7));
  const axisMax = step === null ? 1 : step * 4;
  const tick = (v: number): string => {
    if (isCost)
      return `$${Number.isInteger(step) || step === null ? Math.round(v).toLocaleString("en-US") : v.toFixed(2)}`;
    return isTokens ? compact(v) : count(v);
  };
  const shown = (v: number): string => (isCost ? dollars(v) : isTokens ? compact(v) : count(v));
  const ticks = step === null ? [0] : [0, 1, 2, 3, 4].map((i) => i * step);
  const right = left + plotW;
  const yAxis = ticks
    .map((v) => {
      const y = base - (v / axisMax) * plotH;
      const line =
        v === 0
          ? ""
          : `<line class="grid" x1="${left}" y1="${y.toFixed(1)}" x2="${right}" y2="${y.toFixed(1)}"/>`;
      return `${line}<text x="${left - 8}" y="${(y + 3).toFixed(1)}" text-anchor="end" class="axis">${esc(tick(v))}</text>`;
    })
    .join("\n");
  const bars = found
    .map(({ key: date, fig, promptsOnly }, i) => {
      const name = slotName(date, range.unit, last);
      const x0 = left + i * slot;
      const x = (x0 + (slot - bw) / 2).toFixed(1);
      const hit = `<rect class="hit" x="${x0.toFixed(1)}" y="0" width="${slot.toFixed(1)}" height="${base}"/>`;
      const value = fig === null ? null : metric.of(fig);
      const on = marked(date) ? ' class="on"' : "";
      let mark: string;
      let title: string;
      if (fig === null) {
        title = `${name}: no data`;
        mark = `<rect class="gap" data-date="${esc(date)}" x="${x}" y="${base - 1}" width="${bw.toFixed(1)}" height="1"/>`;
      } else if (value === null) {
        title = `${name}: n/a`;
        mark = `<rect class="bar none" data-date="${esc(date)}" x="${x}" y="${base - 12}" width="${bw.toFixed(1)}" height="12"/>`;
      } else {
        title = `${name}: ${shown(value)}`;
        const h = value === 0 && !isCost ? 0 : Math.max(1, (value / axisMax) * plotH);
        mark = `<rect class="bar" data-date="${esc(date)}" x="${x}" y="${(base - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="2"/>`;
      }
      if (fig === null || promptsOnly) return `<g data-tip="${esc(title)}">${hit}${mark}</g>`;
      if (range.unit === "day" && panels.has(date)) {
        return `<a href="#day=${esc(date)}" data-day="${esc(date)}"${on} aria-label="Open ${esc(title)}" data-tipday="${esc(date)}">${hit}${mark}</a>`;
      }
      return `<g data-tipday="${esc(date)}"${on}>${hit}${mark}</g>`;
    })
    .join("\n");
  const per = range.unit === "day" ? "Daily" : "Monthly";
  const unit = range.unit === "day" ? "days" : "months";
  const label = isCost
    ? `${per} API-equivalent cost, ${span}: ${values.length} priced ${unit}, max ${dollars(trueMax)}`
    : `${per} ${metric.label.toLowerCase()}, ${span}: ${values.length} ${unit} with a figure, max ${trueMax === null ? "n/a" : shown(trueMax)}`;
  const onShow = isCost && rangeKey(range) === shownRange;
  return `<div class="chart" data-metric="${metric.id}" data-range="${rangeKey(range)}"${onShow ? "" : " hidden"}>
<p class="chart-sum">${esc(chartSummary(range, metric))}</p>
<div class="plot"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(label)}">
${yAxis}
<line x1="${left}" y1="${base}" x2="${right}" y2="${base}" class="base"/>
${bars}
${xLabels(range, left, slot, base)}
</svg></div>${chartNote(range, metric)}
</div>`;
}

/** The 12 calendar months that end with the month of `date`, oldest first, as `YYYY-MM`. */
function monthsEnding(date: string): string[] {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return Array.from({ length: 12 }, (_, i) => {
    const at = year * 12 + (month - 1) - (11 - i);
    return `${Math.floor(at / 12)}-${pad2((at % 12) + 1)}`;
  });
}

/** What the tooltip of a bar says: its date, every figure, its three costliest projects and what has no price. */
function tipBody(
  key: string,
  head: string,
  period: PeriodView | null,
  fig: Figures,
  offered: readonly Figure[],
  note: string | null,
): string {
  const rows = offered
    .map((f) => `<div class="t-${f.id}"><dt>${esc(f.label)}</dt><dd>${esc(figureText(f, fig))}</dd></div>`)
    .join("");
  const top = period === null ? [] : dashboardGroups(period, "project").slice(0, 3);
  const projects =
    top.length === 0
      ? ""
      : `<dl class="top3">${top.map((g) => `<div><dt>${esc(g.name)}</dt><dd>${dollars(g.cost)}</dd></div>`).join("")}</dl>`;
  const unpriced = period === null ? null : unpricedText(period);
  return `<div class="tipbody" data-day="${esc(key)}" hidden><p class="tiphead">${esc(head)}</p><dl><div><dt>Cost</dt><dd>${dollars(fig.cost)}</dd></div>${rows}</dl>${projects}${[unpriced, note].map((text) => (text === null ? "" : `<p class="tipnote">${esc(text)}</p>`)).join("")}</div>`;
}

/** What the chart is made of: its drawings and tooltips are parts, the tables of values are whole. */
interface ChartParts {
  /** by `<range>|<figure>`: a range and a figure of the switch */
  drawings: Parts;
  /** by `<range>`: the tables of values of the pages further back */
  values: Parts;
  /** by day (`YYYY-MM-DD`) and month (`YYYY-MM`) */
  tips: Parts;
  figures: readonly Figure[];
  tables: string;
  tableNote: string;
}

/**
 * "Day by day": one drawing per range and figure (the chosen period's range of cost shown, the script switches the others in).
 * The day ranges have a bar per local day, a link per day; the month range has a bar per calendar month (`months`, each a
 * month's own period object). A line of totals above every drawing, a tooltip per bar, and the same figures as a table.
 */
export function chartParts(
  input: PageInput,
  periods: readonly PagePeriod[],
  chosen: PagePeriod,
): ChartParts | null {
  const { days, last30, months } = input;
  const figures = offeredFigures(input);
  if (last30.period.days.length === 0) return null;
  const panels = new Map(days.map((d) => [d.period.period, d.period]));
  const entries = new Map(last30.period.days.map((d) => [d.date, d]));
  const slotOf = (date: string): { key: string; fig: Figures | null } => {
    const panel = panels.get(date);
    const entry = entries.get(date);
    if (panel !== undefined) return { key: date, fig: figuresOf(panel) };
    if (entry === undefined) return { key: date, fig: null };
    return {
      key: date,
      fig: {
        ...NO_FIGURES,
        cost: entry.cost_usd,
        requests: entry.requests,
        prompts: entry.prompts,
      },
    };
  };
  const end = addDays(last30.period.period, 29);
  const usageFrom = days[0]?.period.period ?? end;
  /** a day range and its older pages, as far back as the first day with usage */
  const dayRanges = (id: "30" | "90", length: number): ChartRange[] => {
    const out: ChartRange[] = [];
    for (let page = 0, to = end; page === 0 || to >= usageFrom; page++, to = addDays(to, -length)) {
      const from = addDays(to, 1 - length);
      const slots = Array.from({ length }, (_, i) => slotOf(addDays(from, i)));
      out.push({ id, page, from, to, unit: "day", slots });
    }
    return out;
  };
  const byMonth = new Map(months.map((m) => [m.period, m]));
  const monthly = monthsEnding(end).map((key) => {
    const month = byMonth.get(key);
    return { key, fig: month === undefined ? null : figuresOf(month) };
  });
  // a total is the card's own figure
  const totalOf = (id: PagePeriod["id"]): Pick<ChartRange, "total"> => {
    const card = periods.find((p) => p.id === id);
    return card === undefined ? {} : { total: figuresOf(card.window.period) };
  };
  const withTotal = (range: ChartRange, id: PagePeriod["id"]): ChartRange =>
    range.page === 0 ? { ...range, ...totalOf(id) } : range;
  const year = monthsEnding(end);
  const ranges: ChartRange[] = [
    ...dayRanges("30", 30).map((range) => withTotal(range, "last30")),
    ...dayRanges("90", 90).map((range) => withTotal(range, "last90")),
    withTotal(
      { id: "12m", page: 0, from: `${year[0]}-01`, to: end, unit: "month", slots: monthly },
      "last12m",
    ),
  ];
  // the days before the first request have prompts and nothing else: bars of the prompts. The cards do not count them, so
  // the total of a range that has some is the sum of its bars, with the day it counts from
  const earlierIn = (from: string, to: string): ChartRange["earlier"] => {
    if (!hasUsage(input)) return undefined;
    const found = (input.promptDays ?? []).find(
      ({ period }) => period.period >= from && period.period <= to && (period.totals.prompts ?? 0) > 0,
    );
    return found === undefined
      ? undefined
      : {
          first: found.period.period,
          since: dayShort(found.period.period, end),
          usageFrom: dayShort(usageFrom, end),
        };
  };
  const early = new Map<string, number>();
  for (const { period } of input.promptDays ?? []) {
    for (const key of [period.period, period.period.slice(0, 7)])
      early.set(key, (early.get(key) ?? 0) + (period.totals.prompts ?? 0));
  }
  const withPrompts = ({ total, ...range }: ChartRange): ChartRange => {
    const earlier = earlierIn(range.from, range.to);
    return {
      ...range,
      ...(earlier === undefined ? (total === undefined ? {} : { total }) : { earlier }),
      slots: range.slots.map((slot) => {
        const prompts = early.get(slot.key);
        return slot.fig !== null || prompts === undefined
          ? slot
          : { key: slot.key, fig: { ...NO_FIGURES, prompts }, promptsOnly: true };
      }),
    };
  };
  // the bars of the chosen period when the drawing is longer than it, else the newest one (the script does the same)
  const spans: Record<ChartRange["id"], string> = {
    "30": addDays(end, -29),
    "90": addDays(end, -89),
    "12m": "",
  };
  const marked = (key: string): boolean =>
    chosen.start > spans[chosen.chart] && chosen.chart !== "12m"
      ? key.length === 10 && key >= chosen.start
      : key === end || key === end.slice(0, 7);
  // every bar and row holds all its prompts; said where the cards count fewer
  const all = earlierIn(`${year[0]}-01`, end);
  const mixed =
    all !== undefined &&
    (input.promptDays ?? []).some(
      ({ period }) => period.period.startsWith(usageFrom.slice(0, 7)) && (period.totals.prompts ?? 0) > 0,
    );
  const tipNote = (key: string): string | null =>
    all !== undefined && mixed && key === usageFrom.slice(0, 7)
      ? `The prompts include those from before ${all.usageFrom}; the cost starts that day.`
      : null;
  const tableNote =
    all === undefined ? "" : ` Prompts from before ${all.usageFrom} are in these rows, not in the cards.`;
  const tips = new Map<string, () => string>();
  const tipFigures = TIP_FIGURES.filter((f) => figures.includes(f));
  for (const range of ranges) {
    for (const { key, fig } of range.slots) {
      if (fig === null || tips.has(key)) continue;
      const head =
        range.unit === "day"
          ? dayText(key, end)
          : `${monthName(key)}${key === end.slice(0, 7) ? " · so far" : ""}`;
      const period = (range.unit === "day" ? panels.get(key) : byMonth.get(key)) ?? null;
      tips.set(key, () => tipBody(key, head, period, fig, tipFigures, tipNote(key)));
    }
  }
  const drawings = new Map<string, () => string>();
  for (const range of ranges) {
    for (const f of figures) {
      const drawn = f.id === "prompts" ? withPrompts(range) : range;
      drawings.set(`${rangeKey(range)}|${f.id}`, () => metricChart(drawn, panels, f, chosen.chart, marked));
    }
  }
  const tableOf = (range: ChartRange, shown: boolean): string => {
    const rows = withPrompts(range).slots.flatMap(({ key, fig }) =>
      fig === null
        ? []
        : [`<tr><td>${esc(key)}</td>${figures.map((f) => `<td>${figureText(f, fig)}</td>`).join("")}</tr>`],
    );
    return `<div class="scroll values" data-range="${rangeKey(range)}"${shown ? "" : " hidden"}><table>
<thead><tr><th scope="col">${range.unit === "day" ? "Day" : "Month"}</th>${figures.map((f) => `<th scope="col">${esc(f.label)}</th>`).join("")}</tr></thead>
<tbody>
${rows.join("\n")}
</tbody>
</table></div>`;
  };
  // the newest page of each range is in the page from the start, the older ones are made on demand
  const tables = ranges
    .filter((range) => range.page === 0)
    .map((range) => tableOf(range, range.id === chosen.chart))
    .join("\n");
  const values = new Map(
    ranges.filter((r) => r.page > 0).map((r) => [rangeKey(r), () => tableOf(r, false)] as const),
  );
  return { drawings, values, tips, figures, tables, tableNote };
}

/**
 * The chart's panel: the drawing of the chosen period's range, in cost; the script asks for the others and for the tooltips.
 * Without a script it says what is not there.
 */
export function chartPanel(input: PageInput, periods: readonly PagePeriod[], chosen: PagePeriod): string {
  const title = `Day by day, <span data-title-of="chart">${chosen.chart === "30" ? "last 30 days" : chosen.chart === "90" ? "last 90 days" : "last 12 months"}</span>`;
  const parts = chartParts(input, periods, chosen);
  if (parts === null) return frame(title, "", `<p class="empty">No daily data yet.</p>`);
  const { drawings, figures, tables, tableNote } = parts;
  const metrics = figures
    .map(
      (f) =>
        `<button type="button" data-set-metric="${f.id}" aria-pressed="${f.id === "cost"}">${esc(f.label)}</button>`,
    )
    .join("\n");
  return frame(
    title,
    `<nav class="wk-pager dates" aria-label="Chart dates" data-js hidden>
<button type="button" data-act="page-prev" aria-label="Earlier dates" data-tip="Earlier dates">‹</button>
<button type="button" data-act="page-next" aria-label="Later dates" data-tip="Later dates" disabled>›</button>
</nav>
<div class="isle quiet end" role="group" aria-label="Figure on the Y axis" data-js hidden>
${metrics}
</div>`,
    `${drawings.get(`${chosen.chart}|cost`)?.() ?? ""}
<div class="daytip" id="daytip" role="tooltip" hidden></div>
<div class="foot" id="day-foot" data-js hidden>
<span id="day-none" class="muted">Point at a bar for its figures, or select a day to see its projects and hours.</span>
<span id="month-none" class="muted" hidden>Point at a bar for the month's figures. The current month is not over yet.</span>
<span id="day-picked" role="status" hidden><a href="#tables" data-act="to-view"><span data-title-of="picked"></span> is shown in the <span data-picked-in>table</span> above</a></span>
<span class="end">
<button type="button" class="btn" data-act="prev">← Previous day</button>
<button type="button" class="btn" data-act="next" disabled>Next day →</button>
<button type="button" class="btn pri" data-act="period" hidden>Back to <span class="back-name"></span></button>
</span>
</div>
<noscript><p class="note">Without JavaScript the page shows this period and the values below. Other periods, a day and a project need it.</p></noscript>
<details>
<summary>Values as a table</summary>
<p class="note">The longer periods add up the day rows; the menu bar adds up the same days. The logs undercount output, so it is a lower bound (≥).${esc(tableNote)}</p>
${tables}
</details>`,
  );
}
