import { idleAfterGrant } from "../rules/grant.js";
import { modelScope } from "../rules/model-limit.js";
import { figureIsOld } from "../rules/reading-age.js";
import { resetsMeet, sameWindow, windowOver } from "../rules/reset.js";
import { LIMIT_METRICS } from "./figures.js";
import { type Loose, TEXT3, text } from "./text.js";
import { ago, ahead, resetIn } from "./times.js";

// The subscription's limits (status.json `limits`, config `limits.enabled`): the windows, made fresher by the status line's
// last.json, and their lines.

export interface Plan {
  windows: Loose[];
  problem: Loose;
  fetchedAt: string | null;
  /** the windows that had part of their limit given back this week (status.json `grants`) */
  granted: Record<string, boolean>;
}

// "5 hours", "7 days", "7 days Fable" for a model's own weekly limit (`seven_day_<model>`); null for any other key
function limitLabel(key: Loose): string | null {
  if (key === "five_hour") return "5 hours";
  if (key === "seven_day") return "7 days";
  const scope = typeof key === "string" ? modelScope(key) : null;
  return scope === null
    ? null
    : `7 days ${scope.charAt(0).toUpperCase()}${scope.slice(1).replace(/_/g, " ")}`;
}

// the readable windows and the problem, or null when the file has none. A window the meter does not know, or without a numeric
// figure, is left out.
export function limitsOf(raw: Loose, now: Date): Plan | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const windows = (Array.isArray(raw.windows) ? raw.windows : []).filter(
    (w: Loose) =>
      w !== null &&
      typeof w === "object" &&
      limitLabel(w.window) !== null &&
      typeof w.utilization === "number" &&
      Number.isFinite(w.utilization) &&
      !windowOver(w.resetsAt, now.getTime()),
  );
  const p = raw.problem;
  const problem =
    p !== null && typeof p === "object" && typeof p.reason === "string" && typeof p.since === "string"
      ? p
      : null;
  const fetchedAt =
    typeof raw.fetchedAt === "string" && !Number.isNaN(new Date(raw.fetchedAt).getTime())
      ? raw.fetchedAt
      : null;
  const granted: Record<string, boolean> = {};
  (Array.isArray(raw.grants) ? raw.grants : []).forEach((g: Loose) => {
    if (g !== null && typeof g === "object" && typeof g.window === "string") granted[g.window] = true;
  });
  return { windows: windows, problem: problem, fetchedAt: fetchedAt, granted: granted };
}

// "7d 63% · 5h 12%": the 7-day and the 5-hour figures, rounded; "7d 63% ⚠" while the pace warning holds
// `asOf(w)` is the figure's own "(as of …)", or "" when it is current
function limitsFigure(windows: Loose[], warn: boolean, asOf: (w: Loose) => string): string {
  const parts: string[] = [];
  [
    ["seven_day", "7d"],
    ["five_hour", "5h"],
  ].forEach((pair) => {
    windows.forEach((w) => {
      if (w.window === pair[0])
        parts.push(
          pair[1] +
            " " +
            Math.round(w.utilization) +
            "%" +
            (warn && pair[0] === "seven_day" ? " \u26a0" : "") +
            asOf(w),
        );
    });
  });
  return parts.join(" · ");
}

// the longest window is a week
const RESET_AHEAD_MS = 8 * 24 * 60 * 60 * 1000;

// The status line's last.json: per window, a reading newer than the limits of status.json replaces that window, so
// the figures are current between two syncs. The same reset keeps the higher figure. Only while the module is on. Each
// window keeps its own time (`at`): a fresher 5-hour reading does not make the 7-day figure look current. After a grant
// (part of the limit given back) a figure well above status.json's is an idle session's old one: not taken.
export function freshen(plan: Plan | null, raw: string, now: Date): void {
  if (plan === null) return;
  plan.windows.forEach((w) => {
    w.at = plan.fetchedAt;
  });
  if (raw === "") return;
  let last: Loose = null;
  try {
    last = JSON.parse(raw);
  } catch (_unreadable) {
    return;
  }
  if (last === null || typeof last !== "object" || Array.isArray(last)) return;
  const fetched = plan.fetchedAt === null ? NaN : new Date(plan.fetchedAt).getTime();
  ["seven_day", "five_hour"].forEach((key) => {
    const reading = last[key];
    if (reading === null || typeof reading !== "object") return;
    const at = typeof reading.at === "string" ? new Date(reading.at).getTime() : NaN;
    if (Number.isNaN(at) || ahead(at, now) || (!Number.isNaN(fetched) && at <= fetched)) return;
    if (typeof reading.used_pct !== "number" || !Number.isFinite(reading.used_pct)) return;
    // a reset that cannot be one (another unit, no date) spoils the reading, as it does in the store
    const reset = reading.resets_at;
    if (reset !== null && !(typeof reset === "number" && reset > 0 && reset * 1000 <= at + RESET_AHEAD_MS))
      return;
    const resetsAt = reset === null ? null : new Date(reset * 1000).toISOString();
    if (windowOver(resetsAt, now.getTime())) return;
    let index = -1;
    plan.windows.forEach((w, i) => {
      if (w.window === key) index = i;
    });
    const old = index >= 0 ? plan.windows[index] : null;
    const next = {
      window: key,
      utilization: reading.used_pct,
      resetsAt: resetsAt,
      source: "statusline",
      at: new Date(at).toISOString(),
    };
    if (
      old !== null &&
      resetsAt !== null &&
      typeof old.resetsAt === "string" &&
      sameWindow(key, old.resetsAt, resetsAt)
    ) {
      next.resetsAt = old.resetsAt;
      const stale =
        plan.granted !== undefined &&
        plan.granted[key] === true &&
        idleAfterGrant(reading.used_pct, old.utilization);
      if (old.utilization > reading.used_pct || stale) {
        next.utilization = old.utilization;
        next.source = old.source;
      }
    }
    if (index >= 0) plan.windows[index] = next;
    else plan.windows.push(next);
  });
}

export interface Pace {
  text: string;
  warns: boolean;
}

// what status.json says of the week ("may not last", "it will be close"), while the shown 7-day reset is the one it is about; else
// null. The words are the page's: none is made here. That the week lasts is no line
export function paceOf(raw: Loose, plan: Plan | null): Pace | null {
  if (plan === null || raw === null || typeof raw !== "object") return null;
  const p = raw.forecast;
  if (p === null || typeof p !== "object" || typeof p.text !== "string" || typeof p.resetsAt !== "string")
    return null;
  if (p.verdict !== "short" && p.verdict !== "close") return null;
  let week: Loose = null;
  plan.windows.forEach((w) => {
    if (w.window === "seven_day") week = w;
  });
  if (week === null || typeof week.resetsAt !== "string" || !resetsMeet(week.resetsAt, p.resetsAt))
    return null;
  return { text: p.text, warns: p.verdict === "short" };
}

// a limit figure is old when the module has a problem, the time is unknown or it is more than two hours back
function limitIsOld(plan: Plan, at: string | null, now: Date): boolean {
  return figureIsOld(at, now.getTime(), plan.problem !== null);
}

// the title's limit figure: "63%", or "7d 63%" when the title holds both limits and they must be told apart; "(old)" when
// stale, "n/a" when there is no reading (never 0)
export function limitTitle(metric: string, plan: Plan | null, named: boolean, now: Date): string {
  const spec = LIMIT_METRICS[metric] as string[];
  let found: Loose = null;
  if (plan !== null)
    plan.windows.forEach((w) => {
      if (w.window === spec[0]) found = w;
    });
  const word = named ? `${spec[1]} ` : "";
  if (found === null) return named ? `${word}n/a` : "limit n/a";
  return `${word + Math.round(found.utilization)}%${limitIsOld(plan as Plan, found.at, now) ? " (old)" : ""}`;
}

/**
 * The plan limits line (show item `limits`, or the pace warning, which is shown like a problem): the last good figures,
 * with their age when they are not current.
 */
export function planLines(
  lines: string[],
  plan: Plan | null,
  show: string[],
  pace: Pace | null,
  now: Date,
): void {
  if (plan !== null && show.indexOf("limits") >= 0 && plan.windows.length === 0) {
    lines.push(`Plan limits: no current reading${TEXT3}`);
  }
  if (!(plan !== null && (show.indexOf("limits") >= 0 || pace?.warns) && plan.windows.length > 0)) return;
  // a problem, an unknown fetch time, or figures older than two hours (the job stopped, or the module was off a while)
  const staleAt = (at: string | null): boolean => limitIsOld(plan, at, now);
  const asOfText = (at: string | null): string =>
    ` (as of ${at === null ? "an unknown time" : ago(at, now)})`;
  // one time for every figure: one "(as of …)" at the end; else each stale figure names its own
  const oneAt = plan.windows.every((w) => w.at === plan.windows[0].at);
  const stale = plan.windows.some((w) => staleAt(w.at));
  const figures = limitsFigure(plan.windows, pace?.warns === true, (w) =>
    !oneAt && staleAt(w.at) ? asOfText(w.at) : "",
  );
  lines.push(`Plan limits: ${figures}${stale ? (oneAt ? asOfText(plan.windows[0].at) : "") + TEXT3 : ""}`);
  if (pace !== null) lines.push(`--${text(pace.text)}${TEXT3}`);
  ["five_hour", "seven_day"].forEach((key) => {
    if (!plan.windows.some((w) => w.window === key))
      lines.push(`--${limitLabel(key)}: no current reading${TEXT3}`);
  });
  plan.windows.forEach((w) => {
    const when = typeof w.resetsAt === "string" ? resetIn(w.resetsAt, now) : null;
    lines.push(
      "--" +
        limitLabel(w.window) +
        ": " +
        Math.round(w.utilization) +
        "%" +
        (when === null ? "" : ` · resets ${when}`) +
        TEXT3,
    );
  });
  if (plan.fetchedAt !== null) lines.push(`--Fetched ${ago(plan.fetchedAt, now)}${TEXT3}`);
}
