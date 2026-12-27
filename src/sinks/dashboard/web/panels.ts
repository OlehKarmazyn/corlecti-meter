import type { Slot } from "../../../contract/dashboard.js";
import { localDay } from "../../../rules/day.js";
import { runningWeek, weekReadAt } from "../../../rules/week.js";
import { TABLE_COLUMNS, TIP_FIGURES } from "./columns.js";
import { esc, stampText } from "./format.js";
import {
  limitsEnabledSetting,
  limitsNowPanel,
  limitsProductPanel,
  limitsStartPanel,
  limitsWeeksPanel,
} from "./limits.js";
import { markInline } from "./logo.js";
import type { PageInput, WeekView } from "./model.js";
import { chartPanel, detailsPanel, offeredFigures, periodCards } from "./parts.js";
import { DEFAULT_PERIOD, type PagePeriod, pagePeriods } from "./periods.js";
import { leavesLine, settingsPanel } from "./settings.js";
import { hostPanel, hostsOf, projectOrder, tablesPanel } from "./tables.js";
import { weekPanel } from "./week.js";
import { win5Panel } from "./window.js";

// The page's panels, in page order. Each one is independent: its `render` reads only `PageInput` and the format and parts
// helpers, never another panel's `render`; a panel whose tables are absent is not rendered at all (`isShown`).

/** Where a panel stands: the header, one of the page's blocks (two of them share a row with a neighbour), or a view of its own. */
export type PanelPlace = "top" | "hero" | "two" | "row" | "view";

/** One panel of the page. */
export interface Panel {
  id: string;
  /** the label in the View menu */
  title: string;
  /** listed in the View menu */
  switchable: boolean;
  place: PanelPlace;
  /** the tables the panel needs rows of */
  needs: Slot[];
  /** a condition on the data beyond the tables, when the tables are not enough */
  when?(input: PageInput): boolean;
  /** attributes of the panel's `<section>` after `data-panel` (the ids the script and the URL hash use) */
  attrs?: string;
  render(input: PageInput): string;
}

type Spec = Omit<Panel, "render">;

const IDS = [
  "header",
  "limits-now",
  "limits-start",
  "limits-week",
  "limits-window",
  "periods",
  "tables",
  "details",
  "chart",
  "limits-product",
  "limits-weeks",
  "hosts",
  "leaves",
  "projects",
  "settings",
] as const;
type PanelId = (typeof IDS)[number];

/** The table a refused slot names in the header. */
const SLOT_TITLES: Record<Slot, string> = {
  usage: "Usage by day",
  activity: "Activity by day",
  prompts: "Prompts by day",
  hours: "Requests by hour",
  limits: "Plan limits by week",
  limitsNow: "Plan limits now",
  limitCurve: "Plan limit by hour of week",
};
const SLOT_ORDER: readonly Slot[] = [
  "usage",
  "activity",
  "prompts",
  "hours",
  "limits",
  "limitsNow",
  "limitCurve",
];

const hasWeeks = (input: PageInput): boolean => (input.limitWeeks?.length ?? 0) > 0;

const SPECS: readonly (Spec & { id: PanelId })[] = [
  { id: "header", title: "Header", switchable: false, place: "top", needs: [] },
  {
    id: "limits-now",
    title: "Plan limits",
    switchable: true,
    place: "hero",
    needs: [],
    when: (input) =>
      (input.has.limitsNow && input.limits !== undefined) || (input.has.limits && hasWeeks(input)),
    attrs: 'id="limits" class="say"',
  },
  {
    id: "limits-start",
    title: "Plan limits: getting started",
    switchable: true,
    place: "hero",
    needs: [],
    // the local page only, with no limit row and no limit table refused
    when: (input) =>
      input.asOf.source === "ingest" &&
      !input.has.limits &&
      !input.has.limitsNow &&
      input.refused.limits === undefined &&
      input.refused.limitsNow === undefined &&
      input.refused.limitCurve === undefined,
    attrs: 'class="say"',
  },
  {
    id: "limits-week",
    title: "The week's curve",
    switchable: true,
    place: "hero",
    needs: ["limits"],
    when: hasWeeks,
    attrs: 'id="limits-week"',
  },
  {
    // local only: the local shell sets `windows`, the board never does
    id: "limits-window",
    title: "Where the 5-hour limit went",
    switchable: true,
    place: "row",
    needs: [],
    when: (input) => (input.windows?.length ?? 0) > 0,
    attrs: 'id="limits-window" class="block"',
  },
  { id: "periods", title: "Periods", switchable: true, place: "row", needs: ["usage"] },
  {
    id: "tables",
    title: "Projects and models",
    switchable: true,
    place: "two",
    needs: ["usage"],
    attrs: 'id="tables" class="block" tabindex="-1"',
  },
  {
    id: "details",
    title: "Details",
    switchable: true,
    place: "two",
    needs: ["usage"],
    attrs: 'class="block"',
  },
  {
    id: "chart",
    title: "Day by day",
    switchable: true,
    place: "row",
    needs: ["usage"],
    attrs: 'id="daily-cost" class="block"',
  },
  {
    id: "limits-product",
    title: "This week by product",
    switchable: true,
    place: "row",
    needs: ["limitsNow"],
    when: (input) => input.limits?.breakdown !== undefined,
    attrs: 'id="limits-product"',
  },
  {
    id: "limits-weeks",
    title: "Previous limit weeks",
    switchable: true,
    place: "row",
    needs: ["limits"],
    when: hasWeeks,
    attrs: 'id="limits-weeks"',
  },
  {
    id: "hosts",
    title: "Computers",
    switchable: true,
    place: "row",
    needs: ["usage"],
    when: (input) => hostsOf([input.last7, input.last30, ...input.days]).length > 1,
    attrs: 'id="hosts"',
  },
  // local only: the local shell sets `boards` and `settings`, the board never does, so the artifact has neither
  {
    id: "leaves",
    title: "What leaves this Mac",
    switchable: false,
    place: "row",
    needs: [],
    when: (input) => input.boards !== undefined,
  },
  {
    id: "projects",
    title: "Project details",
    switchable: false,
    place: "view",
    needs: ["usage"],
    when: (input) => projectOrder([input.last7, input.last30], input.days).length > 0,
  },
  {
    id: "settings",
    title: "Settings",
    switchable: false,
    place: "view",
    needs: [],
    when: (input) => (input.settings?.length ?? 0) > 0,
    attrs: 'id="settings" class="block"',
  },
];

/** Whether the page renders a panel: every table it needs has rows, and its own condition holds. */
export function isShown(spec: Spec, input: PageInput): boolean {
  return spec.needs.every((slot) => input.has[slot]) && (spec.when === undefined || spec.when(input));
}

/** A tick of the View menu. */
function tick(attr: string, id: string, label: string, on: boolean): string {
  return `<label><input type="checkbox" ${attr}="${id}"${on ? " checked" : ""}> ${esc(label)}</label>`;
}

function renderHeader(input: PageInput): string {
  const today = input.days[input.days.length - 1];
  const noUsage = [today?.period, input.last7.period, input.last30.period].every(
    (p) => p?.totals.requests === 0,
  );
  const empty = noUsage ? `<p class="empty">No usage yet. Run meter sync to read your sessions.</p>\n` : "";
  const place = ` · ${input.tz} · ${input.host}`;
  const read =
    input.lastIngestAt === null
      ? `<span>${esc(`data: never read — run meter sync${place}`)}</span>`
      : `<span data-ago="${esc(input.lastIngestAt)}">${esc(`Updated ${stampText(input.lastIngestAt, input.tz, today?.period.period ?? "")}${place}`)}</span>`;
  const refused = SLOT_ORDER.flatMap((slot) => {
    const reason = input.refused[slot];
    return reason === undefined
      ? []
      : [`<p class="note">${esc(`${SLOT_TITLES[slot]}: not shown (${reason})`)}</p>\n`];
  }).join("");
  const unread = Object.values(input.skipped).reduce((a, n) => a + n, 0);
  const offered = offeredFigures(input);
  const menu = `<div class="menu" id="view-menu" role="group" aria-label="What the page shows" hidden>
<fieldset><legend>In the day tooltip</legend>
${TIP_FIGURES.filter((f) => offered.includes(f))
  .map((f) => tick("data-tipcol", f.id, f.label, true))
  .join("\n")}
</fieldset>
<fieldset><legend>In the tables</legend>
${TABLE_COLUMNS.map((c) => tick("data-col", c.id, c.label, c.on)).join("\n")}
</fieldset>
<fieldset><legend>On the page</legend>
${SPECS.filter((spec) => spec.switchable && isShown(spec, input))
  .map((spec) => tick("data-panel-toggle", spec.id, spec.title, true))
  .join("\n")}
</fieldset>
</div>`;
  const settings = (input.settings?.length ?? 0) > 0;
  return `<header class="top">
<h1 class="brand">${markInline(26)}<span>Corlecti Meter</span></h1>
<div class="end muted"><span class="fresh" role="status" data-refresh-line hidden></span>${read}
<button type="button" class="btn view" aria-haspopup="true" aria-expanded="false" aria-controls="view-menu" data-js hidden>View</button>
${settings ? `<button type="button" class="btn" data-act="settings" aria-expanded="false" aria-controls="settings" data-js hidden>Settings</button>\n` : ""}${menu}
</div>
</header>
${empty}${refused}${unread > 0 ? `<p class="note">${esc(`Rows not read: ${unread}`)}</p>\n` : ""}`;
}

/** The periods with the one the page opens with. */
export function periodsOf(input: PageInput): { periods: PagePeriod[]; chosen: PagePeriod } {
  const periods = pagePeriods(input);
  return { periods, chosen: periods.find((p) => p.id === DEFAULT_PERIOD) as PagePeriod };
}

/** The moment the page's data is from. */
const momentOf = (input: PageInput): number => (input.asOf.at === null ? 0 : Date.parse(input.asOf.at));

const todayOf = (input: PageInput): string => input.days[input.days.length - 1]?.period.period ?? "";

/** Whether a week has requests on a day after the one of its last reading: use of the limit that no reading saw. */
function usedUnread(input: PageInput, week: WeekView): boolean {
  const readAt = weekReadAt(week);
  if (Number.isNaN(readAt)) return true;
  const from = localDay(new Date(readAt).toISOString(), input.tz);
  return input.days.some(
    ({ period }) => period.period > from && period.period < week.weekEnd && period.totals.requests > 0,
  );
}

const ordered = (input: PageInput): string[] => projectOrder([input.last7, input.last30], input.days);

const RENDER: Record<PanelId, (input: PageInput) => string> = {
  header: renderHeader,
  "limits-now": (input) => limitsNowPanel(input.limits, input.limitWeeks, input.tz, momentOf(input)),
  "limits-start": (input) => limitsStartPanel(limitsEnabledSetting(input.settings), input.statusLine),
  "limits-week": (input) => weekPanel(input.limitWeeks ?? [], input.tz, momentOf(input), input.limits),
  "limits-window": (input) => win5Panel(input.windows ?? [], input.tz, todayOf(input), momentOf(input)),
  periods: (input) => {
    const { periods, chosen } = periodsOf(input);
    return periodCards(periods, chosen);
  },
  tables: (input) => {
    const { periods, chosen } = periodsOf(input);
    return tablesPanel(input, periods, chosen, new Map(ordered(input).map((name, i) => [name, i])));
  },
  details: (input) => {
    const { periods, chosen } = periodsOf(input);
    return detailsPanel(input, periods, chosen);
  },
  chart: (input) => {
    const { periods, chosen } = periodsOf(input);
    return chartPanel(input, periods, chosen);
  },
  "limits-product": (input) =>
    input.limits?.breakdown === undefined ? "" : limitsProductPanel(input.limits.breakdown, input.tz),
  "limits-weeks": (input) =>
    limitsWeeksPanel(
      input.limitWeeks ?? [],
      todayOf(input),
      runningWeek(input.limits, input.limitWeeks, input.tz) ??
        runningWeek(undefined, input.limitWeeks, input.tz),
      (week) => usedUnread(input, week),
    ),
  hosts: (input) => hostPanel(input.last7, input.last30),
  leaves: (input) => leavesLine(input.boards ?? []),
  // a project's page is made when it is opened (views.ts)
  projects: () => "",
  settings: (input) => settingsPanel(input.settings ?? [], input.boards ?? []),
};

/** The panels in page order. The header's menu reads the panels' specs (`SPECS`), never another panel's `render`. */
export const PANELS: readonly Panel[] = SPECS.map((spec) => ({ ...spec, render: RENDER[spec.id] }));
