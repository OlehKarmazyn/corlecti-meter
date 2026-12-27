import type { PageInput } from "./model.js";
import { periodsOf } from "./panels.js";
import { chartParts, detailsParts, type Parts } from "./parts.js";
import { projectOrder, projectParts, tablesParts } from "./tables.js";
import { win5Blocks, win5Runs } from "./window.js";

// What the page holds beyond its first screen. A year has some three hundred days, and each has details, two tables and a
// tooltip; written out they were most of the file. The page is written with what it opens with, and the script asks here for
// the rest when it is wanted: the same renderers over the same rows, so a figure cannot differ. Pure, like the panels.

/** The parts of the page that are made on demand; the keys are the attributes of the parts themselves. */
export interface PageViews {
  /** by `data-view`: a period's id or a day */
  details: Parts;
  /** by `<data-view>|<data-tab>` */
  tables: Parts;
  /** by `<data-range>|<data-metric>` */
  drawings: Parts;
  /** by `data-range`: the values of an older page of the chart, as a table */
  values: Parts;
  /** by `data-day`: a day or a month */
  tips: Parts;
  /** by `data-project` */
  projects: Parts;
  /** by `data-w5`: the start of a 5-hour window */
  windows: Parts;
  /** by the id of the table body they belong in: the sessions of one family of a window */
  windowRuns: Parts;
  /** the projects' names; the place of a name is its `data-project` */
  names: readonly string[];
}

export const NO_VIEWS: PageViews = {
  details: new Map(),
  tables: new Map(),
  drawings: new Map(),
  values: new Map(),
  tips: new Map(),
  projects: new Map(),
  windows: new Map(),
  windowRuns: new Map(),
  names: [],
};

export function pageViews(input: PageInput): PageViews {
  const { periods, chosen } = periodsOf(input);
  const names = projectOrder([input.last7, input.last30], input.days);
  const windows = input.windows ?? [];
  const today = input.days.at(-1)?.period.period ?? "";
  const chart = chartParts(input, periods, chosen);
  return {
    details: detailsParts(input, periods, chosen),
    tables: tablesParts(input, periods, chosen, new Map(names.map((name, i) => [name, i]))),
    drawings: chart?.drawings ?? NO_VIEWS.drawings,
    values: chart?.values ?? NO_VIEWS.values,
    tips: chart?.tips ?? NO_VIEWS.tips,
    projects: projectParts(
      input.days,
      names,
      input.has.prompts,
      input.folders,
      input.asOf.at === null ? "unknown" : (input.skipped.usage ?? 0) > 0 ? "skipped" : "sum",
    ),
    windows: win5Blocks(windows, input.tz, today),
    windowRuns: win5Runs(windows, input.tz, today),
    names,
  };
}
