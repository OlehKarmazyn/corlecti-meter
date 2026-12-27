import type { PeriodObject } from "../../src/contract/period.js";
import type { StatusLimits } from "../../src/contract/status.js";
import { localDocument } from "../../src/sinks/dashboard/local.js";
import { model, type PageInput, type WeekView } from "../../src/sinks/dashboard/web/model.js";
import { unpackData } from "../../src/sinks/dashboard/web/pack.js";
import { renderPage } from "../../src/sinks/dashboard/web/page.js";
import { type PageViews, pageViews } from "../../src/sinks/dashboard/web/views.js";

// A literal way to build a `PageInput` for the page tests: the windows as period objects with their prompts, the way the
// old rollup-fed page was given them. The production path is rows -> `model()` (parity tests); these tests are about what
// the panels and the document do with a given `PageInput`, so they state it directly.

/** A window of the page: its period object and its prompts per project and per model. */
export interface WindowData {
  period: PeriodObject;
  prompts: ReadonlyMap<string, number>;
  /** `""` for the prompts no request answered */
  modelPrompts: ReadonlyMap<string, number>;
}

export interface DashboardInput {
  days: WindowData[];
  last7: WindowData;
  last30: WindowData;
  months: PeriodObject[];
  generatedAt: string;
  lastIngestAt: string | null;
  tz: string;
  host: string;
  limits?: StatusLimits;
  /** the weeks as the page shows them (days already in the page's zone) */
  limitWeeks?: WeekView[];
}

export function pageInput(input: DashboardInput): PageInput {
  return {
    days: input.days,
    last7: input.last7,
    last30: input.last30,
    months: input.months,
    lastIngestAt: input.lastIngestAt,
    tz: input.tz,
    host: input.host,
    ...(input.limits === undefined ? {} : { limits: input.limits }),
    ...(input.limitWeeks === undefined ? {} : { limitWeeks: input.limitWeeks }),
    has: {
      usage: true,
      activity: true,
      prompts: true,
      hours: true,
      limits: input.limitWeeks !== undefined,
      limitsNow: input.limits !== undefined,
      limitCurve: false,
    },
    asOf: { source: "ingest", at: input.lastIngestAt },
    skipped: {},
    refused: {},
  };
}

/** The page of an input with every part a viewer can reach in it: what the script asks for later stands in its own place. */
export function wholePage(input: PageInput): string {
  return withParts(renderPage(input), input);
}

function withParts(html: string, input: PageInput): string {
  const views = pageViews(input);
  const put = (page: string, before: RegExp, name: Exclude<keyof PageViews, "names">): string => {
    const later = [...views[name].values()].map((make) => make());
    // the part on show is in the page already, without its `hidden`
    const parts = later.filter((part) => !page.includes(part)).map((part) => `${part}\n`);
    return page.replace(before, (found) => `${found}${parts.join("")}`);
  };
  let page = html;
  page = put(
    page,
    /<section data-panel="details"[\s\S]*?<div class="in">\n<div class="det"[\s\S]*?\n(?=<\/div>\n?<\/section>)/,
    "details",
  );
  page = put(page, /<section data-panel="tables"[\s\S]*?(?=<p class="empty" id="find-none")/, "tables");
  page = put(page, /<section data-panel="chart"[\s\S]*?(?=<div class="daytip")/, "drawings");
  page = put(
    page,
    /<section data-panel="chart"[\s\S]*?<summary>Values as a table<\/summary>[\s\S]*?(?=<\/details>)/,
    "values",
  );
  page = put(page, /id="daytip" role="tooltip" hidden>/, "tips");
  return put(page, /<section data-panel="projects">/, "projects");
}

/** A written page with every part a viewer can reach, made from the rows that the page itself carries. */
export function wholeDocument(document: string): string {
  const packed = /<script type="application\/json" id="meter-data">([^<]*)<\/script>/.exec(document)?.[1];
  if (packed === undefined) throw new Error("the page carries no rows");
  return withoutScript(withParts(document, model(unpackData(packed))));
}

/** The whole local document of a literal input, with every part a viewer can reach. */
export function renderDashboard(input: DashboardInput): string {
  const page = pageInput(input);
  return withParts(localDocument(page, "{}"), page);
}

/**
 * The document with the script's text taken out. The bundle carries the renderer's own code and strings (a data-URI
 * `xmlns`, the footer URL, `hidden`), so a test about the markup reads the page without it; the script has tests of its own.
 */
export function withoutScript(document: string): string {
  return document
    .replace(/<script type="application\/json"[^>]*>[^<]*<\/script>\n?/, "")
    .replace(/<script>[\s\S]*<\/script>/, "<script></script>");
}
