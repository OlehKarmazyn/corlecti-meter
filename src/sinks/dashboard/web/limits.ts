import type { StatusLimitBreakdown, StatusLimits } from "../../../contract/status.js";
import { dayText, whenText } from "../../../rules/date-text.js";
import { localDay } from "../../../rules/day.js";
import { rateNotes } from "../../../rules/forecast.js";
import { modelScope, scopeName } from "../../../rules/model-limit.js";
import { weekLevels, weeklyNow } from "../../../rules/week.js";
import { between, dollars, esc, limitPercent, percentText, planOriginText, stampText } from "./format.js";
import type { WeekView } from "./model.js";
import { sentence } from "./sentence.js";

// The plan limits sections (config `limits.enabled`): the subscription's limit use as its newest readings report it (the
// status line, a typed reading or the usage endpoint). Pure, like the rest of the page. Absent (the module is off): no
// section, so the page is what it was.

const LABELS: Record<string, string> = {
  five_hour: "5-hour window",
  seven_day: "This week",
  seven_day_opus: "This week · Opus",
  seven_day_sonnet: "This week · Sonnet",
};

/**
 * A window's label: the four the meter names, then a model's own weekly one as `This week · <Scope>`, else the key as it
 * is. Text: the caller escapes it.
 */
function windowLabel(window: string): string {
  const known = LABELS[window];
  if (known !== undefined) return known;
  const scope = modelScope(window);
  return scope === null ? window : `This week · ${scopeName(scope)}`;
}

/** A limit as a sentence names it: `The 5-hour limit`, `The weekly limit of Opus`, else its label. */
function limitName(window: string): string {
  if (window === "five_hour") return "The 5-hour limit";
  const [week, scope] = windowLabel(window).split(" · ");
  return week === "This week" && scope !== undefined
    ? `The weekly limit of ${scope}`
    : `The limit ${windowLabel(window)}`;
}

/**
 * A reset time to the nearest minute: the endpoint sends `19:59:59.589`, and a floor to the minute would show 20:59 where
 * claude.ai shows 21:00.
 */
function nearestMinute(iso: string): string {
  return new Date(Math.round(Date.parse(iso) / 60_000) * 60_000).toISOString();
}

/** A product's dollars: Claude Code's are measured, every other is an estimate; a withheld figure is a dash. */
function usdCell(usd: number | null, basis: "measured" | "estimate"): string {
  if (usd === null) return "—";
  return basis === "measured" ? `${dollars(usd)} measured` : `≈ ${dollars(usd)} estimate`;
}

/**
 * "This week by product": the endpoint's split with the dollars of each part, folded.
 */
export function limitsProductPanel(breakdown: StatusLimitBreakdown, tz: string): string {
  const rows = breakdown.rows
    .map(
      (r) =>
        `<tr><td>${esc(r.displayName)}</td><td>${esc(`${Math.round(r.percent)}%`)}</td><td>${esc(`${Math.round(r.percentOfLimit)}%`)}</td><td>${esc(usdCell(r.usd, r.basis))}</td></tr>`,
    )
    .join("\n");
  // The total row: the shares and points add up; the dollars only when every product has a figure.
  const sum = (pick: (r: StatusLimitBreakdown["rows"][number]) => number) =>
    breakdown.rows.reduce((total, r) => total + pick(r), 0);
  const usdTotal = breakdown.rows.every((r) => r.usd !== null) ? sum((r) => r.usd ?? 0) : null;
  const totalRow = `<tfoot><tr><th scope="row">Total</th><td>${esc(`${Math.round(sum((r) => r.percent))}%`)}</td><td>${esc(`${Math.round(sum((r) => r.percentOfLimit))}%`)}</td><td>${esc(usdTotal === null ? "—" : `≈ ${dollars(usdTotal)}`)}</td></tr></tfoot>`;
  const upTo = nearestMinute(breakdown.asOf);
  const since = `${stampText(nearestMinute(breakdown.windowStartedAt), tz, localDay(upTo, tz))} to ${stampText(upTo, tz, localDay(upTo, tz))}`;
  const line =
    breakdown.withheld !== null || breakdown.limitUsd === null || breakdown.usdPerPercent === null
      ? `No dollar estimate: ${breakdown.withheld ?? "unknown"}.`
      : `Whole weekly limit ≈ ${dollars(breakdown.limitUsd)} (estimate) · 1% ≈ ${dollars(breakdown.usdPerPercent)}`;
  return `<details class="block">
<summary>This week by product</summary>
<div class="in">
<div class="scroll"><table>
<thead><tr><th scope="col">Product</th><th scope="col">Share of week</th><th scope="col">% of limit</th><th scope="col">API value</th></tr></thead>
<tbody>
${rows}
</tbody>
${totalRow}
</table></div>
<p class="note">${esc(line)}</p>
<p class="note">${esc(`Window ${since}, as Anthropic's usage endpoint reports it; the limit covers claude.ai, Claude Code and every other channel.`)}</p>
<p class="note">${esc("Claude Code is measured by this meter. Other products are priced at its rate per 1% of the limit, assuming every product uses the limit at the same cost.")}</p>
</div>
</details>`;
}

/** Under this many points of the limit a week is too small a base for a price of one point (the split's rule as well). */
const MIN_RATE_POINTS = 5;

/**
 * What 1% of the limit was worth in a week, at API prices: one figure per week. With a split by product it is the measured one
 * (Claude Code's cost over its own points). Else it is a lower bound (≥): the week's cost over all its points, which claude.ai
 * and computers the meter does not read used as well, while the cost lacks their part. Null when the points are too few, the
 * cost is not whole, or `unread`: requests from after the last reading, whose points nobody knows, would make it too high.
 */
function weekRate(week: WeekView, unread: boolean): { usd: number; measured: boolean } | null {
  if (week.usdPerPct !== null) return { usd: week.usdPerPct, measured: true };
  const { consumed } = weekLevels(week);
  if (unread || week.costUsd === null || week.costUsd <= 0 || consumed < MIN_RATE_POINTS) return null;
  return { usd: week.costUsd / consumed, measured: false };
}

/**
 * "Previous limit weeks": every week of the weekly limit, newest first, with what its usage was worth, folded. The panel is
 * only shown with at least one week. A row (or its date button) selects its week in the curve above (interact.ts). `unread`:
 * whether a week has requests on a day after its last reading.
 */
export function limitsWeeksPanel(
  weeks: readonly WeekView[],
  today: string,
  running: WeekView | null = weeks.find((w) => !w.complete) ?? null,
  unread: (week: WeekView) => boolean = () => false,
): string {
  // a figure no week has is no column of dashes, and nothing is said about it
  const costs = weeks.some((w) => w.costUsd !== null);
  const rateOf = new Map(weeks.map((w) => [w, weekRate(w, unread(w))]));
  const found = [...rateOf.values()].flatMap((r) => (r === null ? [] : [r]));
  const rates = found.length > 0;
  const measured = found.some((r) => r.measured);
  const missing = (costs && weeks.some((w) => w.costUsd === null)) || (rates && found.length < weeks.length);
  const back = weeks.some((w) => (w.grantedPct ?? 0) > 0) ? ", those given back included" : "";
  const note = [
    "Limit used is the week's highest reading.",
    costs ? "API value is this meter's cost of Claude Code in the week." : "",
    found.some((r) => !r.measured)
      ? `Per 1% is that value over the points used${back}; claude.ai and computers Meter does not read use the same limit, so 1% is worth at least this (≥).`
      : "",
    measured
      ? `${found.every((r) => r.measured) ? "Per 1%" : "Without ≥ it"} is measured: Claude Code's cost over its own points.`
      : "",
    costs ? "The running week counts up to now." : "",
    missing
      ? `n/a: a week Meter cannot price in full${rates ? `, under ${MIN_RATE_POINTS}% used, or work after the last reading` : ""}.`
      : "",
  ].filter((t) => t !== "");
  const rows = [...weeks]
    .reverse()
    .map((w) => {
      const used = limitPercent(w.peakPct);
      const rate = rateOf.get(w) ?? null;
      const soFar = w === running && !w.complete ? " so far" : "";
      const rateText = rate === null ? "n/a" : `${rate.measured ? "" : "≥ "}${dollars(rate.usd)}${soFar}`;
      return `<tr data-week="${esc(w.weekEnd)}"><td><button type="button" class="wk-link" data-set-week="${esc(w.weekEnd)}">${esc(dayText(w.weekEnd, today))}</button>${w === running && !w.complete ? " · running" : ""}</td><td><i style="--w:${Math.min(100, Math.max(0, used))}%"></i>${percentText(w.peakPct)}</td>${costs ? `<td>${dollars(w.costUsd)}</td>` : ""}${rates ? `<td>${rateText}</td>` : ""}</tr>`;
    })
    .join("\n");
  return `<details class="block">
<summary>Previous limit weeks</summary>
<div class="in">
<div class="scroll"><table>
<thead><tr><th scope="col">Week ends</th><th scope="col">Limit used</th>${costs ? '<th scope="col">API value</th>' : ""}${rates ? '<th scope="col">API value per 1%</th>' : ""}</tr></thead>
<tbody>
${rows}
</tbody>
</table></div>
<p class="note">${esc(note.join(" "))}</p>
</div>
</details>`;
}

/** `Read 22 Dec, 15:01`, as HTML: the day stands in an element of its own, for the script to call it today. */
function readText(iso: string, tz: string, today: string): string {
  const [day = "", time = ""] = stampText(iso, tz, today).split(", ");
  return `Read <span data-on="${localDay(iso, tz)}">${esc(day)},</span> ${esc(time)}`;
}

/**
 * The limits as they stand: the sentence, a gauge per window with its reset, the plan and the time of the reading. `at` is the
 * moment the page's data is from: what has changed since is shown by the page's clock.
 */
export function limitsNowPanel(
  limits: StatusLimits | undefined,
  weeks: readonly WeekView[] | undefined,
  tz: string,
  at: number,
): string {
  const weekly = weeklyNow(limits, weeks, tz);
  const today = localDay(new Date(at).toISOString(), tz);
  // a figure that still stands because nothing was used since is no old one: the sentence says so
  const idle = limits?.idle !== undefined && limits.problem?.reason === "stale";
  const problem =
    limits === undefined || limits.problem === null || idle
      ? ""
      : `<p class="note">${esc(
          `Not current: ${limits.problem.reason}${limits.problem.since === "" ? "" : ` since ${stampText(limits.problem.since, tz, today)}`}. The figures below are the last good ones.`,
        )}</p>\n`;
  // with a split that carries a rate, the weekly gauge also says what its use is worth (rate × points used)
  const rate = limits?.breakdown?.withheld === null ? (limits.breakdown.usdPerPercent ?? null) : null;
  const windows: { window: string; used: number; resetsAt: string | null }[] =
    limits !== undefined && limits.windows.length > 0
      ? limits.windows.map((w) => ({ window: w.window, used: w.utilization, resetsAt: w.resetsAt }))
      : weekly === null
        ? []
        : [{ window: "seven_day", used: weekly.used, resetsAt: new Date(weekly.resetsAt).toISOString() }];
  // the weekly gauge first, as the sentence is about it
  windows.sort((a, b) => Number(b.window === "seven_day") - Number(a.window === "seven_day"));
  const gauges = windows.map((w) => {
    const isWeek = w.window === "seven_day";
    const reset = w.resetsAt === null ? null : Date.parse(w.resetsAt);
    const gone =
      isWeek && weekly !== null && reset !== null
        ? Math.min(
            100,
            Math.max(0, Math.round(((weekly.stands - (reset - 604_800_000)) / 604_800_000) * 100)),
          )
        : null;
    const notes = [
      reset === null
        ? "No reset time"
        : `Resets <span data-in="${new Date(reset).toISOString()}">${esc(whenText(new Date(reset).toISOString(), tz, today))}</span>`,
      ...(gone === null ? [] : [`even pace: ${gone}%`]),
      ...(isWeek && rate !== null ? [`≈ ${dollars(rate * w.used)} at API prices`] : []),
    ];
    const live = `<div class="gauge${isWeek ? " wk" : ""}"${between(null, reset, at)}><span class="lbl">${esc(windowLabel(w.window))}</span><span class="pct">${percentText(w.used)}</span><div class="track"><i style="--w:${Math.min(100, Math.max(0, w.used)).toFixed(1)}%"></i>${gone === null ? "" : `<u style="left:${gone}%"></u>`}</div><small>${notes.map((n) => `<span>${n}</span>`).join("")}</small></div>`;
    if (reset === null) return live;
    return `${live}
<div class="gauge"${between(reset, null, at)}><span class="lbl">${esc(windowLabel(w.window))}</span><span class="pct">–</span><small><span>Reset since the last reading</span></small></div>`;
  });
  // another limit that is used up stops the work as well: named beside the sentence, whatever that says
  const also =
    weekly !== null && weekly.used >= 100
      ? []
      : windows.flatMap((w) => {
          if (w.window === "seven_day" || w.used < 100 || w.resetsAt === null) return [];
          const reset = new Date(w.resetsAt).toISOString();
          return [
            `<p class="also"${between(null, Date.parse(reset), at)}><b>${esc(limitName(w.window))} is used up.</b> It opens again on ${esc(whenText(reset, tz, today))}.</p>\n`,
          ];
        });
  const rates = rateNotes(weekly?.resetsAt ?? null, tz, today).map(
    (rate) => `<p class="note"${between(rate.after, rate.before, at)}>${esc(rate.text)}</p>\n`,
  );
  const plan = limits?.plan ?? weekly?.week?.plan ?? null;
  const from = limits?.planOrigin ?? weekly?.week?.planOrigin ?? null;
  const origin = from === null ? "" : ` (${planOriginText(from)})`;
  const last = [
    ...(plan === null ? [] : [esc(`Plan: ${plan}${origin}`)]),
    // the page's clock says "today" instead of the day while it is that day
    ...(limits?.fetchedAt == null ? [] : [readText(limits.fetchedAt, tz, today)]),
  ];
  // with a split by product the same is said under it
  const covers =
    limits === undefined || limits.breakdown !== undefined
      ? ""
      : "The limit covers claude.ai, Claude Code and every other channel.";
  return `${sentence(limits, weeks, tz, at)}
${also.join("")}${rates.join("")}${problem}${gauges.join("\n")}${last.length === 0 && covers === "" ? "" : `\n<p class="note last">${[last.join(" · "), covers].filter((t) => t !== "").join("<br>")}</p>`}`;
}

/**
 * "Not connected" (local page only): the page has no limit row, so it says how to get readings: one step, and the other ways
 * in a quieter line. `enabled` is `limits.enabled` from the local page's settings: false says the module is off and names its
 * switch, true leaves the switch out, null (no settings) keeps the conditional line. `statusLine`: the status line is connected
 * already, so the reading is only waited for.
 */
export function limitsStartPanel(enabled: boolean | null = null, statusLine = false): string {
  if (statusLine && enabled !== false) {
    return `<div class="verdict"><h2>Plan limits: <em>no reading yet</em></h2><p class="sub">${esc("The status line of Claude Code is connected. A reading comes with its next answer, on a Pro, Max or Ultra plan, and is here within 5 minutes: then reload with")} <code>meter dashboard --open</code></p></div>`;
  }
  const step = (text: string, command: string): string => `<p>${esc(text)} <code>${esc(command)}</code></p>`;
  const lead =
    enabled === false
      ? "Plan limits are off."
      : "No plan-limit readings yet. Claude Code already knows them: its status line can pass the percentages to Meter, and no request leaves this Mac.";
  const switchStep =
    enabled === false
      ? `${step("Turn them on:", "meter config set limits.enabled true")}\n`
      : enabled === true
        ? ""
        : `${step("Plan limits are on by default; if your config turned them off, turn them on first:", "meter config set limits.enabled true")}\n`;
  return `<div class="verdict"><h2>Plan limits are <em>${enabled === false ? "off" : "not connected"}</em></h2><p class="sub">${esc(lead)}</p></div>
<div class="wk-start">
${switchStep}${step("Let Claude Code report your limits as you work:", "meter statusline install")}
<p class="note">${esc("Or let")} <code>meter setup</code> ${esc("do it for you, or type a reading yourself:")} <code>${esc("meter limits record <percent>")}</code></p>
</div>`;
}

/** `limits.enabled` as the local page's settings say it (JSON text); null without settings or that key. */
export function limitsEnabledSetting(
  settings: readonly { key: string; value: string }[] | undefined,
): boolean | null {
  const value = settings?.find((s) => s.key === "limits.enabled")?.value;
  return value === "true" ? true : value === "false" ? false : null;
}
