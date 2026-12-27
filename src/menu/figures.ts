import { compact, count, GREY, hasWord, type Loose, money, shownName, TEXT1, TEXT3, whole } from "./text.js";

// What the windows of status.json say: the figure of the title, the lines of a window, its spark line and its top rows.

// what the menu may show: the enums of `meter menubar`. A display with one word outside them is ignored as a whole.
export const METRICS = ["cost", "prompts", "requests", "tokens", "sessions", "limit7d", "limit5h"];
// the metrics that read the plan limits, not a window: the limit window and its word in the title
export const LIMIT_METRICS: Record<string, string[]> = {
  limit7d: ["seven_day", "7d"],
  limit5h: ["five_hour", "5h"],
};
export function isLimitMetric(metric: string): boolean {
  return hasWord(LIMIT_METRICS, metric);
}
export const WINDOWS = ["today", "last7", "last30"];
export const SHOW_ITEMS = [
  "prompts",
  "requests",
  "tokens",
  "sessions",
  "trend",
  "spark",
  "topProjects",
  "topModels",
  "limits",
];
export const TOKEN_MODES = ["output", "split", "inOut", "total"];

export interface Display {
  title: { metric: string; window: string; second: string | null };
  windows: string[];
  show: string[];
  tokens: string;
}

function listOf(value: Loose, legal: string[], allowEmpty: boolean): string[] | null {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) return null;
  for (let i = 0; i < value.length; i++) if (legal.indexOf(value[i]) < 0) return null;
  return legal.filter((word) => value.indexOf(word) >= 0);
}

export function displayOf(raw: Loose): Display {
  const fallback: Display = {
    title: { metric: "cost", window: "today", second: null },
    windows: WINDOWS.slice(),
    show: ["prompts", "requests", "tokens", "limits"],
    tokens: "output",
  };
  if (raw === undefined || raw === null || typeof raw !== "object") return fallback;
  if (Object.keys(raw).some((key) => ["title", "windows", "show", "tokens"].indexOf(key) < 0))
    return fallback;
  const title = raw.title;
  if (
    title === null ||
    typeof title !== "object" ||
    METRICS.indexOf(title.metric) < 0 ||
    WINDOWS.indexOf(title.window) < 0
  )
    return fallback;
  if (Object.keys(title).some((key) => ["metric", "window", "second"].indexOf(key) < 0)) return fallback;
  if (title.second !== null && (METRICS.indexOf(title.second) < 0 || title.second === title.metric))
    return fallback;
  const windows = listOf(raw.windows, WINDOWS, false);
  const show = listOf(raw.show, SHOW_ITEMS, true);
  if (windows === null || show === null || TOKEN_MODES.indexOf(raw.tokens) < 0) return fallback;
  return {
    title: { metric: title.metric, window: title.window, second: title.second },
    windows: windows,
    show: show,
    tokens: raw.tokens,
  };
}

// output tokens of the transcripts are a placeholder until the last copy of a request: the figure is a lower bound
function tokenField(tokens: Loose, key: string): number | null {
  const value = tokens !== null && typeof tokens === "object" ? tokens[key] : undefined;
  return whole(value) ? value : null;
}
function tokenSum(tokens: Loose, keys: string[]): number | null {
  let sum = 0;
  for (let i = 0; i < keys.length; i++) {
    const part = tokenField(tokens, keys[i] as string);
    if (part === null) return null;
    sum += part;
  }
  return sum;
}
function atLeast(value: number | null, unit: string): string {
  return value === null ? `n/a ${unit}` : `≥ ${compact(value)} ${unit}`;
}

// one figure of the title: cost "≈ $83 API", prompts "30 prompts", requests "1,324 req", sessions "12 sessions", tokens by mode
export function figure(metric: string, w: Loose, mode: string): string {
  if (metric === "cost")
    return `≈ ${typeof w.cost_usd === "number" ? money(Math.round(w.cost_usd), 0) : "n/a"} API`;
  if (metric === "prompts") return `${count(w.prompts)} prompts`;
  if (metric === "requests") return `${count(w.requests)} req`;
  if (metric === "sessions") return `${count(w.sessions)} sessions`;
  if (mode === "output") return atLeast(tokenField(w.tokens, "output"), "out");
  if (mode === "inOut") return atLeast(tokenSum(w.tokens, ["input", "output"]), "tok");
  return atLeast(tokenSum(w.tokens, ["input", "output", "cache_read", "cache_write"]), "tok");
}

// the token part of the detail line
function tokensText(tokens: Loose, mode: string): string {
  if (mode === "output") {
    const output = tokenField(tokens, "output");
    return output === null ? "output n/a" : `output ≥ ${compact(output)} tokens`;
  }
  if (mode === "inOut") {
    const inOut = tokenSum(tokens, ["input", "output"]);
    return inOut === null ? "tokens in+out n/a" : `≥ ${compact(inOut)} tokens in+out`;
  }
  if (mode === "total") {
    const total = tokenSum(tokens, ["input", "output", "cache_read", "cache_write"]);
    return total === null ? "tokens incl. cache n/a" : `≥ ${compact(total)} tokens incl. cache`;
  }
  const part = (key: string): string => {
    const v = tokenField(tokens, key);
    return v === null ? "n/a" : compact(v);
  };
  const out = tokenField(tokens, "output");
  return (
    "in " +
    part("input") +
    " · out " +
    (out === null ? "n/a" : `≥ ${compact(out)}`) +
    " · cache " +
    part("cache_read") +
    " read · " +
    part("cache_write") +
    " write"
  );
}

const BARS = "▁▂▃▄▅▆▇█";
// values are costs or counts; null is an unknown slot ("·"), a missing or zero one the lowest bar. Scaled to the largest known value.
function bars(values: Loose[]): string | null {
  let max = 0;
  values.forEach((v) => {
    if (typeof v === "number" && v > max) max = v;
  });
  if (!(max > 0)) return null;
  return values
    .map((v) => {
      if (v === null) return "·";
      if (typeof v !== "number" || !(v > 0)) return BARS.charAt(0);
      return BARS.charAt(Math.min(7, Math.floor((v / max) * 8)));
    })
    .join("");
}
function dayKey(date: Date): string {
  const two = (n: number): string => (n < 10 ? "0" : "") + n;
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
// daily is sparse: one slot per calendar day ending at the local date of generatedAt, an absent day is no usage
const DATE_WORD = /^\d{4}-\d\d-\d\d$/;
// today's date in the meter's zone; null when the file names none or the platform rejects it
function dateIn(zone: Loose, at: Date): string | null {
  if (typeof zone !== "string" || typeof Intl.DateTimeFormat !== "function") return null;
  try {
    const found = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(at);
    return DATE_WORD.test(found) ? found : null;
  } catch (_rejected) {
    return null;
  }
}
function sparkOf(key: string, w: Loose, generatedAt: Loose, zone: Loose): string | null {
  if (key === "today") {
    const hours = w.by_hour;
    return Array.isArray(hours) && hours.length === 24 ? bars(hours) : null;
  }
  const span = key === "last7" ? 7 : 30;
  const end = new Date(generatedAt);
  const daily: Loose[] = Array.isArray(w.daily) ? w.daily : [];
  if (Number.isNaN(end.getTime())) return null;
  const byDate: Record<string, Loose> = {};
  daily.forEach((day) => {
    if (day !== null && typeof day === "object" && typeof day.date === "string")
      byDate[day.date] = day.cost_usd;
  });
  // no usable zone: the later of this Mac's date and the newest day of daily
  let anchor = dateIn(zone, end);
  if (anchor === null) {
    let newest = dayKey(end);
    daily.forEach((day) => {
      if (
        day !== null &&
        typeof day === "object" &&
        typeof day.date === "string" &&
        DATE_WORD.test(day.date) &&
        day.date > newest
      )
        newest = day.date;
    });
    anchor = newest;
  }
  const slots: Loose[] = [];
  for (let back = span - 1; back >= 0; back--) {
    const date = new Date(
      Date.UTC(
        Number(anchor.slice(0, 4)),
        Number(anchor.slice(5, 7)) - 1,
        Number(anchor.slice(8, 10)) - back,
      ),
    )
      .toISOString()
      .slice(0, 10);
    slots.push(hasWord(byDate, date) ? (typeof byDate[date] === "number" ? byDate[date] : null) : 0);
  }
  return bars(slots);
}

function topRows(label: string, rows: Loose): string[] {
  const named = (Array.isArray(rows) ? rows : []).filter(
    (row: Loose) => row !== null && typeof row === "object" && typeof row.name === "string",
  );
  if (named.length === 0) return [];
  return [`${label} ›${GREY}`].concat(
    named.map(
      (row: Loose) =>
        "--" +
        shownName(row.name) +
        " · " +
        money(row.cost_usd, 2) +
        " · " +
        count(row.requests) +
        " req" +
        GREY,
    ),
  );
}

const PREVIOUS: Record<string, string> = { last7: "7 days", last30: "30 days" };

/** The unpriced tokens of the title's window when the dropdown does not show it. */
export interface Hidden {
  win: Loose;
  word: string;
}

// a headline and the detail lines of a window, as `display.show` asks. Unpriced tokens are never hidden (Fail-Closed).
export function windowLines(
  label: string,
  key: string,
  win: Loose,
  shown: Display,
  generatedAt: Loose,
  zone: Loose,
  hidden: Hidden | null,
): string[] {
  const w = win !== null && typeof win === "object" ? win : {};
  let headline = `${label} · ≈ ${money(w.cost_usd, 2)} API`;
  const trend = w.trend;
  if (
    shown.show.indexOf("trend") >= 0 &&
    PREVIOUS[key] !== undefined &&
    trend !== null &&
    typeof trend === "object" &&
    typeof trend.cost_change_pct === "number" &&
    Number.isFinite(trend.cost_change_pct)
  ) {
    const change = trend.cost_change_pct;
    headline +=
      " · " +
      (change > 0 ? "↑" : change < 0 ? "↓" : "→") +
      " " +
      Math.abs(change).toFixed(1) +
      "% vs prev " +
      PREVIOUS[key];
  }
  const lines = [headline + TEXT1];
  const counts: string[] = [];
  if (shown.show.indexOf("prompts") >= 0) counts.push(`${count(w.prompts)} prompts`);
  if (shown.show.indexOf("requests") >= 0) counts.push(`${count(w.requests)} requests`);
  if (shown.show.indexOf("tokens") >= 0) counts.push(tokensText(w.tokens, shown.tokens));
  if (shown.show.indexOf("sessions") >= 0) counts.push(`${count(w.sessions)} sessions`);
  if (counts.length > 0) lines.push(counts.join(" · ") + GREY);
  if (whole(w.unpriced_tokens) && w.unpriced_tokens > 0)
    lines.push(`≥ ${count(w.unpriced_tokens)} tokens of unpriced models${TEXT3}`);
  // the title's window is not in the dropdown: its unpriced tokens are still named, under the first window shown
  if (hidden !== null && whole(hidden.win.unpriced_tokens) && hidden.win.unpriced_tokens > 0) {
    lines.push(`≥ ${count(hidden.win.unpriced_tokens)} tokens of unpriced models (${hidden.word})${TEXT3}`);
  }
  if (shown.show.indexOf("spark") >= 0) {
    const spark = sparkOf(key, w, generatedAt, zone);
    if (spark !== null) lines.push(`${spark + GREY} font=Menlo`);
  }
  if (shown.show.indexOf("topProjects") >= 0)
    Array.prototype.push.apply(lines, topRows("Top projects", w.top_projects));
  if (shown.show.indexOf("topModels") >= 0)
    Array.prototype.push.apply(lines, topRows("Top models", w.top_models));
  return lines;
}
