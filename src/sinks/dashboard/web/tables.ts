import { dayShort, dayText } from "../../../rules/date-text.js";
import { type Figures, figureText, TABLE_FIGURES } from "./columns.js";
import { awayButton, compact, count, dollars, esc, frame, plural } from "./format.js";
import { NO_REPLY_KEY, type PageInput, type WindowView } from "./model.js";
import type { Parts } from "./parts.js";
import { figuresOf, type PagePeriod } from "./periods.js";
import { type DashboardGroup, dashboardGroups } from "./view.js";

// The one table of the page (projects or models of the chosen period or day), the computers and the per-project drill-down.
// Every row is prepared here; the script only decides which block and which rows are visible. The columns come from the list
// of figures (columns.ts); the page's style hides those the viewer switched off by their place in the row.

/** Rows a table shows until "Show all". */
export const TOP = 8;

type Tab = "projects" | "models";

/** The figures of a table row: a project or a model has no sessions of its own. */
function groupFigures(g: DashboardGroup, promptsKnown: boolean): Figures {
  return {
    cost: g.cost,
    prompts: promptsKnown ? g.prompts : null,
    requests: g.requests,
    sessions: null,
    input: g.input,
    output: g.output,
    cacheRead: g.cacheRead,
    cacheWrite: g.cacheWrite,
  };
}

function figureHeads(): string {
  return TABLE_FIGURES.map((f) => `<th scope="col">${esc(f.label)}</th>`).join("");
}

function figureCells(f: Figures): string {
  return TABLE_FIGURES.map((figure) => `<td>${figureText(figure, f)}</td>`).join("");
}

/** The share column: a row's part of the period's cost, as a bar and in words. */
function shareCell(cost: number | null, total: number | null): string {
  // an unknown cost or a period that cost nothing has no share (never a guessed 0 %)
  if (cost === null || total === null || total <= 0) return "<td>—</td>";
  const pct = Math.max(0, Math.min(100, (cost / total) * 100));
  const shown = pct > 0 && pct < 1 ? "&lt;1%" : `${Math.round(pct)}%`;
  return `<td><i style="--w:${pct.toFixed(1)}%"></i>${shown}</td>`;
}

/** The projects of the page in a stable order: the cost of the whole history first, then its prompts, then the name. */
export function projectOrder(windows: WindowView[], history: WindowView[]): string[] {
  const names = new Set<string>();
  const weight = new Map<string, { cents: number; prompts: number }>();
  for (const w of [...windows, ...history]) {
    for (const g of dashboardGroups(w.period, "project", w.prompts)) names.add(g.name);
  }
  for (const w of history) {
    for (const g of dashboardGroups(w.period, "project", w.prompts)) {
      const own = weight.get(g.name) ?? { cents: 0, prompts: 0 };
      own.cents += Math.round((g.cost ?? 0) * 100);
      own.prompts += g.prompts;
      weight.set(g.name, own);
    }
  }
  const by = (name: string) => weight.get(name) ?? { cents: 0, prompts: 0 };
  return [...names].sort(
    (a, b) => by(b).cents - by(a).cents || by(b).prompts - by(a).prompts || (a < b ? -1 : a > b ? 1 : 0),
  );
}

function modelLabel(name: string): string {
  if (name === NO_REPLY_KEY) return "prompts without a reply";
  return name === "unplaced" ? "cost without requests" : name;
}

/** One table of one period or day: `key` is a day's date or a period's id. Rows past the first `TOP` carry `x`. */
function tableBlock(
  key: string,
  kind: Tab,
  window: WindowView,
  shown: boolean,
  order: ReadonlyMap<string, number>,
  promptsKnown: boolean,
): string {
  const groups =
    kind === "projects"
      ? dashboardGroups(window.period, "project", window.prompts)
      : dashboardGroups(window.period, "model", window.modelPrompts);
  const total = figuresOf(window.period);
  const attrs = `data-view="${esc(key)}" data-tab="${kind}" data-rows="${groups.length}"${shown ? "" : " hidden"}`;
  if (groups.length === 0) return `<p class="empty tbl" ${attrs}>No usage in this period.</p>`;
  const rows = groups.map((g, i) => {
    const own = kind === "projects" ? order.get(g.name) : undefined;
    const name =
      own === undefined
        ? esc(modelLabel(g.name))
        : `<button type="button" class="name" data-project="${own}">${esc(g.name)}</button>`;
    return `<tr${i >= TOP ? ' class="x"' : ""}><td>${name}</td>${shareCell(g.cost, total.cost)}${figureCells(groupFigures(g, promptsKnown))}</tr>`;
  });
  return `<div class="tbl scroll" ${attrs}><table class="figs">
<thead><tr><th scope="col">${kind === "projects" ? "Project" : "Model"}</th><th scope="col">Share</th>${figureHeads()}</tr></thead>
<tbody>
${rows.join("\n")}
</tbody>
<tfoot><tr><th scope="row">Total</th><td></td>${figureCells(total)}</tr></tfoot>
</table></div>`;
}

/** The tables of every period and day by `<key>|<tab>`, each made when it is asked for (views.ts). */
export function tablesParts(
  input: PageInput,
  periods: readonly PagePeriod[],
  chosen: PagePeriod,
  order: ReadonlyMap<string, number>,
): Parts {
  const known = input.has.prompts;
  const views: [string, WindowView][] = [
    ...periods.filter((p) => p.id !== "today").map((p): [string, WindowView] => [p.id, p.window]),
    ...input.days.map((d): [string, WindowView] => [d.period.period, d]),
  ];
  return new Map(
    views.flatMap(([key, window]): [string, () => string][] => [
      [`${key}|projects`, () => tableBlock(key, "projects", window, key === chosen.id, order, known)],
      [`${key}|models`, () => tableBlock(key, "models", window, false, order, known)],
    ]),
  );
}

/**
 * "Where it went": a table per period and per day, projects and models each; the script shows the chosen one. A period of one
 * day has no table of its own: "today" is the last day's.
 */
export function tablesPanel(
  input: PageInput,
  periods: readonly PagePeriod[],
  chosen: PagePeriod,
  order: ReadonlyMap<string, number>,
): string {
  const tools = `<div class="isle quiet end" role="group" aria-label="Split by" data-js hidden>
<button type="button" data-set-tab="projects" aria-pressed="true">Projects</button>
<button type="button" data-set-tab="models" aria-pressed="false">Models</button>
</div>`;
  return frame(
    `Where it went, <span data-title-of="view">${esc(chosen.title)}</span>`,
    `${awayButton("tables")}${tools}`,
    `${tablesParts(input, periods, chosen, order).get(`${chosen.id}|projects`)?.() ?? ""}
<p class="empty" id="find-none" hidden>No project has that name.</p>
<div class="foot" id="more-row" hidden>
<button type="button" class="btn more">Show all</button>
<input type="search" class="find" id="find" placeholder="Find a project" aria-label="Find a project" autocomplete="off">
</div>`,
  );
}

/** The host labels of a set of windows, in first-seen order: more than one only when the store holds a pulled remote. */
export function hostsOf(windows: readonly WindowView[]): string[] {
  const hosts = new Set<string>();
  for (const w of windows) {
    for (const source of w.period.sources) hosts.add(source.host);
  }
  return [...hosts];
}

function hostTable(title: string, window: WindowView): string {
  const groups = dashboardGroups(window.period, "host");
  const total = window.period.totals;
  const body =
    groups.length === 0
      ? `<p class="empty">No usage in this period.</p>`
      : `<div class="scroll"><table>
<thead><tr><th scope="col">Computer</th><th scope="col">Share</th><th scope="col">Cost</th><th scope="col">Requests</th><th scope="col">Output</th></tr></thead>
<tbody>
${groups
  .map(
    (g) =>
      `<tr><td>${esc(g.name)}</td>${shareCell(g.cost, total.cost_usd)}<td>${dollars(g.cost)}</td><td>${count(g.requests)}</td><td>≥ ${compact(g.output)}</td></tr>`,
  )
  .join("\n")}
</tbody>
<tfoot><tr><th scope="row">Total</th><td></td><td>${dollars(total.cost_usd)}</td><td>${count(total.requests)}</td><td>≥ ${compact(total.tokens.output)}</td></tr></tfoot>
</table></div>`;
  return `<h3>${esc(title)}</h3>\n${body}`;
}

/**
 * The usage of each computer (this one and every pulled remote) in 7 and 30 days; the panel is only shown when the history has
 * more than one (`hostsOf`). Prompts are not split by computer, so the table has no such column.
 */
export function hostPanel(last7: WindowView, last30: WindowView): string {
  return `<details class="block">
<summary>Computers</summary>
<div class="in">
${hostTable("last 30 days", last30)}
${hostTable("last 7 days", last7)}
</div>
</details>`;
}

/** What the Folders note may say of the total above it: it adds up, it can differ by skipped rows, or the total is n/a (no claim). */
export type FoldersTotal = "sum" | "skipped" | "unknown";

/**
 * A project's folders, collapsed: only for a project of two or more folders (one says nothing the heading does not).
 * `cents` null is an unpriced folder: `n/a`, never $0.00. Local page only: the field is never on the board.
 */
function foldersBlock(
  project: NonNullable<PageInput["folders"]>[number] | undefined,
  total: FoldersTotal,
): string {
  if (project === undefined || project.folders.length < 2) return "";
  const rows = project.folders
    .map(
      (f) =>
        `<tr><td>${esc(f.folder)}</td><td>${esc(dollars(f.cents === null ? null : f.cents / 100))}</td><td>${count(f.requests)}</td></tr>`,
    )
    .join("\n");
  const claim =
    total === "unknown"
      ? ""
      : total === "skipped"
        ? "; they can differ from the total above by the skipped rows"
        : "; they add up to the total above";
  return `<details class="folders"><summary>Folders (${project.folders.length})</summary>
<div class="scroll"><table>
<thead><tr><th scope="col">Folder</th><th scope="col">Cost</th><th scope="col">Requests</th></tr></thead>
<tbody>
${rows}
</tbody>
</table></div>
<p class="note">Folders are read from each request's working directory${claim}.</p>
</details>`;
}

/** The line under a project's name: the total of its day rows and the first of those days. */
function projectLine(total: Figures, first: string, today: string): string {
  const parts = [
    dollars(total.cost),
    plural(total.requests, "request", "requests"),
    plural(total.prompts, "prompt", "prompts"),
    `since ${dayShort(first, today)}`,
  ];
  return `<p class="muted">${esc(parts.join(" · "))}</p>\n`;
}

/**
 * One panel per project, by its place in `order`, each made when it is asked for (views.ts): its total, then its days over the
 * whole history, newest first, with that total under them.
 */
export function projectParts(
  history: WindowView[],
  order: readonly string[],
  promptsKnown: boolean,
  folders?: PageInput["folders"],
  claim: FoldersTotal = "sum",
): Parts {
  const today = history[history.length - 1]?.period.period ?? "";
  let grouped: { date: string; groups: Map<string, DashboardGroup> }[] | null = null;
  const newestFirst = () => {
    grouped ??= [...history].reverse().map((w) => ({
      date: w.period.period,
      groups: new Map(dashboardGroups(w.period, "project", w.prompts).map((g) => [g.name, g])),
    }));
    return grouped;
  };
  return new Map(
    order.map((name, index) => {
      const render = (): string => {
        const found = newestFirst().flatMap((d) => {
          const g = d.groups.get(name);
          return g === undefined ? [] : [{ date: d.date, f: groupFigures(g, promptsKnown) }];
        });
        const block = foldersBlock(
          folders?.find((p) => p.project === name),
          claim,
        );
        const total = sumFigures(found.map((d) => d.f));
        const first = found[found.length - 1]?.date;
        const body =
          found.length === 0
            ? `<p class="empty">No usage in the history.</p>`
            : `<div class="scroll"><table class="figs days">
<thead><tr><th scope="col">Day</th>${figureHeads()}</tr></thead>
<tbody>
${found.map(({ date, f }) => `<tr><td>${esc(dayText(date, today))}</td>${figureCells(f)}</tr>`).join("\n")}
</tbody>
<tfoot><tr><th scope="row">Total</th>${figureCells(total)}</tr></tfoot>
</table></div>
<p class="note">The total is the sum of the day rows. Prompts sent before the first day with a request are not in the day rows.</p>${block === "" ? "" : `\n${block}`}`;
        return `<section class="project-panel" data-project="${index}" data-name="${esc(name)}" hidden>
<button type="button" class="btn" data-act="back">← All projects</button>
<h2 tabindex="-1">${esc(name)}</h2>
${first === undefined ? "" : projectLine(total, first, today)}${body}
</section>`;
      };
      return [String(index), render];
    }),
  );
}

/** The sum of day rows in whole cents: a cost is known when one of its parts is, a count only when all are. */
function sumFigures(rows: readonly Figures[]): Figures {
  const costs = rows.flatMap((f) => (f.cost === null ? [] : [Math.round(f.cost * 100)]));
  const sum = (pick: (f: Figures) => number | null): number | null =>
    rows.reduce<number | null>((a, f) => {
      const n = pick(f);
      return a === null || n === null ? null : a + n;
    }, 0);
  return {
    cost: costs.length === 0 ? null : costs.reduce((a, c) => a + c, 0) / 100,
    prompts: sum((f) => f.prompts),
    requests: sum((f) => f.requests),
    sessions: null,
    input: sum((f) => f.input),
    output: sum((f) => f.output),
    cacheRead: sum((f) => f.cacheRead),
    cacheWrite: sum((f) => f.cacheWrite),
  };
}
