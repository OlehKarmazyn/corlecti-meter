import type {
  DashboardWindow,
  DashboardWindowRest,
  DashboardWindowStep,
  DashboardWindowUse,
} from "../../../contract/dashboard.js";
import { localTime, whenText } from "../../../rules/date-text.js";
import { win5LogsRead, win5Notes, win5Share, win5Used } from "../../../rules/win5.js";
import { between, count, dollars, esc, frame, stampText } from "./format.js";
import type { Parts } from "./parts.js";

// "Where the 5-hour limit went": the answer in one sentence, the rest behind one step. The figures are the ones of
// `meter window`, made by the local shell; here they are only drawn. The wording that the command and the page share is in
// `src/rules/win5.ts`. Local page only: no board and no artifact has a window of this kind.

type Clock = (iso: string) => string;

// ---- the block of the page ---------------------------------------------------------------------------------------------

const WIN5_MINUTE = 60_000;
/** Readings this near are joined by a solid line: two turns of the endpoint, which is asked every ten minutes. */
const WIN5_NEAR = 20 * WIN5_MINUTE;
/** The plot: five hours wide, the scale of the percents high. */
const WIN5_W = 736;
const WIN5_H = 150;

const win5Clock =
  (tz: string): Clock =>
  (iso) =>
    localTime(iso, tz).slice(11);

const win5Usd = (cents: number | null): string => dollars(cents === null ? null : cents / 100);

const win5Project = (use: { project: string; host: string | null }): string =>
  use.host === null ? use.project : `${use.project} (${use.host})`;

/** The answer: when the limit was used, and what took the most of it. */
export function win5Say(w: DashboardWindow, tz: string): string {
  const used = win5Used(w, win5Clock(tz));
  const top = w.families[0];
  if (w.used === 0) return `${used}.`;
  // a model without a price may have used all that is left, so then only more than that is surely the largest part
  const left = Math.round((w.used - w.unseen - w.notRead) * 10) / 10;
  const work = w.unpricedTokens > 0 ? left : (top?.points ?? 0);
  if (w.notRead > 0 && w.notRead >= work && w.notRead >= w.unseen) {
    const since = `after the logs were last read at ${win5LogsRead(w, tz)}.`;
    return w.notRead >= w.used
      ? `${used}, all of it ${since}`
      : `${used}: the largest part, ${w.notRead}%, came ${since}`;
  }
  if (w.unseen >= w.used || (top === undefined && w.notRead === 0)) {
    return `${used}, while Meter saw no work.`;
  }
  if (top === undefined || w.unseen > work) {
    return `${used}: the largest part, ${w.unseen}%, while Meter saw no work.`;
  }
  const runs = top.runs === 0 ? "" : ` and its ${top.runs === 1 ? "run" : `${count(top.runs)} runs`}`;
  const session = `one session of ${win5Project(top)}${runs}`;
  if (w.unpricedTokens > 0) {
    if (w.families.every((family) => family.points === null)) {
      return `${used}, ${w.unseen + w.notRead > 0 ? "mostly " : ""}by models without a price.`;
    }
    const partly = `${used}, partly by models without a price.`;
    return win5Dearest(w, top) ? `${partly} Of the priced work, ${session} cost the most.` : partly;
  }
  // every session worked after the newest reading: there is no part to name
  if (top.points === null || top.points === 0) return `${used}.`;
  return `${used}: the largest part, ${win5Share(top.points)}, went to ${session}.`;
}

/** The first family has the most cost that moved the limit; whether it has the most cost of all, as far as the page knows. */
function win5Dearest(w: DashboardWindow, top: DashboardWindowUse): boolean {
  const cents = top.cents ?? 0;
  const others = [...w.families, ...(w.rest === null ? [] : [w.rest])];
  return w.centsWithoutPoints === 0 || others.every((other) => (other.cents ?? 0) <= cents);
}

interface Win5Step extends DashboardWindowStep {
  from: string;
  /** used by its start and by its end */
  before: number;
  after: number;
  /** whether the logs explain it already */
  read: boolean;
}

function win5Steps(w: DashboardWindow): Win5Step[] {
  let from = w.startsAt;
  let before = 0;
  return w.steps.map((step) => {
    const read = w.notReadFrom === null || Date.parse(from) < Date.parse(w.notReadFrom);
    const made = { ...step, from, before, after: Math.round((before + step.points) * 10) / 10, read };
    from = step.to;
    before = made.after;
    return made;
  });
}

const win5Minutes = (step: { from: string; to: string }): number =>
  (Date.parse(step.to) - Date.parse(step.from)) / WIN5_MINUTE;

function win5Tip(step: Win5Step, clock: Clock): string {
  const what = !step.read
    ? "the logs are not read yet"
    : step.most !== null
      ? `${win5Usd(step.cents)}, mostly ${step.most}`
      : step.cents === null
        ? "n/a, by models without a price"
        : "no work in these minutes";
  return `${clock(step.from)} – ${clock(step.to)}: +${step.points}%, ${what}`;
}

/**
 * The step with the most points for its time, the first of equals; one under ten minutes is no faster for being short. With a model
 * without a price in the window it names no session: that model may have used the most.
 */
function win5Fastest(steps: readonly Win5Step[], clock: Clock, unpriced: boolean): string {
  const pace = (step: Win5Step): number => step.points / Math.max(10, win5Minutes(step));
  const top = steps.reduce<Win5Step | null>((a, b) => (a === null || pace(b) > pace(a) ? b : a), null);
  if (top === null || top.points <= 0) return "";
  const most = top.most === null || unpriced ? "" : `, mostly ${top.most}`;
  return `<p class="w5-fast">${esc(`Fastest: +${top.points}% from ${clock(top.from)} to ${clock(top.to)}${most}.`)}</p>\n`;
}

const win5Num = (n: number): string => String(Math.round(n * 10) / 10);

/** The curve: a dot per reading, and nothing after the newest one. */
function win5Curve(w: DashboardWindow, steps: readonly Win5Step[], tz: string): string {
  const clock = win5Clock(tz);
  const start = Date.parse(w.startsAt);
  const span = Date.parse(w.resetsAt) - start;
  const high = Math.max(100, Math.ceil(w.used / 10) * 10);
  const x = (iso: string): string => win5Num(((Date.parse(iso) - start) / span) * WIN5_W);
  const y = (points: number): string => win5Num(WIN5_H - (points / high) * WIN5_H);
  const levels = [0, 50, 100, ...(high > 100 ? [high] : [])]
    .map(
      (pct) =>
        `<line class="grid" x1="0" y1="${y(pct)}" x2="${WIN5_W}" y2="${y(pct)}"/><text class="axis" x="-8" y="${win5Num(Number(y(pct)) + 3)}" text-anchor="end">${pct}%</text>`,
    )
    .join("");
  const hours = [0, 1, 2, 3, 4, 5]
    .map((hour) => {
      const at = new Date(start + (span * hour) / 5).toISOString();
      return `<line class="grid" x1="${x(at)}" y1="${WIN5_H}" x2="${x(at)}" y2="${WIN5_H + 5}"/><text class="axis" x="${x(at)}" y="${WIN5_H + 18}" text-anchor="middle">${clock(at)}</text>`;
    })
    .join("");
  const near = (step: Win5Step): boolean => win5Minutes(step) * WIN5_MINUTE <= WIN5_NEAR;
  const path = (cls: string, of: readonly Win5Step[]): string =>
    of.length === 0
      ? ""
      : `<path class="${cls}" d="${of.map((s) => `M${x(s.from)} ${y(s.before)} L${x(s.to)} ${y(s.after)}`).join(" ")}"/>`;
  const gaps = steps.filter((step) => !near(step));
  const marks = steps
    .map((step, i) => {
      const tip = esc(win5Tip(step, clock));
      const left = Number(x(step.from));
      return `<g class="w5-step" data-w5-step tabindex="${i === 0 ? 0 : -1}" role="img" aria-label="${tip}" data-tip="${tip}"><rect class="hit" x="${win5Num(left)}" y="0" width="${win5Num(Number(x(step.to)) - left)}" height="${WIN5_H}"/><circle class="w5-dot" cx="${x(step.to)}" cy="${y(step.after)}" r="3"/></g>`;
    })
    .join("\n");
  const legend =
    gaps.length === 0
      ? ""
      : `<p class="note w5-key"><svg viewBox="0 0 24 8" aria-hidden="true"><path class="w5-gap" d="M0 4 H24"/></svg>Dashed: no reading in between</p>\n`;
  return `<div class="plot w5-plot"><svg viewBox="0 0 792 184" role="group" aria-label="${esc(`The 5-hour limit from ${clock(w.startsAt)} to ${clock(w.resetsAt)}: ${win5Used(w, clock)}`)}"><g transform="translate(40,8)">${levels}${hours}${path("w5-gap", gaps)}${path("w5-line", steps.filter(near))}
${marks}
</g></svg></div>
${legend}${win5Fastest(steps, clock, w.unpricedTokens > 0)}`;
}

/** Which columns the table has: the last three only when a row has something for them. */
interface Win5Columns {
  subagents: boolean;
  runs: boolean;
  copy: boolean;
}

function win5Row(
  name: string,
  use: { points: string; cents?: number | null; subagents?: string; runs?: string; id?: string },
  columns: Win5Columns,
  attrs = "",
): string {
  const line = use.id === undefined ? "" : esc(`claude --resume ${use.id}`);
  const copy =
    use.id === undefined
      ? ""
      : `<code class="w5-code">${line}</code><button type="button" class="btn copy" data-copy="${line}" aria-live="polite" data-js hidden>Copy command</button>`;
  return `<tr${attrs}><td>${name}</td><td>${use.points}</td><td>${use.cents === undefined ? "" : win5Usd(use.cents)}</td>${columns.subagents ? `<td>${use.subagents ?? ""}</td>` : ""}${columns.runs ? `<td>${use.runs ?? ""}</td>` : ""}${columns.copy ? `<td class="w5-copy">${copy}</td>` : ""}</tr>`;
}

/** `trail-map  12 Nov, 07:05 · 1a2b3c4d`; a run says its project only when it is another one. */
function win5Name(use: DashboardWindowUse, tz: string, today: string, project: string | null): string {
  const when = `${use.began === null ? "" : `${stampText(use.began, tz, today)} · `}${use.id.slice(0, 8)}`;
  return `${project === null ? "" : `<b class="w5-who">${esc(project)}</b> `}<span class="muted">${esc(when)}</span>`;
}

const win5Subagents = (use: DashboardWindowUse): string =>
  use.subagentCents === 0 ? "" : win5Usd(use.subagentCents);

const win5Of = (use: DashboardWindowUse): { points: string; cents: number | null; subagents: string } => ({
  points: win5Share(use.points),
  cents: use.cents,
  subagents: win5Subagents(use),
});

function win5Rest(rest: DashboardWindowRest | null, one: string, columns: Win5Columns, attrs = ""): string {
  if (rest === null) return "";
  const name = `and ${count(rest.count)} more ${rest.count === 1 ? one : `${one}s`}`;
  return `\n${win5Row(name, { points: win5Share(rest.points), cents: rest.cents }, columns, attrs)}`;
}

/** Whether a command can open the session: one of this Mac, with a plain id. */
const win5Opens = (use: DashboardWindowUse): boolean => use.host === null && use.oddId !== true;

const win5Columns = (w: DashboardWindow): Win5Columns => ({
  subagents: w.families.some((f) => f.subagentCents !== 0),
  runs: w.families.some((f) => f.runs > 0),
  copy: w.families.some((f) => win5Opens(f) || f.sessions.some(win5Opens)),
});

/** The id of the table body a family's runs open in. */
const win5RunsId = (w: DashboardWindow, at: number): string => `w5-${Date.parse(w.startsAt)}-${at}`;

/** What of `used` is in no session, so that the rows add up to the total. */
function win5Left(w: DashboardWindow, columns: Win5Columns): string {
  const shared = [...w.families, ...(w.rest === null ? [] : [w.rest])];
  const left =
    Math.round((w.used - w.unseen - w.notRead - shared.reduce((sum, f) => sum + (f.points ?? 0), 0)) * 10) /
    10;
  const rows = [
    ...(w.unseen > 0 ? [win5Row("Used while Meter saw no work", { points: `${w.unseen}%` }, columns)] : []),
    ...(w.notRead > 0
      ? [win5Row("Used since the logs were last read", { points: `${w.notRead}%` }, columns)]
      : []),
    ...(left > 0
      ? [
          w.unpricedTokens > 0
            ? win5Row("Models without a price", { points: win5Share(left), cents: null }, columns)
            : win5Row("Not known", { points: win5Share(left) }, columns),
        ]
      : []),
  ];
  return rows.length === 0 ? "" : `\n<tbody>${rows.join("\n")}</tbody>`;
}

function win5Table(w: DashboardWindow, tz: string, today: string): string {
  if (w.families.length === 0) return "";
  const columns = win5Columns(w);
  const heads = [
    "Session",
    "Limit",
    "Cost",
    ...(columns.subagents ? ["Sub-agents"] : []),
    ...(columns.runs ? ["Runs"] : []),
    ...(columns.copy ? ["Open again"] : []),
  ];
  const rows = w.families.map((family, at) => {
    const id = win5RunsId(w, at);
    const name = `${count(family.runs)} ${family.runs === 1 ? "run" : "runs"} of ${family.project} ${family.id.slice(0, 8)}`;
    const runs =
      family.runs === 0
        ? ""
        : `<button type="button" class="w5-runs" data-w5-family aria-expanded="false" aria-controls="${id}" aria-label="${esc(name)}" data-js hidden>${count(family.runs)}</button><span class="w5-plain">${count(family.runs)}</span>`;
    const row = win5Row(
      win5Name(family, tz, today, win5Project(family)),
      { ...win5Of(family), runs, ...(win5Opens(family) ? { id: family.id } : {}) },
      columns,
    );
    return `<tbody>${row}</tbody>${family.runs === 0 ? "" : `<tbody id="${id}" hidden></tbody>`}`;
  });
  const rest = w.rest === null ? "" : `\n<tbody>${win5Rest(w.rest, "session", columns)}\n</tbody>`;
  return `<div class="scroll"><table class="w5-table">
<thead><tr>${heads.map((head) => `<th scope="col">${head}</th>`).join("")}</tr></thead>
${rows.join("\n")}${rest}${win5Left(w, columns)}
<tfoot>${win5Row("Total", { points: `${w.used}%`, cents: w.cents }, columns)}</tfoot>
</table></div>
`;
}

/** The rows of a family's sessions, by the id of the table body they belong in: made when it is opened. */
export function win5Runs(windows: readonly DashboardWindow[], tz: string, today: string): Parts {
  return new Map(
    windows.flatMap((w) =>
      w.families.flatMap((family, at): [string, () => string][] => {
        if (family.runs === 0) return [];
        const id = win5RunsId(w, at);
        const attrs = ` class="w5-run" data-w5-run="${id}"`;
        const make = (): string => {
          const columns = win5Columns(w);
          const rows = family.sessions.map((use) => {
            const project = win5Project(use);
            const name =
              use.id === family.id
                ? "the session itself"
                : win5Name(use, tz, today, project === win5Project(family) ? null : project);
            return win5Row(
              name,
              { ...win5Of(use), ...(win5Opens(use) ? { id: use.id } : {}) },
              columns,
              attrs,
            );
          });
          return `${rows.join("\n")}${win5Rest(family.rest, "run", columns, attrs)}`;
        };
        return [[id, make]];
      }),
    ),
  );
}

/** One window: the sentence, and behind one step the curve, the sessions and the notes. */
function win5Block(w: DashboardWindow, tz: string, today: string): string {
  const clock = win5Clock(tz);
  const steps = win5Steps(w);
  const notes = win5Notes(
    {
      ...w,
      logsRead: win5LogsRead(w, tz),
      readCommand: "meter dashboard --refresh",
      withoutPointsUsd: w.centsWithoutPoints / 100,
      priced: w.cents !== null,
      runs: w.families.some((f) => f.runs > 0),
      shares: w.families.some((f) => f.points !== null),
      unseenRow: w.families.length > 0,
    },
    clock,
    dollars,
  );
  const more =
    w.used === 0 && w.families.length === 0
      ? ""
      : `\n<details data-w5-more><summary>By time and session</summary>
${win5Curve(w, steps, tz)}${win5Table(w, tz, today)}${[...notes.top, ...notes.below].map((note) => `<p class="note">${esc(note)}</p>`).join("\n")}
</details>`;
  return `<div class="w5" data-w5="${esc(w.startsAt)}">
<p class="w5-say">${esc(win5Say(w, tz))}</p>${more}
</div>`;
}

/** Every window's block by its start; the page is written with the first, the script asks for another when it is picked. */
export function win5Blocks(windows: readonly DashboardWindow[], tz: string, today: string): Parts {
  return new Map(windows.map((w) => [w.startsAt, () => win5Block(w, tz, today)]));
}

/** The panel with the first window, the running or the newest one; `at` is the moment the page's data is from. */
export function win5Panel(
  windows: readonly DashboardWindow[],
  tz: string,
  today: string,
  at: number,
): string {
  const first = windows[0];
  if (first === undefined) return "";
  const range = (w: DashboardWindow): string =>
    esc(`${whenText(w.startsAt, tz, today)} – ${win5Clock(tz)(w.resetsAt)}`);
  const options = windows
    .map((w) => `<option value="${esc(w.startsAt)}">${range(w)} · ${w.used}%</option>`)
    .join("");
  // the newest window is on show, and the question is mostly about the one that ran out
  const emptied = windows.find((w) => w.fullAt !== null);
  const jump =
    emptied === undefined || emptied === first
      ? ""
      : `<span class="w5-jump" data-w5-of="${esc(first.startsAt)}"><button type="button" class="btn" data-set-w5="${esc(emptied.startsAt)}" data-js hidden>Last used up: ${esc(whenText(emptied.startsAt, tz, today))}</button></span>`;
  const tools = `<span class="w5-now" data-w5-of="${esc(first.startsAt)}"><span${between(null, Date.parse(first.resetsAt), at)}>Running</span></span>
<div class="end">${jump}<span class="muted w5-plain">${range(first)}</span><select class="w5-pick" data-w5-pick aria-label="5-hour window" autocomplete="off" data-js hidden>${options}</select></div>`;
  return frame("Where the 5-hour limit went", tools, win5Block(first, tz, today));
}
