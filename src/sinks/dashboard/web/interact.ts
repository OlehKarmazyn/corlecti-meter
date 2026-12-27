/// <reference lib="dom" />

import { dayShort } from "../../../rules/date-text.js";
import { addDays, localDay } from "../../../rules/day.js";
import { FIGURES, TABLE_COLUMNS, TIP_FIGURES } from "./columns.js";
import { DEFAULT_PERIOD } from "./periods.js";
import { hiddenPanels, type PrefStorage, setPanelHidden } from "./prefs.js";
import { TOP } from "./tables.js";
import { NO_VIEWS, type PageViews } from "./views.js";

// The page's interaction, shared by the local page and the artifact. It makes no figure: a part of the page is in the HTML, or
// comes whole from `options.views` when it is first wanted (views.ts) and stays. It shows and hides those parts, keeps the view in the URL hash and the viewer's choices in localStorage. Every element it
// reads may be absent (a panel the data has no tables for, or one the viewer hid): a missing element is skipped. With
// `{hash: false}` (the artifact frame passes only a plain `#name` hash on) the view lives in memory and `location` is never
// read or written. Listeners are delegated on `doc` and bound once; `refresh()` applies the current state to freshly rendered
// HTML. Every storage and hash access sits in try/catch (a sandbox may refuse both). No network. Markup is written in one place,
// `bring`, and only what the renderers made: every text in it went through `esc`.
//
// The page's one clock is here (`options.now`): it turns the instants of the HTML into "in 2 days 6 h" and "4 min ago" and
// shows the parts that are true at this moment (`data-after`, `data-before`).

type State = {
  /** the day picked on the chart; null: the period of the cards */
  day: string | null;
  /** how many pages of the chart back from the newest one; a picked day brings its own page */
  back: number;
  win: string;
  tab: string;
  metric: string;
  project: string | null;
  /** the curve's week (`weekEnd`); the running one by default */
  week: string;
  /** the 5-hour window on show (its start); the first one by default */
  window5: string;
  /** whether what is behind its sentence is open: one choice for every window */
  window5More: boolean;
  settings: boolean;
};

const WINDOWS = ["today", "week", "last30", "last90", "last12m"];
const TABS = ["projects", "models"];
const METRICS = FIGURES.map((f) => f.id);
/** The columns of the tables that are off until ticked: the ones listed are shown. */
const STORE = "meter-dashboard-columns";
/** The columns that are on until unticked: the ones listed are hidden. */
const OFFSTORE = "meter-dashboard-columns-off";
const COLUMNS_ON = TABLE_COLUMNS.filter((c) => c.on).map((c) => c.id);
const COLUMNS_OFF = TABLE_COLUMNS.filter((c) => !c.on).map((c) => c.id);
const TIPSTORE = "meter-dashboard-chart";
const TIPCOLS = TIP_FIGURES.map((f) => f.id);
const WEEKCMPSTORE = "meter-dashboard-week-compare";
const WEEKCMP = ["previous", "none"];
/** The buttons that stand in pairs: one that is switched off hands the focus to the other. */
const PAIRS: Record<string, string> = {
  prev: "next",
  next: "prev",
  "page-prev": "page-next",
  "page-next": "page-prev",
};
const RANGE_NAMES: Record<string, string> = {
  "30": "last 30 days",
  "90": "last 90 days",
  "12m": "last 12 months",
};

/**
 * Where the chart's tooltip starts, in the window: beside its bar and not below the chart, so a tall one starts above the bar;
 * with no room for that in the window it goes under the buttons that stand below the chart. It never covers them.
 */
export function chartTipTop(bar: number, height: number, chartBottom: number, buttonsBottom: number): number {
  const top = Math.min(bar + 8, chartBottom - height);
  return top < 8 ? buttonsBottom + 8 : top;
}

/** `2 days 6 h`, `3 h 12 min`, `4 min`: a span as a person says it, never rounded up. */
export function spanText(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days} day${days === 1 ? "" : "s"}${hours % 24 === 0 ? "" : ` ${hours % 24} h`}`;
  if (hours > 0) return `${hours} h${minutes % 60 === 0 ? "" : ` ${minutes % 60} min`}`;
  return `${minutes} min`;
}

const HANDLE_KEY = "__meterDashboardHandle";
const handles = new WeakMap<Document, { refresh(): void }>();

export function interact(
  doc: Document,
  options: { hash?: boolean; now?: () => number; views?: () => PageViews } = {},
): { refresh(): void } {
  const useHash = options.hash !== false;
  const clock = options.now ?? Date.now;
  const views = options.views ?? (() => NO_VIEWS);
  // a second realm (the script run again over the same document) finds the first one's handle on the document itself
  const known = handles.get(doc);
  if (known !== undefined) return known;
  const other = (doc as unknown as Record<string, { refresh(): void } | undefined>)[HANDLE_KEY];
  if (other !== undefined && doc.body?.hasAttribute("data-meter-bound")) return other;
  const view = doc.defaultView;
  const root = doc.documentElement;
  // a re-render replaces <main>: always look it up again
  const mainEl = (): Element | null => doc.querySelector("main");
  let today = mainEl()?.getAttribute("data-today") ?? "";
  let days: string[] = [];
  // the week chart's weeks, oldest first (the order the panel renders them), and the one the page opens with
  let weeks: string[] = [];
  let weekNow = "";
  // the 5-hour windows the page can show, the first one on it from the start
  let windows5: string[] = [];
  let state: State = fresh();
  let opener: HTMLElement | null = null;
  // the open project by name: a refetch may reorder the projects, so the index alone does not identify it
  let openName: string | null = null;
  // "Show all" and the text in the search field: the table as the viewer left it, not part of the address
  const folds = new Set<string>();
  let allRows = false;
  let query = "";
  let openMenu: { menu: HTMLElement; button: HTMLElement } | null = null;

  function fresh(): State {
    return {
      day: null,
      back: 0,
      win: DEFAULT_PERIOD,
      tab: "projects",
      metric: "cost",
      project: null,
      week: weekNow,
      window5: windows5[0] ?? "",
      window5More: false,
      settings: false,
    };
  }

  function all(selector: string): HTMLElement[] {
    return Array.from(doc.querySelectorAll<HTMLElement>(selector));
  }

  /**
   * The part of the page with these attributes: the one that is there, else made now and put `where` it belongs beside
   * `anchor`. The attributes are compared, never made into a selector.
   */
  function bring(
    selector: string,
    attrs: Record<string, string>,
    make: () => string | undefined,
    anchor: () => Element | null | undefined,
    where: "afterend" | "beforeend",
  ): HTMLElement | null {
    const find = (): HTMLElement | null =>
      all(selector).find((el) =>
        Object.entries(attrs).every(([name, value]) => el.getAttribute(name) === value),
      ) ?? null;
    const own = find();
    if (own !== null) return own;
    const place = anchor();
    const html = place == null ? undefined : make();
    if (html === undefined) return null;
    place?.insertAdjacentHTML(where, html);
    return find();
  }

  function bringProject(index: string): HTMLElement | null {
    return bring(
      ".project-panel",
      { "data-project": index },
      () => views().projects.get(index)?.(),
      () => doc.querySelector('section[data-panel="projects"]'),
      "beforeend",
    );
  }

  function storage(): PrefStorage | null {
    try {
      return view?.localStorage ?? null;
    } catch {
      return null;
    }
  }

  function readHash(): string {
    try {
      return view?.location.hash.slice(1) ?? "";
    } catch {
      return "";
    }
  }

  function parse(): State {
    const next = fresh();
    // in memory the "address" is the current state, so a refresh re-validates it against the new HTML
    const q = new URLSearchParams(useHash ? readHash() : build());
    const day = q.get("day");
    if (day !== null && days.indexOf(day) >= 0) next.day = day;
    const win = q.get("win");
    // an address of an older page: its 7 days are the card of the week now
    if (win === "last7") next.win = "week";
    else if (win !== null && WINDOWS.indexOf(win) >= 0) next.win = win;
    const back = Number(q.get("pg") ?? Number.NaN);
    next.back =
      Number.isInteger(back) && back >= 0 && back <= lastPage(chartLength(next.win))
        ? back
        : pageOf(next.day, next.win);
    const tab = q.get("tab");
    if (tab !== null && TABS.indexOf(tab) >= 0) next.tab = tab;
    const metric = q.get("y");
    if (metric !== null && METRICS.indexOf(metric) >= 0) {
      // the chart offers only the metrics whose table the page has: another one falls back to cost
      const offered = all("[data-set-metric]").map((b) => b.getAttribute("data-set-metric"));
      if (offered.length === 0 || offered.indexOf(metric) >= 0) next.metric = metric;
    }
    const project = q.get("project");
    if (project !== null && views().projects.has(project)) next.project = project;
    const week = q.get("wk");
    if (week !== null && weeks.indexOf(week) >= 0) next.week = week;
    const window5 = q.get("w5");
    if (window5 !== null && windows5.indexOf(window5) >= 0) next.window5 = window5;
    next.window5More = q.has("w5more") && windows5.length > 0;
    next.settings = q.has("settings") && next.project === null && doc.getElementById("settings") !== null;
    return next;
  }

  function build(): string {
    const q = new URLSearchParams();
    if (state.day !== null) q.set("day", state.day);
    if (state.win !== DEFAULT_PERIOD) q.set("win", state.win);
    if (state.back !== pageOf(state.day, state.win)) q.set("pg", String(state.back));
    if (state.tab !== "projects") q.set("tab", state.tab);
    if (state.metric !== "cost") q.set("y", state.metric);
    if (state.project !== null) q.set("project", state.project);
    if (state.week !== "" && state.week !== weekNow) q.set("wk", state.week);
    if (state.window5 !== (windows5[0] ?? "")) q.set("w5", state.window5);
    if (state.window5More) q.set("w5more", "1");
    if (state.settings) q.set("settings", "1");
    return q.toString();
  }

  function pressed(selector: string, attr: string, value: string): void {
    for (const b of all(selector)) b.setAttribute("aria-pressed", String(b.getAttribute(attr) === value));
  }

  function setText(selector: string, text: string): void {
    for (const el of all(selector)) el.textContent = text;
  }

  function apply(): void {
    closeMenus();
    const active = doc.activeElement as HTMLElement | null;
    const focused = active?.getAttribute ? active.getAttribute("data-act") : null;
    const card = all("[data-set-win]").find((b) => b.getAttribute("data-set-win") === state.win);
    // one key for everything the choice drives: the picked day, else the card's period ("today" is the last day)
    const key = state.day ?? card?.getAttribute("data-key") ?? (state.win === "today" ? today : state.win);
    for (const b of all("[data-set-win]"))
      b.setAttribute("aria-pressed", String(state.day === null && b === card));
    bring(
      ".det[data-view]",
      { "data-view": key },
      () => views().details.get(key)?.(),
      () => all(".det[data-view]").at(-1),
      "afterend",
    );
    bring(
      ".tbl[data-view]",
      { "data-view": key, "data-tab": state.tab },
      () => views().tables.get(`${key}|${state.tab}`)?.(),
      () => all(".tbl[data-view]").at(-1),
      "afterend",
    );
    for (const d of all(".det[data-view]")) {
      d.hidden = d.getAttribute("data-view") !== key;
      if (d.hidden) continue;
      const title = d.getAttribute("data-title") ?? "";
      setText('[data-title-of="view"]', title);
      setText('[data-title-of="picked"]', title.charAt(0).toUpperCase() + title.slice(1));
      for (const fold of all(".det:not([hidden]) details[data-fold]") as HTMLDetailsElement[])
        fold.open = folds.has(fold.getAttribute("data-fold") ?? "");
    }
    applyRows(key);
    pressed("[data-set-metric]", "data-set-metric", state.metric);
    const range = shownRange();
    bring(
      ".values[data-range]",
      { "data-range": range },
      () => views().values.get(range)?.(),
      () => all(".values[data-range]").at(-1),
      "afterend",
    );
    bring(
      ".chart[data-metric]",
      { "data-metric": state.metric, "data-range": range },
      () => views().drawings.get(`${range}|${state.metric}`)?.(),
      () => all(".chart[data-metric]").at(-1),
      "afterend",
    );
    const opened: HTMLElement[] = [];
    for (const c of all(".chart[data-metric]")) {
      const was = c.hidden;
      c.hidden = !(c.getAttribute("data-metric") === state.metric && c.getAttribute("data-range") === range);
      if (was && !c.hidden) opened.push(c);
    }
    for (const t of all(".values[data-range]")) t.hidden = t.getAttribute("data-range") !== range;
    const length = chartLength(state.win);
    const last = lastPage(length);
    const end = addDays(today, -length * state.back);
    setText(
      '[data-title-of="chart"]',
      state.back === 0
        ? (RANGE_NAMES[cardRange(state.win)] ?? "")
        : `${dayShort(addDays(end, 1 - length), today)} – ${dayShort(end, today)}`,
    );
    for (const b of all('[data-act="page-prev"]') as HTMLButtonElement[]) b.disabled = state.back >= last;
    for (const b of all('[data-act="page-next"]') as HTMLButtonElement[]) b.disabled = state.back <= 0;
    // one page holds the whole history, or the bars are months: nothing to turn
    for (const b of all('[data-act="page-prev"], [data-act="page-next"]')) b.hidden = last === 0;
    pressed("[data-set-tab]", "data-set-tab", state.tab);
    markBars(card?.getAttribute("data-since") ?? today);
    for (const c of opened) scrollEnd(c);
    for (const c of all(".chart[data-metric]:not([hidden])")) showCurrent(c);
    for (const b of all('[data-act="prev"]') as HTMLButtonElement[]) b.disabled = dayBeside(-1) === undefined;
    for (const b of all('[data-act="next"]') as HTMLButtonElement[]) b.disabled = dayBeside(1) === undefined;
    // a step is a day: there is none between bars of months
    for (const b of all('[data-act="prev"], [data-act="next"]')) b.hidden = range === "12m";
    for (const b of all('[data-act="period"]')) b.hidden = state.day === null && state.back === 0;
    for (const el of all("#day-none")) el.hidden = state.day !== null || range === "12m";
    for (const el of all("#month-none")) el.hidden = state.day !== null || range !== "12m";
    setText(
      ".back-name",
      (card?.getAttribute("data-name") ?? "").replace(/^[TA]/, (c) => c.toLowerCase()),
    );
    for (const w of all(".week[data-week]")) w.hidden = w.getAttribute("data-week") !== state.week;
    applyWindow5();
    if (state.project !== null) bringProject(state.project);
    for (const p of all(".project-panel")) p.hidden = p.getAttribute("data-project") !== state.project;
    openName = state.project === null ? null : (views().names[Number(state.project)] ?? null);
    // an open project and the settings are views of their own: the page's blocks step aside (style.ts) until the way back
    mainEl()?.classList.toggle("viewing", state.project !== null || state.settings);
    mainEl()?.classList.toggle("viewing-settings", state.settings);
    for (const b of all('[data-act="settings"]')) {
      b.setAttribute("aria-expanded", String(state.settings));
      b.textContent = state.settings ? "Back" : "Settings";
    }
    applyPanels();
    // a button that was just disabled or hidden would drop the focus to the page: hand it to the nearest one left
    const pair = focused === null ? undefined : PAIRS[focused];
    if (pair !== undefined) {
      const gone = doc.querySelector<HTMLButtonElement>(`[data-act="${focused}"]`);
      const near = doc.querySelector<HTMLButtonElement>(`[data-act="${pair}"]`);
      if (gone?.disabled && near !== null && !near.disabled) near.focus();
    } else if (focused === "period" && state.day === null) {
      if (card !== undefined && card.closest("[hidden]") === null) card.focus();
      else {
        // the cards are hidden: the first control on show beside the button that went, else on the page
        const near = active?.closest("section") ?? null;
        const open = (all("button, summary") as HTMLButtonElement[]).filter(
          (b) =>
            !b.disabled &&
            b.closest("[hidden]") === null &&
            (b.tagName === "SUMMARY" || b.closest("details:not([open])") === null),
        );
        (open.find((b) => near?.contains(b)) ?? open[0])?.focus();
      }
    }
  }

  // the 5-hour window of the choice: its block, made when it is first picked, and its fold
  function applyWindow5(): void {
    const has = all(".w5[data-w5]").length;
    bring(
      ".w5[data-w5]",
      { "data-w5": state.window5 },
      () => views().windows.get(state.window5)?.(),
      () => all(".w5[data-w5]").at(-1),
      "afterend",
    );
    if (all(".w5[data-w5]").length > has) showScripted();
    for (const block of all(".w5[data-w5]")) block.hidden = block.getAttribute("data-w5") !== state.window5;
    for (const mark of all("[data-w5-of]")) mark.hidden = mark.getAttribute("data-w5-of") !== state.window5;
    for (const select of all("select[data-w5-pick]") as unknown as HTMLSelectElement[])
      select.value = state.window5;
    for (const fold of all("[data-w5-more]") as HTMLDetailsElement[]) fold.open = state.window5More;
  }

  // a session of a 5-hour window: the rows of its runs, made when it is first opened, under its own row
  function toggleRuns(button: HTMLElement): void {
    const id = button.getAttribute("aria-controls") ?? "";
    const body = doc.getElementById(id);
    if (body === null) return;
    bring(
      "[data-w5-run]",
      { "data-w5-run": id },
      () => views().windowRuns.get(id)?.(),
      () => body,
      "beforeend",
    );
    showScripted();
    body.hidden = !body.hidden;
    button.setAttribute("aria-expanded", String(!body.hidden));
  }

  /** What only works with the script is hidden in the markup until the script is there. */
  function showScripted(): void {
    for (const el of all("[data-js]")) el.hidden = false;
  }

  // the table of the choice: the block of its key and tab, its first rows or all of them, or the rows a search leaves
  function applyRows(key: string): void {
    const table = doc.getElementById("tables");
    let filtered = false;
    let found = -1;
    for (const block of all(".tbl[data-view]")) {
      block.hidden = !(
        block.getAttribute("data-view") === key && block.getAttribute("data-tab") === state.tab
      );
      if (block.hidden) continue;
      const rows = Number(block.getAttribute("data-rows") ?? "0");
      // the field stands in the row below the table: a table too short for that row is not filtered by a text out of sight
      const searching = query !== "" && state.tab === "projects" && rows > TOP;
      if (searching) filtered = true;
      if (searching) found = 0;
      for (const row of Array.from(block.querySelectorAll<HTMLElement>("tbody tr"))) {
        const name = row.querySelector("td")?.textContent ?? "";
        row.hidden = searching && name.toLowerCase().indexOf(query) < 0;
        if (searching && !row.hidden) found++;
      }
      const more = doc.getElementById("more-row");
      if (more !== null) more.hidden = rows <= TOP;
      const button = more?.querySelector<HTMLElement>(".more") ?? null;
      if (button !== null) {
        button.hidden = searching;
        button.textContent = allRows ? `Show the top ${TOP}` : `Show all ${rows}`;
      }
      const field = doc.getElementById("find");
      if (field !== null) field.hidden = state.tab !== "projects";
    }
    table?.classList.toggle("all", allRows || filtered);
    const none = doc.getElementById("find-none");
    if (none !== null) none.hidden = found !== 0;
  }

  // the bars of the choice: the picked day (its month among months); else the period's days, or only the newest bar when the
  // drawing is no longer than the period
  function markBars(since: string): void {
    const bars = Array.from(
      doc.querySelectorAll<HTMLElement>(".chart[data-metric]:not([hidden]) svg [data-tipday]"),
    );
    const first = doc
      .querySelector(".chart[data-metric]:not([hidden]) svg [data-date]")
      ?.getAttribute("data-date");
    const months = first?.length === 7;
    const newest = months ? today.slice(0, 7) : today;
    for (const bar of bars) {
      const own = bar.getAttribute("data-tipday") ?? "";
      const on =
        state.day !== null
          ? own === (months ? state.day.slice(0, 7) : state.day)
          : !months && first != null && since > first
            ? own >= since
            : own === newest;
      bar.classList.toggle("on", on);
      if (on && state.day !== null) bar.setAttribute("aria-current", "date");
      else bar.removeAttribute("aria-current");
    }
    const links = shownBars();
    roving(links.filter((a) => a.getAttribute("aria-current") === "date")[0] ?? links[links.length - 1]);
  }

  // what depends on the moment: the times as spans, and the parts that hold only between two instants
  function tick(): void {
    const now = clock();
    for (const el of all("[data-ago]")) {
      if (!el.hasAttribute("data-tip")) el.setAttribute("data-tip", el.textContent ?? "");
      const past = now - Date.parse(el.getAttribute("data-ago") ?? "");
      if (Number.isFinite(past))
        el.textContent = past < 60_000 ? "Updated just now" : `Updated ${spanText(past)} ago`;
    }
    for (const el of all("[data-in]")) {
      if (!el.hasAttribute("data-tip")) el.setAttribute("data-tip", el.textContent ?? "");
      const left = Date.parse(el.getAttribute("data-in") ?? "") - now;
      if (left > 0) el.textContent = `in ${spanText(left)}`;
    }
    // a day named in the text is "today" while it is
    const tz = mainEl()?.getAttribute("data-tz") ?? null;
    if (tz !== null) {
      for (const el of all("[data-on]")) {
        if (!el.hasAttribute("data-said")) el.setAttribute("data-said", el.textContent ?? "");
        const same = el.getAttribute("data-on") === localDay(new Date(now).toISOString(), tz);
        el.textContent = same ? "today" : el.getAttribute("data-said");
      }
    }
    for (const el of all("[data-after], [data-before]")) {
      const after = el.getAttribute("data-after");
      const before = el.getAttribute("data-before");
      const off =
        (after !== null && now < Date.parse(after)) || (before !== null && now >= Date.parse(before));
      el.hidden = off;
      // a part of a drawing has no `hidden` of its own: the style reads the attribute
      if (off) el.setAttribute("hidden", "");
      else el.removeAttribute("hidden");
    }
  }

  // a drawing wider than the screen opens at its newest bar
  function scrollEnd(chart: HTMLElement): void {
    const plot = chart.querySelector<HTMLElement>(".plot");
    if (plot !== null) plot.scrollLeft = plot.scrollWidth;
  }

  // and the picked day's bar is brought back into such a drawing when it stands outside what is in sight
  function showCurrent(chart: HTMLElement): void {
    const plot = chart.querySelector<HTMLElement>(".plot");
    const bar = chart.querySelector<HTMLElement>('[aria-current="date"]');
    if (plot === null || bar === null) return;
    const seen = plot.getBoundingClientRect();
    const own = bar.getBoundingClientRect();
    if (own.left < seen.left) plot.scrollLeft -= seen.left - own.left;
    else if (own.right > seen.right) plot.scrollLeft += own.right - seen.right;
  }

  // the bars of the drawing on show: the chart has one per figure, the script shows one
  function shownBars(): HTMLElement[] {
    return all(".chart[data-metric]:not([hidden]) svg a[data-day]");
  }

  // roving tabindex: the chart is one stop of the Tab key; the arrows move between its bars
  function roving(stop: HTMLElement | undefined): void {
    for (const a of all("svg a[data-day]")) a.setAttribute("tabindex", a === stop ? "0" : "-1");
  }

  function go(patch: Partial<State>, push: boolean): void {
    state = { ...state, ...patch };
    // another day or card brings its own page of the chart
    if ("day" in patch || "win" in patch) state.back = pageOf(state.day, state.win);
    const hash = build();
    if (useHash && hash !== readHash() && view !== null) {
      const url = view.location.pathname + view.location.search + (hash === "" ? "" : `#${hash}`);
      try {
        if (push) view.history.pushState(null, "", url);
        else view.history.replaceState(null, "", url);
      } catch {
        try {
          view.location.hash = hash;
        } catch {
          /* the view still changes, only the address does not */
        }
      }
    }
    apply();
  }

  /** The range of the chart of a card: `30`, `90` or `12m`. */
  function cardRange(win: string): string {
    const card = all("[data-set-win]").find((b) => b.getAttribute("data-set-win") === win);
    return card?.getAttribute("data-range") ?? "30";
  }

  /** What the drawing on show is known by: the range, and its page once it is not the newest. */
  function shownRange(): string {
    return state.back === 0 ? cardRange(state.win) : `${cardRange(state.win)}:${state.back}`;
  }

  /** The days of one page of a card's chart; 0 for the months, which have one page. */
  function chartLength(win: string): number {
    return Number(cardRange(win)) || 0;
  }

  /** The oldest page: the one with the first day of the history. */
  function lastPage(length: number): number {
    return length === 0 ? 0 : Math.floor(Math.max(0, days.length - 1) / length);
  }

  /** The page that holds a day; the newest for none. */
  function pageOf(day: string | null, win: string): number {
    const length = chartLength(win);
    const at = day === null ? -1 : days.indexOf(day);
    return length === 0 || at < 0 ? 0 : Math.floor((days.length - 1 - at) / length);
  }

  /** The day a step leads to. With none picked on an older page, the first step picks a day beside that page's end. */
  function dayBeside(by: number): string | undefined {
    if (state.day === null && state.back > 0) {
      const end = addDays(today, -chartLength(state.win) * state.back);
      const to = by < 0 ? end : addDays(end, 1);
      return days.indexOf(to) < 0 ? undefined : to;
    }
    return days[days.indexOf(state.day ?? today) + by];
  }

  // the chart's pager: one page older or newer; the picked day stays
  function turnPage(by: number): void {
    const to = state.back + by;
    if (to >= 0 && to <= lastPage(chartLength(state.win))) go({ back: to }, false);
  }

  function step(by: number): void {
    if (cardRange(state.win) === "12m") return;
    const to = dayBeside(by);
    if (to !== undefined) go({ day: to }, false);
  }

  // the week chart's pager: one week older or newer; the focus stays on a pager button of the week now shown
  function stepWeek(by: number): void {
    const to = weeks[weeks.indexOf(state.week) + by];
    if (to === undefined) return;
    go({ week: to }, false);
    // the block by comparing its attribute: a week_end is board text, never part of a selector
    const block = all(".week[data-week]").find((w) => w.getAttribute("data-week") === to) ?? null;
    const same =
      block?.querySelector<HTMLButtonElement>(`[data-act="${by < 0 ? "week-prev" : "week-next"}"]`) ?? null;
    const other =
      block?.querySelector<HTMLButtonElement>(`[data-act="${by < 0 ? "week-next" : "week-prev"}"]`) ?? null;
    const keep = same !== null && !same.disabled ? same : other;
    keep?.focus();
  }

  // a row of "Previous limit weeks": its week in the curve, the curve's top brought into view by the window (a deliberate
  // scroll on a row click only; a fake or old document may lack the calls)
  function showWeek(week: string | null): void {
    if (week === null || weeks.indexOf(week) < 0) return;
    go({ week }, false);
    const chart = doc.getElementById("limits-week");
    if (chart !== null) scrollToTop(chart);
  }

  function scrollToTop(el: HTMLElement): void {
    if (view === null || typeof view.scrollTo !== "function") return;
    view.scrollTo({ top: el.getBoundingClientRect().top + view.scrollY - 16 });
  }

  // the line under the chart that names the picked day: up to the table that shows it, or to the details without one
  function showPicked(): void {
    const section = (id: string): HTMLElement | null =>
      doc.querySelector<HTMLElement>(`section[data-panel="${id}"]`);
    const to = [section("tables"), section("details")].find((s) => s !== null && !s.hidden) ?? null;
    if (to === null) return;
    scrollToTop(to);
    if (!to.hasAttribute("tabindex")) to.setAttribute("tabindex", "-1");
    to.focus({ preventScroll: true });
  }

  // the week chart's compare week: shown, or hidden by a class on <html>
  function setWeekCompare(choice: string): void {
    root.classList.toggle("week-cmp-none", choice === "none");
    for (const box of all("input[data-week-cmp]") as HTMLInputElement[]) box.checked = choice !== "none";
  }

  function closeProject(): void {
    go({ project: null }, true);
    const back = opener !== null && !opener.closest("[hidden]") ? opener : doc.getElementById("tables");
    if (back !== null) {
      if (!back.hasAttribute("tabindex") && back.tagName !== "BUTTON") back.setAttribute("tabindex", "-1");
      back.focus();
    }
  }

  function toggleSettings(): void {
    go({ settings: !state.settings, project: null }, true);
  }

  function openProject(index: string | null, from: HTMLElement): void {
    if (index === null) return;
    opener = from;
    go({ project: index, settings: false }, true);
    bringProject(index)?.querySelector<HTMLElement>("h2")?.focus();
  }

  // a tick becomes a class on <html>, for the style decides what is shown before and after a re-render alike
  function setTicks(kind: "c" | "t", ids: string[], shown: string[], attr: string): void {
    for (const id of ids) {
      root.classList.toggle(`show-${kind}-${id}`, shown.indexOf(id) >= 0);
      root.classList.toggle(`hide-${kind}-${id}`, shown.indexOf(id) < 0);
    }
    for (const box of all(`input[${attr}]`) as HTMLInputElement[]) {
      box.checked = shown.indexOf(box.getAttribute(attr) ?? "") >= 0;
    }
  }

  function setColumns(shown: string[]): void {
    setTicks("c", [...COLUMNS_ON, ...COLUMNS_OFF], shown, "data-col");
  }

  function setTipColumns(shown: string[]): void {
    setTicks("t", TIPCOLS, shown, "data-tipcol");
  }

  function readList(key: string, allowed: string[], fallback: string[]): string[] {
    try {
      const raw = storage()?.getItem(key) ?? null;
      if (raw === null) return fallback;
      const list: unknown = JSON.parse(raw);
      return Array.isArray(list)
        ? list.filter((c): c is string => typeof c === "string" && allowed.indexOf(c) >= 0)
        : fallback;
    } catch {
      return fallback;
    }
  }

  function writeList(key: string, list: string[]): void {
    try {
      storage()?.setItem(key, JSON.stringify(list));
    } catch {
      /* the page works without it */
    }
  }

  // the View menu's panel choice. A hidden panel's section gets `hidden`; the box follows the section.
  function applyPanels(): void {
    const boxes = all("input[data-panel-toggle]") as HTMLInputElement[];
    const ids = boxes.map((b) => b.getAttribute("data-panel-toggle") ?? "");
    const off = hiddenPanels(storage(), ids);
    for (const box of boxes) {
      const id = box.getAttribute("data-panel-toggle") ?? "";
      box.checked = !off.has(id);
      const section = doc.querySelector<HTMLElement>(`section[data-panel="${id}"]`);
      if (section !== null) section.hidden = off.has(id);
    }
    // the line under the chart leads to what shows the picked day; with neither on the page there is nothing to lead to
    for (const el of all("#day-picked"))
      el.hidden = state.day === null || (off.has("tables") && off.has("details"));
    setText("[data-picked-in]", off.has("tables") ? "details" : "table");
    // the cards and the chart lead back from a day; without both, the header of the table does, or of the details
    const away = state.day !== null && off.has("periods") && off.has("chart");
    for (const b of all("[data-far]"))
      b.hidden = !(away && (b.getAttribute("data-far") === "tables" || off.has("tables")));
  }

  function closeMenus(): void {
    if (openMenu === null) return;
    openMenu.button.setAttribute("aria-expanded", "false");
    openMenu.menu.hidden = true;
    openMenu = null;
  }

  function toggleMenu(menu: HTMLElement | null, button: HTMLElement): void {
    if (menu === null) return;
    const wasOpen = openMenu !== null && openMenu.menu === menu && openMenu.button === button;
    closeMenus();
    if (wasOpen) return;
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    openMenu = { menu, button };
  }

  // two tooltips: a text one (the hovered element's data-tip) and the chart's, a prepared body per day (data-tipday)
  // The chart's stands beside its bar and ends with the chart, higher than the bar's top when it is taller than the chart: the
  // buttons under the chart stay in sight. With no room above it stands under those buttons.
  function place(box: DOMRect, el: HTMLElement, chart: Element | null): void {
    const width = doc.documentElement.clientWidth;
    let left: number;
    let top: number;
    if (chart !== null) {
      left = box.right + 8;
      if (left + el.offsetWidth > width - 8) left = box.left - el.offsetWidth - 8;
      const end = chart.getBoundingClientRect().bottom;
      const foot = doc.getElementById("day-foot")?.getBoundingClientRect();
      top = chartTipTop(box.top, el.offsetHeight, end, foot?.bottom ?? end);
    } else {
      left = box.left + box.width / 2 - el.offsetWidth / 2;
      top = box.top - el.offsetHeight - 8;
      if (top < 8) top = box.bottom + 8;
    }
    left = Math.max(8, Math.min(left, width - el.offsetWidth - 8));
    top = Math.max(8, Math.min(top, doc.documentElement.clientHeight - el.offsetHeight - 8));
    el.style.left = `${left + (view?.scrollX ?? 0)}px`;
    el.style.top = `${top + (view?.scrollY ?? 0)}px`;
  }

  function showTip(el: HTMLElement): void {
    const tip = doc.getElementById("tip");
    const daytip = doc.getElementById("daytip");
    const day = el.getAttribute("data-tipday");
    if (day !== null) {
      if (tip !== null) tip.hidden = true;
      if (daytip === null) return;
      let shown = false;
      bring(
        ".tipbody",
        { "data-day": day },
        () => views().tips.get(day)?.(),
        () => daytip,
        "beforeend",
      );
      for (const body of Array.from(daytip.children) as HTMLElement[]) {
        const own = body.getAttribute("data-day") === day;
        body.hidden = !own;
        if (own) shown = true;
      }
      daytip.hidden = !shown;
      if (shown) place(el.getBoundingClientRect(), daytip, el.closest(".plot") ?? el);
      return;
    }
    const text = el.getAttribute("data-tip");
    if (text === null || tip === null) return;
    if (daytip !== null) daytip.hidden = true;
    tip.textContent = text;
    tip.hidden = false;
    place(el.getBoundingClientRect(), tip, null);
  }

  function hideTips(): void {
    const tip = doc.getElementById("tip");
    const daytip = doc.getElementById("daytip");
    if (tip !== null) tip.hidden = true;
    if (daytip !== null) daytip.hidden = true;
  }

  function tipTarget(event: Event): HTMLElement | null {
    const target = event.target as HTMLElement | null;
    return target?.closest ? target.closest<HTMLElement>("[data-tip], [data-tipday]") : null;
  }

  doc.addEventListener("mouseover", (event) => {
    const el = tipTarget(event);
    if (el !== null) showTip(el);
  });
  doc.addEventListener("mouseout", (event) => {
    const el = tipTarget(event);
    const to = (event as MouseEvent).relatedTarget as Node | null;
    if (el !== null && !(to && el.contains(to))) hideTips();
  });
  doc.addEventListener("focusin", (event) => {
    const el = tipTarget(event);
    if (el !== null) showTip(el);
  });
  doc.addEventListener("focusout", hideTips);

  doc.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target?.closest) return;
    const viewButton = target.closest<HTMLElement>(".view");
    if (viewButton !== null) {
      toggleMenu(doc.getElementById("view-menu"), viewButton);
      return;
    }
    if (openMenu !== null && target.closest(".menu") === null) closeMenus();
    const link = target.closest<HTMLElement>("svg a[data-day]");
    if (link !== null) {
      event.preventDefault();
      go({ day: link.getAttribute("data-day") }, false);
      // what is above the chart changed its height: the tooltip would stay where the bar was, over the buttons
      hideTips();
      return;
    }
    if (target.closest('a[data-act="to-view"]') !== null) {
      // the address holds the page's view: the link's own jump would replace it
      event.preventDefault();
      showPicked();
      return;
    }
    const weekRow = target.closest<HTMLElement>("[data-set-week], tr[data-week]");
    if (weekRow !== null) {
      showWeek(weekRow.getAttribute("data-set-week") ?? weekRow.getAttribute("data-week"));
      return;
    }
    const button = target.closest<HTMLElement>("button");
    if (button === null) return;
    const act = button.getAttribute("data-act");
    if (act === "week-prev") stepWeek(-1);
    else if (act === "week-next") stepWeek(1);
    else if (act === "page-prev") turnPage(1);
    else if (act === "page-next") turnPage(-1);
    else if (act === "prev") step(-1);
    else if (act === "next") step(1);
    else if (act === "period") go({ day: null }, false);
    else if (act === "settings") toggleSettings();
    else if (act === "back") closeProject();
    else if (button.hasAttribute("data-set-win"))
      go({ win: button.getAttribute("data-set-win") ?? DEFAULT_PERIOD, day: null }, false);
    else if (button.hasAttribute("data-set-tab"))
      go({ tab: button.getAttribute("data-set-tab") ?? "projects" }, false);
    else if (button.hasAttribute("data-set-metric"))
      go({ metric: button.getAttribute("data-set-metric") ?? "cost" }, false);
    else if (button.hasAttribute("data-set-w5")) {
      go({ window5: button.getAttribute("data-set-w5") ?? "" }, false);
      // the button goes with the window it stood beside
      all("select[data-w5-pick]")[0]?.focus();
    } else if (button.hasAttribute("data-w5-family")) toggleRuns(button);
    else if (button.classList.contains("name")) openProject(button.getAttribute("data-project"), button);
    else if (button.classList.contains("more")) {
      allRows = !allRows;
      apply();
    }
  });

  doc.addEventListener("input", (event) => {
    const field = event.target as HTMLInputElement | null;
    if (field?.id !== "find") return;
    query = field.value.trim().toLowerCase();
    apply();
  });

  // an opened fold (tokens, comparisons) stays open from one period or day to the next; `toggle` does not bubble
  doc.addEventListener(
    "toggle",
    (event) => {
      const fold = event.target as HTMLDetailsElement | null;
      if (fold?.hasAttribute?.("data-w5-more")) {
        // also fired when the script itself opened it: then the choice is the same already
        if (fold.closest("[hidden]") === null && fold.open !== state.window5More)
          go({ window5More: fold.open }, false);
        return;
      }
      const name = fold?.getAttribute ? fold.getAttribute("data-fold") : null;
      if (fold === null || name === null || fold.closest("[hidden]") !== null) return;
      if (fold.open) folds.add(name);
      else folds.delete(name);
    },
    true,
  );

  function checkedOf(selector: string, attr: string): string[] {
    return (all(selector) as HTMLInputElement[])
      .filter((b) => b.checked)
      .map((b) => b.getAttribute(attr) ?? "");
  }

  doc.addEventListener("change", (event) => {
    const chosen = event.target as HTMLInputElement | null;
    if (!chosen?.matches) return;
    if (chosen.matches("select[data-w5-pick]")) {
      go({ window5: chosen.value }, false);
      return;
    }
    if (chosen.matches("input[data-panel-toggle]")) {
      const id = chosen.getAttribute("data-panel-toggle") ?? "";
      setPanelHidden(storage(), id, !chosen.checked);
      applyPanels();
      return;
    }
    if (chosen.matches("input[data-week-cmp]")) {
      const choice = chosen.checked ? "previous" : "none";
      setWeekCompare(choice);
      writeList(WEEKCMPSTORE, [choice]);
      return;
    }
    if (chosen.matches("input[data-tipcol]")) {
      const tips = checkedOf("input[data-tipcol]", "data-tipcol");
      setTipColumns(tips);
      writeList(TIPSTORE, tips);
      return;
    }
    if (!chosen.matches("input[data-col]")) return;
    const shown = checkedOf("input[data-col]", "data-col");
    setColumns(shown);
    writeList(
      STORE,
      COLUMNS_OFF.filter((c) => shown.indexOf(c) >= 0),
    );
    writeList(
      OFFSTORE,
      COLUMNS_ON.filter((c) => shown.indexOf(c) < 0),
    );
  });

  doc.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "Escape" && openMenu !== null) {
      const button = openMenu.button;
      closeMenus();
      button.focus();
      return;
    }
    if (event.key === "Escape" && state.project !== null) {
      closeProject();
      return;
    }
    if (event.key === "Escape" && state.settings) {
      toggleSettings();
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const target = event.target as HTMLElement | null;
    const bar = target?.closest ? target.closest<HTMLElement>("svg a[data-day]") : null;
    if (bar !== null) {
      const bars = shownBars();
      const near = bars[bars.indexOf(bar) + (event.key === "ArrowLeft" ? -1 : 1)];
      if (near !== undefined) {
        roving(near);
        near.focus();
        event.preventDefault();
      }
      return;
    }
    const mark = target?.closest ? target.closest<HTMLElement>("[data-w5-step]") : null;
    if (mark !== null) {
      const block = mark.closest(".w5");
      const marks = all("[data-w5-step]").filter((el) => el.closest(".w5") === block);
      const near = marks[marks.indexOf(mark) + (event.key === "ArrowLeft" ? -1 : 1)];
      if (near !== undefined) {
        for (const el of marks) el.setAttribute("tabindex", el === near ? "0" : "-1");
        near.focus();
      }
      event.preventDefault();
      return;
    }
    if (target?.closest?.("input, select, textarea, button, a, [contenteditable]")) return;
    if (state.project !== null || state.settings) return; // the days are out of sight
    step(event.key === "ArrowLeft" ? -1 : 1);
  });

  if (useHash)
    view?.addEventListener("hashchange", () => {
      state = parse();
      apply();
    });

  function refresh(): void {
    // a page of the chart that only followed the picked day follows it again: a new day moves what every page holds
    const followed = state.back === pageOf(state.day, state.win);
    today = mainEl()?.getAttribute("data-today") ?? today;
    days = [];
    const first = mainEl()?.getAttribute("data-first") ?? today;
    for (let day = first; day !== "" && day <= today; day = addDays(day, 1)) days.push(day);
    if (followed) state.back = pageOf(state.day, state.win);
    const blocks = all(".week[data-week]");
    weeks = blocks.map((w) => w.getAttribute("data-week") ?? "");
    weekNow =
      blocks.find((w) => w.hasAttribute("data-now"))?.getAttribute("data-week") ??
      weeks[weeks.length - 1] ??
      "";
    windows5 = all("select[data-w5-pick] option").map((o) => o.getAttribute("value") ?? "");
    root.classList.add("js");
    showScripted();
    applyPanels();
    for (const c of all(".chart:not([hidden])")) scrollEnd(c);
    const hiddenColumns = readList(OFFSTORE, COLUMNS_ON, []);
    setColumns([
      ...COLUMNS_ON.filter((c) => hiddenColumns.indexOf(c) < 0),
      ...readList(STORE, COLUMNS_OFF, []),
    ]);
    setTipColumns(readList(TIPSTORE, TIPCOLS, TIPCOLS));
    setWeekCompare(readList(WEEKCMPSTORE, WEEKCMP, ["previous"])[0] ?? "previous");
    const field = doc.getElementById("find") as HTMLInputElement | null;
    if (field !== null) field.value = query;
    tick();
    const keep = openName;
    state = parse();
    if (keep !== null) {
      // the project the viewer had open, found again by its name in the new HTML; gone: back to the list
      const at = views().names.indexOf(keep);
      state.project = at < 0 ? null : String(at);
    }
    apply();
  }

  const handle = { refresh };
  handles.set(doc, handle);
  (doc as unknown as Record<string, { refresh(): void }>)[HANDLE_KEY] = handle;
  try {
    doc.body.setAttribute("data-meter-bound", "");
  } catch {
    /* the handle map already guards a second call in this realm */
  }
  refresh();
  view?.setInterval?.(tick, 60_000);
  return handle;
}
