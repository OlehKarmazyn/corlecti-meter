import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type { PeriodDay, PeriodObject, PeriodRow } from "../../src/contract/period.js";
import { bundleSource } from "../../src/sinks/dashboard/bundle.js";
import { hostPanel } from "../../src/sinks/dashboard/web/tables.js";
import { pageViews } from "../../src/sinks/dashboard/web/views.js";
import { day, period, row } from "./fixtures.js";
import {
  type DashboardInput,
  pageInput,
  renderDashboard,
  type WindowData,
  wholePage,
  withoutScript,
} from "./page-input.js";

// the bundled script, its whitespace collapsed: the checks below pin what the script does, not how tsc lays it out
const SCRIPT = bundleSource().replace(/\s+/g, " ");

function totals(over: Partial<PeriodObject["totals"]>): PeriodObject["totals"] {
  return { ...period().totals, ...over };
}

function hours(at: number, requests: number): number[] {
  return Array.from({ length: 24 }, (_, h) => (h === at ? requests : 0));
}

function win(
  p: PeriodObject,
  prompts: [string, number][] = [],
  modelPrompts: [string, number][] = [],
): WindowData {
  return { period: p, prompts: new Map(prompts), modelPrompts: new Map(modelPrompts) };
}

const ALPHA = "alpha";
const EVIL = "<img src=x onerror=1>";

function dayPeriod(date: string, over: Partial<PeriodObject>): PeriodObject {
  return period({ kind: "day", period: date, ...over });
}

/** Three days of history: 10-07 has no usage, 10-08 and 10-09 (today) do; the windows sit on top. */
function rich(): { today: PeriodObject; last7: PeriodObject; last30: PeriodObject } {
  const today = dayPeriod("2026-10-09", {
    totals: totals({
      cost_usd: 12.34,
      requests: 40,
      prompts: 7,
      sessions: 3,
      tokens: { input: 1000, output: 2500, cache_read: 3_000_000, cache_write: 400 },
    }),
    trend: { previous_period: "2026-10-08", cost_usd: 8, requests: 20, cost_change_pct: 54.3 },
    rows: [
      row({
        project: ALPHA,
        model: "claude-opus-5-5",
        cost_usd: 10,
        requests: 30,
        input: 700,
        output: 2000,
        cache_read: 2_000_000,
        cache_write: 300,
      }),
      row({
        project: EVIL,
        model: "claude-haiku-4",
        cost_usd: 2.34,
        requests: 10,
        input: 300,
        output: 500,
        cache_read: 1_000_000,
        cache_write: 100,
      }),
    ],
    days: [{ ...day("2026-10-09"), cost_usd: 12.34, requests: 40, by_hour: hours(14, 40) }],
  });
  const last7 = period({
    kind: "last7",
    period: "2026-10-03",
    totals: totals({ cost_usd: 1234.5, requests: 300, prompts: 50, sessions: 12 }),
    trend: { previous_period: "2026-09-26", cost_usd: 1098.1, requests: 200, cost_change_pct: 12.4 },
    rows: [
      row({ project: ALPHA, cost_usd: 1200, requests: 280 }),
      row({ project: EVIL, cost_usd: 34.5, requests: 20 }),
    ],
    days: [
      { ...day("2026-10-08"), by_hour: hours(9, 10) },
      { ...day("2026-10-09"), by_hour: hours(14, 4) },
    ],
  });
  const last30 = period({
    kind: "last30",
    period: "2026-09-10",
    totals: totals({
      cost_usd: 100,
      requests: 1000,
      prompts: 200,
      sessions: 30,
      tokens: { input: 100, output: 200, cache_read: 300, cache_write: 400 },
    }),
    trend: { previous_period: "2026-08-11", cost_usd: 125, requests: 900, cost_change_pct: -20 },
    rows: [
      row({ project: ALPHA, model: "claude-opus-5-5", cost_usd: 75, requests: 600 }),
      row({ project: EVIL, model: "claude-haiku-4", cost_usd: 25, requests: 400 }),
    ],
    days: [
      { ...day("2026-10-07"), cost_usd: 10 },
      { ...day("2026-10-08"), cost_usd: null },
      { ...day("2026-10-09"), cost_usd: 30 },
    ],
  });
  return { today, last7, last30 };
}

const YESTERDAY_ROWS: PeriodRow[] = [
  row({
    project: ALPHA,
    model: "claude-opus-5-5",
    cost_usd: 8,
    requests: 20,
    input: 50,
    output: 60,
    cache_read: 70,
    cache_write: 80,
  }),
];

function yesterday(): PeriodObject {
  return dayPeriod("2026-10-08", {
    totals: totals({ cost_usd: 8, requests: 20, prompts: 3, sessions: 2 }),
    trend: { previous_period: "2026-10-07", cost_usd: 0, requests: 0, cost_change_pct: null },
    rows: YESTERDAY_ROWS,
    days: [{ ...day("2026-10-08"), cost_usd: 8, requests: 20, by_hour: hours(9, 20) }],
  });
}

function idle(date: string): PeriodObject {
  return dayPeriod(date, {
    totals: totals({
      cost_usd: 0,
      requests: 0,
      prompts: 0,
      sessions: 0,
      projects: 0,
      tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
    }),
    trend: { previous_period: "2026-10-06", cost_usd: 0, requests: 0, cost_change_pct: null },
    rows: [],
    days: [],
  });
}

type Over = Partial<ReturnType<typeof rich>> & {
  lastIngestAt?: string | null;
  days?: WindowData[];
  last7Prompts?: [string, number][];
  last30Prompts?: [string, number][];
  last30Models?: [string, number][];
  months?: PeriodObject[];
};

function input(over: Over = {}): DashboardInput {
  const { today, last7, last30 } = { ...rich(), ...over };
  return {
    days: over.days ?? [
      win(idle("2026-10-07")),
      win(yesterday(), [[ALPHA, 3]]),
      win(today, [
        [ALPHA, 5],
        [EVIL, 2],
      ]),
    ],
    last7: win(
      last7,
      over.last7Prompts ?? [
        [ALPHA, 40],
        [EVIL, 10],
      ],
    ),
    last30: win(
      last30,
      over.last30Prompts ?? [
        [ALPHA, 150],
        [EVIL, 50],
      ],
      over.last30Models ?? [],
    ),
    months: over.months ?? [],
    generatedAt: "2026-10-09T12:00:00Z",
    lastIngestAt: over.lastIngestAt === undefined ? "2026-10-09T11:30:00Z" : over.lastIngestAt,
    tz: "UTC",
    host: "testhost",
  };
}

function html(over: Over = {}): string {
  return withoutScript(renderDashboard(input(over)));
}

function section(page: string, id: string): string {
  const start = page.indexOf(`id="${id}"`);
  const next = page.indexOf("<section", start + 1);
  return page.slice(start, next === -1 ? undefined : next);
}

/** One table: `view` is a period's id or a day's date. */
function block(page: string, view: string, tab: "projects" | "models"): string {
  const at = page.indexOf(`data-view="${view}" data-tab="${tab}"`);
  assert.ok(at >= 0, `${view} ${tab}`);
  const next = page.indexOf(" data-tab=", at + view.length + tab.length + 26);
  return page.slice(at, next === -1 ? page.indexOf("</section>", at) : next);
}

function text(fragment: string): string {
  return fragment
    .replace(/<[^>]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

/** The cells of every row of a part of a table (`tbody` or `tfoot`) as plain text. */
function rows(fragment: string, part: "tbody" | "tfoot"): string[][] {
  const start = fragment.indexOf(`<${part}>`);
  assert.ok(start >= 0, part);
  const body = fragment.slice(start, fragment.indexOf(`</${part}>`, start));
  return [...body.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)].map((m) =>
    [...(m[1] ?? "").matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/gs)].map((c) => text(c[1] ?? "")),
  );
}

/** One drawing of the 30-day chart: the chart has one per figure of its Y axis switch. */
function chart(page: string, metric: string): string {
  const start = page.indexOf(`<div class="chart" data-metric="${metric}"`);
  assert.ok(start >= 0, metric);
  return page.slice(start, page.indexOf("</svg>", start));
}

/** The details of a period or a day. */
function details(page: string, view: string): string {
  const start = page.indexOf(`<div class="det" data-view="${view}"`);
  assert.ok(start >= 0, view);
  const next = page.indexOf('<div class="det"', start + 1);
  return page.slice(start, next === -1 ? page.indexOf("</section>", start) : next);
}

/** The tooltip body of a day or a month. */
function tipOf(page: string, key: string): string {
  const start = page.indexOf(`<div class="tipbody" data-day="${key}" hidden>`);
  assert.ok(start >= 0, key);
  return page.slice(start, page.indexOf("</div>\n", start));
}

/** The card of a period. */
function card(page: string, id: string): string {
  const start = page.indexOf(`data-set-win="${id}"`);
  assert.ok(start >= 0, id);
  return text(
    page.slice(page.indexOf(">", start) + 1, page.indexOf("</button>", start)).replaceAll("</span>", "|"),
  );
}

test("the page has exactly one script that runs, and the CSP names its sha256", () => {
  const page = renderDashboard(input());
  assert.equal(withoutScript(page).match(/<script/g)?.length, 1);
  assert.equal(page.match(/<script type="application\/json" id="meter-data">/g)?.length, 1);
  assert.ok(!/<\/script/.test(page.match(/<script>([\s\S]*)<\/script>/)?.[1] ?? ""));
  const script = renderDashboard(input()).match(/<script>([\s\S]*)<\/script>/);
  assert.ok(script);
  const sha = createHash("sha256")
    .update(script[1] ?? "")
    .digest("base64");
  assert.ok(
    page.includes(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${sha}'; img-src data:; font-src data:">`,
    ),
  );
});

test("the page holds one URL, the family footer link, and no import, no url() but the two embedded fonts, no network call or way to inject markup", () => {
  // the whole document, script included: the script carries the one data-URI namespace of the logo and nothing else
  // and the only url() is an embedded font: a data: address, which asks no server
  const page = renderDashboard(input())
    .replaceAll("http://www.w3.org/2000/svg", "")
    .replace(/url\(data:font\/woff2;base64,[A-Za-z0-9+/=]+\)/g, "");
  for (const banned of [
    "http://",
    "@import",
    "url(",
    "fetch(",
    "XMLHttpRequest",
    "innerHTML",
    "eval(",
    "onclick=",
    "onerror=",
  ]) {
    assert.ok(!page.replace(/&lt;img src=x onerror=1&gt;/g, "").includes(banned), banned);
  }
  assert.ok(page.includes("addEventListener"));
});

test("the only URL in the page is the allowlisted https://corlecti.com, as the footer's <a href>", () => {
  const page = html();
  assert.deepEqual(page.match(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+/gi), ["https://corlecti.com"]);
  assert.deepEqual(
    page
      .match(/ (?:href|src|action|poster|srcset)="[^"]*"/g)
      ?.filter((a) => !a.includes('"data:') && !a.includes('"#')),
    [' href="https://corlecti.com"'],
  );
  assert.ok(
    page.includes(
      '<footer class="family">Corlecti Meter — a <a href="https://corlecti.com" target="_blank" rel="noopener noreferrer">Corlecti</a> tool</footer>',
    ),
  );
  assert.ok(page.indexOf('<footer class="family">') > page.indexOf("</section>"));
  assert.ok(page.indexOf('<footer class="family">') < page.indexOf("</main>"));
  assert.ok(!page.includes('<link rel="stylesheet"'));
});

test("a project name is escaped everywhere, including data- and aria- attributes, and no path appears", () => {
  const page = html();
  assert.ok(page.includes("&lt;img src=x onerror=1&gt;"));
  assert.ok(page.includes('data-name="&lt;img src=x onerror=1&gt;"'));
  assert.ok(!page.includes("<img"));
  assert.ok(!page.includes("/work/"));
  assert.ok(!/ [a-z-]+="[^"]*<img/.test(page));
});

test("the dark and light token blocks carry the approved values", () => {
  const page = html();
  for (const token of [
    "--ground:#0d1014",
    "--surface:#151a21",
    "--text:#e8ebf0",
    "--accent-mark:#f0b34a",
    "--past:#6fb8ad",
    "--hot:#ff7b5c",
    "--ground:#eceef1",
    "--surface:#ffffff",
    "--text:#14181e",
    "--accent-mark:#b87a10",
    "--past:#1f766b",
    "--hot:#b3321f",
  ]) {
    assert.ok(page.includes(token), token);
  }
  assert.ok(page.includes("@media (prefers-color-scheme: light)"));
});

test("an empty store still renders, with n/a and the empty-state line", () => {
  const empty = (kind: "day" | "last7" | "last30"): PeriodObject => ({
    ...idle("2026-10-09"),
    kind,
    totals: totals({
      cost_usd: null,
      requests: 0,
      prompts: 0,
      sessions: 0,
      projects: 0,
      tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
    }),
  });
  const page = withoutScript(
    renderDashboard({
      days: [win(empty("day"))],
      last7: win(empty("last7")),
      last30: win(empty("last30")),
      months: [],
      generatedAt: "2026-10-09T12:00:00Z",
      lastIngestAt: null,
      tz: "UTC",
      host: "testhost",
    }),
  );
  assert.ok(page.includes("No usage yet. Run meter sync to read your sessions."));
  assert.match(card(page, "today"), /^Today\|n\/a\|/);
  assert.match(card(page, "last12m"), /^12 months\|n\/a\|/);
  assert.ok(!page.includes("$0"));
});

test("a page without any day is refused", () => {
  assert.throws(() => renderDashboard({ ...input(), days: [] }), /at least one day/);
});

function slot(page: string, date: string): number {
  const found = page.match(new RegExp(`data-date="${date}" x="([0-9.]+)"`));
  assert.ok(found, date);
  return Number(found[1]);
}

test("the daily chart has 30 slots, and a missing day is an empty slot", () => {
  const { last30 } = rich();
  const sparse = {
    ...last30,
    days: [
      { ...day("2026-09-21"), cost_usd: 5 },
      { ...day("2026-10-01"), cost_usd: 6 },
      { ...day("2026-10-09"), cost_usd: 7 },
    ],
  };
  const page = html({ last30: sparse });
  assert.equal(chart(page, "cost").match(/data-date="/g)?.length, 30);
  assert.equal(slot(page, "2026-10-01") - slot(page, "2026-09-21"), 240);
});

test("a daily chart without any day gives a line, not an empty drawing", () => {
  const { last30 } = rich();
  const daily = section(html({ last30: { ...last30, days: [] } }), "daily-cost");
  assert.ok(daily.includes("No daily data yet."));
  assert.ok(!daily.includes("<svg"));
});

test("a store never read says so instead of a time", () => {
  const page = html({ lastIngestAt: null });
  assert.ok(page.includes("data: never read — run meter sync · UTC · testhost"));
});

test("the 90-day project table sums the day rows of the history, with a share of the cost per row", () => {
  const ninety = block(html(), "last90", "projects");
  assert.deepEqual(rows(ninety, "tbody"), [
    ["alpha", "88%", "$18.00", "8", "50", "750", "≥ 2K", "2.0M", "380"],
    [EVIL, "12%", "$2.34", "2", "10", "300", "≥ 500", "1.0M", "100"],
  ]);
  assert.deepEqual(rows(ninety, "tfoot"), [["Total", "", "$20.34", "10", "60", "1K", "≥ 3K", "3.0M", "800"]]);
});

test("the 90-day model table sums the day rows by model", () => {
  const ninety = block(html(), "last90", "models");
  assert.deepEqual(rows(ninety, "tbody"), [
    ["claude-opus-5-5", "88%", "$18.00", "0", "50", "750", "≥ 2K", "2.0M", "380"],
    ["claude-haiku-4", "12%", "$2.34", "0", "10", "300", "≥ 500", "1.0M", "100"],
  ]);
});

test("a day 100 days back is in the 12-month table and not in the 90-day one", () => {
  const { today } = rich();
  const old = dayPeriod("2026-07-01", {
    totals: totals({ cost_usd: 1, requests: 10, prompts: 0 }),
    rows: [row({ project: "old", cost_usd: 1, requests: 10 })],
  });
  const page = html({ days: [win(old), win(today)] });
  const year = block(page, "last12m", "projects");
  assert.ok(details(page, "last12m").includes('data-title="all history, since 1 Jul"'));
  assert.ok(rows(year, "tbody").some((r) => r[0] === "old" && r[2] === "$1.00"));
  assert.ok(!rows(block(page, "last90", "projects"), "tbody").some((r) => r[0] === "old"));
});

test("an unknown cost has no share, never a guessed 0%", () => {
  const { last30 } = rich();
  const unknown = {
    ...last30,
    totals: { ...last30.totals, cost_usd: null },
    rows: last30.rows.map((r) => ({ ...r, cost_usd: null })),
  };
  const month = block(html({ last30: unknown, last30Prompts: [] }), "last30", "projects");
  assert.deepEqual(
    rows(month, "tbody").map((r) => [r[0], r[1], r[2]]),
    [
      [EVIL, "—", "n/a"],
      ["alpha", "—", "n/a"],
    ],
  );
});

test("a project table has the owner's columns, prompts per project, and a footer equal to the window's card", () => {
  const today = block(html(), "2026-10-09", "projects");
  assert.ok(
    today.includes(
      '<th scope="col">Project</th><th scope="col">Share</th><th scope="col">Cost</th><th scope="col">Prompts</th><th scope="col">Requests</th><th scope="col">Input</th><th scope="col">Output</th>',
    ),
  );
  assert.deepEqual(rows(today, "tbody"), [
    ["alpha", "81%", "$10.00", "5", "30", "700", "≥ 2K", "2.0M", "300"],
    [EVIL, "19%", "$2.34", "2", "10", "300", "≥ 500", "1.0M", "100"],
  ]);
  assert.deepEqual(rows(today, "tfoot"), [["Total", "", "$12.34", "7", "40", "1K", "≥ 3K", "3.0M", "400"]]);
  assert.ok(card(html(), "today").startsWith("Today|$12.34|"));
});

test("a model table has a prompts column, prompts per model, and a footer that sums the window", () => {
  const page = html({
    last30Models: [
      ["claude-opus-5-5", 150],
      ["claude-haiku-4", 40],
      ["", 10],
    ],
  });
  const month = block(page, "last30", "models");
  assert.ok(
    month.includes(
      '<th scope="col">Model</th><th scope="col">Share</th><th scope="col">Cost</th><th scope="col">Prompts</th><th scope="col">Requests</th>',
    ),
  );
  assert.deepEqual(rows(month, "tbody"), [
    ["claude-opus-5-5", "75%", "$75.00", "150", "600", "100", "≥ 200", "300", "400"],
    ["claude-haiku-4", "25%", "$25.00", "40", "400", "100", "≥ 200", "300", "400"],
    ["prompts without a reply", "0%", "$0.00", "10", "0", "0", "0", "0", "0"],
  ]);
  assert.deepEqual(rows(month, "tfoot"), [
    ["Total", "", "$100.00", "200", "1,000", "100", "≥ 200", "300", "400"],
  ]);
});

test("a project name is a button that opens its drill-down by row index, never by name", () => {
  const page = html();
  assert.ok(page.includes('<button type="button" class="name" data-project="0">alpha</button>'));
  assert.ok(
    page.includes('<button type="button" class="name" data-project="1">&lt;img src=x onerror=1&gt;</button>'),
  );
  assert.ok(!page.includes('data-project="alpha"'));
});

test("the placeholder model 'unplaced' with no requests and no cost is not listed; with a cost it says so", () => {
  const { last30 } = rich();
  const zero = row({
    model: "unplaced",
    cost_usd: 0,
    requests: 0,
    input: 0,
    output: 0,
    cache_read: 0,
    cache_write: 0,
  });
  const quiet = block(html({ last30: { ...last30, rows: [...last30.rows, zero] } }), "last30", "models");
  assert.ok(!quiet.includes("unplaced"));
  const placed = block(
    html({ last30: { ...last30, rows: [...last30.rows, { ...zero, cost_usd: 0.4 }] } }),
    "last30",
    "models",
  );
  assert.ok(placed.includes("cost without requests"));
  assert.ok(!placed.includes("unplaced · $0.00"));
});

test("a project that has prompts but no usage in the window is listed with its prompts and zeros", () => {
  const page = html({
    last30Prompts: [
      [ALPHA, 150],
      [EVIL, 50],
      ["quiet", 4],
    ],
  });
  const projects = block(page, "last30", "projects");
  assert.ok(
    rows(projects, "tbody").some(
      (r) => r[0] === "quiet" && r[1] === "0%" && r[2] === "$0.00" && r[3] === "4" && r[4] === "0",
    ),
  );
});

test("a window with no usage at all gives a line instead of an empty table", () => {
  const page = html();
  assert.ok(block(page, "2026-10-07", "projects").includes("No usage in this period."));
  assert.ok(!block(page, "2026-10-07", "projects").includes("<table"));
});

test("one drill-down per project, by day over the whole history, newest first, with a total that sums its day rows", () => {
  const page = html();
  const start = page.indexOf('<section class="project-panel" data-project="0"');
  assert.ok(start >= 0);
  const drill = page.slice(start, page.indexOf("</section>", start));
  assert.ok(drill.includes('data-name="alpha"'));
  assert.ok(drill.includes("hidden>"));
  assert.ok(drill.includes('<button type="button" class="btn" data-act="back">← All projects</button>'));
  assert.deepEqual(rows(drill, "tbody"), [
    ["Fri 9 Oct", "$10.00", "5", "30", "700", "≥ 2K", "2.0M", "300"],
    ["Thu 8 Oct", "$8.00", "3", "20", "50", "≥ 60", "70", "80"],
  ]);
  assert.deepEqual(rows(drill, "tfoot"), [["Total", "$18.00", "8", "50", "750", "≥ 2K", "2.0M", "380"]]);
  assert.equal(page.match(/<section class="project-panel"/g)?.length, 2);
});

test("a project's page starts with its total: cost, requests, prompts and the first of its days", () => {
  const page = html();
  const at = page.indexOf(`data-name="${ALPHA}"`);
  const drill = page.slice(at, page.indexOf("</section>", at));
  assert.ok(
    drill.includes(
      '<h2 tabindex="-1">alpha</h2>\n<p class="muted">$18.00 · 50 requests · 8 prompts · since 8 Oct</p>\n<div class="scroll">',
    ),
    drill.slice(0, 400),
  );
});

test("a project whose cost and prompts are not known says n/a in the line under its name, never 0", () => {
  const rows = [row({ project: ALPHA, cost_usd: null, requests: 1 })];
  const only = pageInput(input({ days: [win(dayPeriod("2025-12-30", { rows }))] }));
  const page = wholePage({ ...only, has: { ...only.has, prompts: false } });
  assert.ok(page.includes('<p class="muted">n/a · 1 request · n/a prompts · since 30 Dec</p>'));
});

test("a project with no day in the history says so in its drill-down", () => {
  const page = html({
    last30Prompts: [
      [ALPHA, 150],
      [EVIL, 50],
      ["quiet", 4],
    ],
  });
  const start = page.indexOf('data-name="quiet"');
  assert.ok(start >= 0);
  const drill = page.slice(start, page.indexOf("</section>", start));
  assert.ok(drill.includes("No usage in the history."));
  assert.ok(!drill.includes("since"));
});

test("a project that only appears on an old day, outside the 7 and 30 days, still has its drill-down and its button", () => {
  const { today } = rich();
  const old = dayPeriod("2026-10-07", {
    totals: totals({ cost_usd: 1, requests: 2, prompts: 0, sessions: 1 }),
    rows: [row({ project: "ancient", cost_usd: 1, requests: 2 })],
    days: [{ ...day("2026-10-07"), cost_usd: 1, requests: 2, by_hour: hours(3, 2) }],
  });
  const page = html({ days: [win(old), win(today)] });
  assert.ok(page.includes('data-name="ancient"'));
  const oldDay = block(page, "2026-10-07", "projects");
  assert.ok(oldDay.includes('class="name" data-project="'));
  assert.ok(oldDay.includes(">ancient</button>"));
});

test("the drill-down says what its total leaves out: prompts before the first day with a request", () => {
  const page = html();
  assert.ok(page.includes("Prompts sent before the first day with a request are not in the day rows."));
});

test("the chart is one keyboard stop: the script keeps one bar tabbable and moves between bars with the arrows", () => {
  const script = renderDashboard(input()).match(/<script>([\s\S]*)<\/script>/)?.[1] ?? "";
  assert.ok(script.includes('"tabindex", a === stop ? "0" : "-1"'));
  assert.ok(script.includes('closest("svg a[data-day]")'));
  assert.ok(script.includes("roving"));
});

test("the script shows the tip from the hovered or focused element's data-tip with textContent only", () => {
  const script = renderDashboard(input()).match(/<script>([\s\S]*)<\/script>/)?.[1] ?? "";
  assert.ok(script.includes('"mouseover"'));
  assert.ok(script.includes('"focusin"'));
  assert.ok(script.includes("tip.textContent"));
});

test("a chart bar clicked with the mouse gets no browser focus ring; keyboard focus is drawn on the bar itself", () => {
  const page = html();
  assert.ok(page.includes("svg a, svg a:focus, svg a:focus-visible { outline: none; }"));
  assert.ok(page.includes("svg a:focus-visible .hit { stroke: var(--accent-text); stroke-width: 2; }"));
});

function costDay(date: string, cost: number | null): WindowData {
  return win(
    dayPeriod(date, {
      totals: totals({ cost_usd: cost, requests: 5, prompts: 1, sessions: 1 }),
      days: [{ ...day(date), cost_usd: cost, requests: 5, by_hour: hours(9, 5) }],
    }),
  );
}

test("the chart has a Y axis of round values, its top above the tallest bar, and no 'max' caption", () => {
  const daily = chart(html({ days: [costDay("2026-10-08", 400.5), costDay("2026-10-09", 1501.14)] }), "cost");
  for (const label of ["$0", "$500", "$1,000", "$1,500", "$2,000"]) {
    assert.ok(daily.includes(`class="axis">${label}</text>`), label);
  }
  assert.equal(daily.match(/<line class="grid"/g)?.length, 4);
  assert.ok(!daily.includes(">max $"));
  assert.ok(daily.includes("max $1,501.14"));
});

test("a small maximum gets cent values on the axis", () => {
  const { last30 } = rich();
  const daily = section(
    html({
      days: [costDay("2026-10-09", 0.4)],
      last30: { ...last30, days: [{ ...day("2026-10-09"), cost_usd: 0.4 }] },
    }),
    "daily-cost",
  );
  for (const label of ["$0.00", "$0.10", "$0.20", "$0.30", "$0.40"]) {
    assert.ok(daily.includes(`class="axis">${label}</text>`), label);
  }
});

test("a bar's height follows the day's own figure, so a day of 1000 is twice a day of 500", () => {
  const daily = chart(html({ days: [costDay("2026-10-08", 500), costDay("2026-10-09", 1000)] }), "cost");
  const heights = [
    ...daily.matchAll(/<rect class="bar" data-date="(2026-10-0[89])"[^>]* height="([0-9.]+)"/g),
  ];
  assert.equal(heights.length, 2);
  assert.ok(Math.abs(Number(heights[1]?.[2]) / Number(heights[0]?.[2]) - 2) < 0.02);
});

test("every bar of a day with a panel is a link that opens it and names its tooltip; a day before the history is a plain slot with its own tip", () => {
  const daily = section(html(), "daily-cost");
  assert.ok(
    daily.includes(
      '<a href="#day=2026-10-08" data-day="2026-10-08" class="on" aria-label="Open Thu 8 Oct: $8.00" data-tipday="2026-10-08">',
    ),
  );
  assert.ok(daily.includes('aria-label="Open Wed 7 Oct: $0.00"'));
  assert.ok(!daily.includes('href="#day=2026-10-06"'));
  assert.ok(daily.includes('<g data-tip="Tue 6 Oct: no data">'));
});

test("a day that has only a daily figure and no panel gets a tooltip body with n/a where the day is unknown", () => {
  const { today, last30 } = rich();
  const page = html({
    days: [win(today)],
    last30: { ...last30, days: [{ ...day("2026-10-08"), cost_usd: 4, requests: 9, prompts: 2 }] },
  });
  const daily = section(page, "daily-cost");
  const start = daily.indexOf('<div class="tipbody" data-day="2026-10-08" hidden>');
  assert.ok(start >= 0);
  const body = daily.slice(start, daily.indexOf("</dl>", start));
  assert.ok(body.includes("<dt>Cost</dt><dd>$4.00</dd>"));
  assert.ok(body.includes("<dt>Requests</dt><dd>9</dd>"));
  assert.ok(body.includes("<dt>Sessions</dt><dd>n/a</dd>"));
  assert.ok(body.includes("<dt>Input</dt><dd>n/a</dd>"));
  assert.ok(daily.includes('<g data-tipday="2026-10-08" class="on">'));
  assert.ok(!daily.includes('href="#day=2026-10-08"'));
});

test("every one of the 30 slots has its day of the month under the axis, a month is named where it starts, and the axis values are dollars", () => {
  const daily = chart(html(), "cost");
  const labels = [...daily.matchAll(/class="axis xlabel">([^<]*)<\/text>/g)].map((m) => m[1]);
  assert.equal(labels.filter((l) => /^[0-9]+$/.test(l ?? "")).length, 30);
  assert.deepEqual(labels.slice(0, 3), ["10", "Sep", "11"]);
  assert.deepEqual(labels.slice(-2), ["8", "9"]);
  assert.deepEqual(
    labels.filter((l) => !/^[0-9]+$/.test(l ?? "")),
    ["Sep", "Oct"],
  );
  assert.ok(!daily.includes("rotate("));
  assert.ok(/<text [^>]*class="axis">\$[0-9,]+(\.[0-9]{2})?<\/text>/.test(daily));
});

test("the chart has no <title> element, so the browser's grey tooltip never covers the page's own", () => {
  const daily = section(html(), "daily-cost");
  assert.ok(!daily.includes("<title>"));
  assert.ok(daily.includes('role="img" aria-label="Daily API-equivalent cost, '));
  assert.ok(!html().includes(" title="));
});

test("the brand mark stands left of the title as an inline SVG in the colour of the text with amber poles, hidden from screen readers", () => {
  const page = html();
  const h1 = page.slice(page.indexOf("<h1"), page.indexOf("</h1>"));
  assert.ok(
    h1.includes(
      '<svg class="mark" width="26" height="26" viewBox="0 0 512 512" fill="currentColor" aria-hidden="true">',
    ),
  );
  assert.equal(h1.match(/<path /g)?.length, 2);
  assert.match(page, /\.mark \{ color: var\(--text\);/);
  assert.match(page, /\.mark \.poles \{ fill: var\(--pole\); \}/);
  assert.ok(h1.endsWith("<span>Corlecti Meter</span>"));
  assert.ok(!h1.includes("clip-path"));
});

test("the tab icon is the same mark as a data: SVG, allowed by the CSP's img-src and by nothing else", () => {
  const page = html();
  const link = page.match(
    /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)">/,
  );
  assert.ok(link);
  const svg = Buffer.from(link[1] ?? "", "base64").toString("utf8");
  assert.ok(svg.startsWith("<svg "));
  assert.ok(svg.includes('viewBox="0 0 512 512"'));
  assert.equal(svg.match(/<path /g)?.length, 2);
  // a tab icon reads no page style: it carries a colour for both themes itself
  assert.ok(
    svg.includes(
      "path{fill:#12110e}.poles{fill:#f0b34a}@media(prefers-color-scheme:dark){path{fill:#fafaf7}.poles{fill:#b87a10}}",
    ),
  );
  assert.ok(page.includes("img-src data:"));
  assert.ok(!page.includes("img-src *"));
});

/** Ten days, 09-30 to 10-09: nine days of 10 and a last day of 25. */
function tenDays(over: Record<string, number | null> = {}): WindowData[] {
  const dates = ["2026-09-30", ...Array.from({ length: 9 }, (_, i) => `2026-10-0${i + 1}`)];
  return dates.map((date) =>
    costDay(date, date in over ? (over[date] as number | null) : date === "2026-10-09" ? 25 : 10),
  );
}

test("a drawing of a count has a Y axis of whole counts, and its bars follow that count, not the cost", () => {
  const page = html({
    days: [
      win(
        dayPeriod("2026-10-08", {
          totals: totals({ cost_usd: 9, requests: 50, prompts: 4, sessions: 1 }),
          days: [{ ...day("2026-10-08"), cost_usd: 9, requests: 50, by_hour: hours(9, 50) }],
        }),
      ),
      win(
        dayPeriod("2026-10-09", {
          totals: totals({ cost_usd: 1, requests: 10, prompts: 8, sessions: 1 }),
          days: [{ ...day("2026-10-09"), cost_usd: 1, requests: 10, by_hour: hours(9, 10) }],
        }),
      ),
    ],
  });
  const prompts = chart(page, "prompts");
  for (const label of ["0", "2", "4", "6", "8"]) {
    assert.ok(prompts.includes(`class="axis">${label}</text>`), label);
  }
  assert.ok(!prompts.includes('class="axis">$'));
  const heights = [
    ...prompts.matchAll(/<rect class="bar" data-date="(2026-10-0[89])"[^>]* height="([0-9.]+)"/g),
  ];
  assert.equal(Number(heights[1]?.[2]) / Number(heights[0]?.[2]), 2);
  assert.ok(prompts.includes('aria-label="Open Fri 9 Oct: 8"'));
  assert.ok(
    prompts.includes('aria-label="Daily prompts, Thu 10 Sep to Fri 9 Oct: 3 days with a figure, max 8"'),
  );
});

test("a day without a panel has no sessions or tokens, so those drawings show it as n/a, never 0", () => {
  const { last30 } = rich();
  const page = html({
    last30: { ...last30, days: [{ ...day("2026-10-01"), cost_usd: 4, requests: 9, prompts: 2 }] },
  });
  assert.ok(
    chart(page, "sessions").includes(
      'aria-label="Daily sessions, Thu 10 Sep to Fri 9 Oct: 3 days with a figure',
    ),
  );
  assert.ok(
    /<g data-tipday="2026-10-01"><rect class="hit"[^>]*\/><rect class="bar none" data-date="2026-10-01"[^>]*\/>/.test(
      chart(page, "input"),
    ),
  );
  assert.ok(
    /<g data-tipday="2026-10-01"><rect class="hit"[^>]*\/><rect class="bar" data-date="2026-10-01"[^>]*\/>/.test(
      chart(page, "requests"),
    ),
  );
});

test("a count axis steps by whole 1, 2 or 5 times a power of ten, never 2.5: 10 sessions read 0 to 20 by 5, 10,000 tokens 0 to 20K by 5K", () => {
  const busy = (date: string, sessions: number, input: number): WindowData =>
    win(
      dayPeriod(date, {
        totals: totals({
          cost_usd: 1,
          requests: 5,
          prompts: 1,
          sessions,
          tokens: { input, output: 0, cache_read: 0, cache_write: 0 },
        }),
        days: [{ ...day(date), cost_usd: 1, requests: 5, by_hour: hours(9, 5) }],
      }),
    );
  const page = html({ days: [busy("2026-10-08", 4, 3000), busy("2026-10-09", 10, 10000)] });
  const sessions = chart(page, "sessions");
  for (const label of ["0", "5", "10", "15", "20"])
    assert.ok(sessions.includes(`class="axis">${label}</text>`), label);
  assert.ok(!sessions.includes('class="axis">2.5</text>'));
  const input = chart(page, "input");
  for (const label of ["0", "5K", "10K", "15K", "20K"])
    assert.ok(input.includes(`class="axis">${label}</text>`), label);
  assert.ok(!input.includes('class="axis">3K</text>'));
});

function ranged(page: string, metric: string, range: string): string {
  const start = page.indexOf(`<div class="chart" data-metric="${metric}" data-range="${range}"`);
  assert.ok(start >= 0, `${metric} ${range}`);
  return page.slice(start, page.indexOf("</svg>", start));
}

function october(): PeriodObject {
  return period({
    kind: "month",
    period: "2026-10",
    totals: totals({
      cost_usd: 20.34,
      requests: 60,
      prompts: 10,
      sessions: 4,
      tokens: { input: 1100, output: 2600, cache_read: 3_000_100, cache_write: 500 },
    }),
  });
}

test("every range has a drawing per figure, and only the 30 days of cost are shown without the script", () => {
  const daily = section(html(), "daily-cost");
  const drawn = [
    ...daily.matchAll(/<div class="chart" data-metric="[a-z-]+" data-range="([0-9a-z]+)"( hidden)?>/g),
  ];
  assert.equal(drawn.filter((m) => m[1] === "30").length, 8);
  assert.equal(drawn.filter((m) => m[1] === "90").length, 8);
  assert.equal(drawn.filter((m) => m[1] === "12m").length, 8);
  assert.equal(drawn.filter((m) => m[2] === undefined).length, 1);
});

test("the 90-day drawing has 90 slots ending today, every day with a panel is a link, and only Mondays carry their number", () => {
  const cost = ranged(html(), "cost", "90");
  assert.equal(cost.match(/data-date="/g)?.length, 90);
  assert.ok(cost.includes('data-date="2026-07-12"'));
  assert.ok(!cost.includes('data-date="2026-07-11"'));
  assert.ok(cost.includes('<a href="#day=2026-10-08" data-day="2026-10-08"'));
  assert.ok(cost.includes('<g data-tip="Tue 1 Sep: no data">'));
  const labels = [...cost.matchAll(/class="axis xlabel">([^<]*)<\/text>/g)].map((m) => m[1]);
  assert.deepEqual(labels.slice(0, 4), ["Jul", "13", "20", "27"]);
  assert.deepEqual(
    labels.filter((l) => !/^[0-9]+$/.test(l ?? "")),
    ["Jul", "Aug", "Sep", "Oct"],
  );
});

test("the month drawing has 12 slots ending with this month; a month with a record is a bar of its own total, never a link", () => {
  const cost = ranged(html({ months: [october()] }), "cost", "12m");
  assert.equal(cost.match(/data-date="/g)?.length, 12);
  assert.ok(cost.includes('<g data-tip="November 2025: no data">'));
  assert.ok(cost.includes('<g data-tip="September 2026: no data">'));
  assert.ok(
    /<g data-tipday="2026-10"><rect class="hit"[^>]*\/><rect class="bar" data-date="2026-10"/.test(cost),
  );
  assert.ok(!cost.includes("<a "));
  assert.ok(
    cost.includes(
      'aria-label="Monthly API-equivalent cost, November 2025 to October 2026: 1 priced months, max $20.34"',
    ),
  );
  const labels = [...cost.matchAll(/class="axis xlabel">([^<]*)<\/text>/g)].map((m) => m[1]);
  assert.deepEqual(labels.slice(0, 5), ["Nov", "2025", "Dec", "Jan", "2026"]);
});

test("a month's tooltip is headed by its name, so far for the month that is not over, and carries the month's own sessions", () => {
  const daily = section(html({ months: [october()] }), "daily-cost");
  const start = daily.indexOf('<div class="tipbody" data-day="2026-10" hidden>');
  assert.ok(start >= 0);
  const body = daily.slice(start, daily.indexOf("</dl>", start));
  assert.ok(body.includes('<p class="tiphead">October 2026 · so far</p>'));
  assert.ok(body.includes("<dt>Cost</dt><dd>$20.34</dd>"));
  assert.ok(body.includes("<dt>Sessions</dt><dd>4</dd>"));
});

test("above a drawing, a line gives the range's total, its average a day and its peak day", () => {
  const page = html();
  assert.ok(
    ranged(page, "cost", "90").includes(
      '<p class="chart-sum">Total $20.34 · $6.78 a day on average · peak $12.34 on Fri 9 Oct</p>',
    ),
  );
  assert.ok(
    ranged(page, "requests", "90").includes(
      '<p class="chart-sum">Total 60 · 20 a day on average · peak 40 on Fri 9 Oct</p>',
    ),
  );
});

test("sessions are distinct counts, so their line has no total; output keeps its lower-bound sign", () => {
  const page = html();
  assert.ok(
    ranged(page, "sessions", "30").includes(
      '<p class="chart-sum">2 a day on average · peak 3 on Fri 9 Oct</p>',
    ),
  );
  assert.ok(ranged(page, "output", "30").includes("peak ≥ 3K on Fri 9 Oct"));
});

test("the total of the 30 days is the 30-day record's own, the figure of the 30-day card, not a sum of the bars", () => {
  assert.ok(
    ranged(html(), "cost", "30").includes(
      '<p class="chart-sum">Total $100.00 · $33.33 a day on average · peak $12.34 on Fri 9 Oct</p>',
    ),
  );
});

test("a range with a day of unknown cost has the total of its card, which names what is not in it", () => {
  const { today } = rich();
  const page = html({
    days: [win(yesterday()), win({ ...today, totals: { ...today.totals, cost_usd: null } })],
  });
  assert.match(card(page, "last90"), /^90 days\|\$8\.00\|/);
  assert.match(ranged(page, "cost", "90"), /<p class="chart-sum">Total \$8\.00 · /);
});

test("the month line gives the total and the peak month, and a range without a figure says so", () => {
  assert.ok(
    ranged(html({ months: [october()] }), "cost", "12m").includes(
      '<p class="chart-sum">Total $20.34 · peak $20.34 in October 2026</p>',
    ),
  );
  assert.ok(ranged(html(), "cost", "12m").includes('<p class="chart-sum">No figures in this range yet.</p>'));
});

test("a slot's hit area is transparent whether or not it is a link, so a range that starts before the history is not a black block", () => {
  const page = html();
  assert.ok(page.includes("svg .hit { fill: transparent; stroke: none; }"));
  assert.ok(
    page.indexOf("svg .hit { fill: transparent; stroke: none; }") <
      page.indexOf("svg g[data-tipday]:hover .hit, svg a:hover .hit { fill: var(--accent-wash); }"),
  );
});

/** Sixteen days, 09-24 to 10-09: nine days of 10, then seven days of 20. */
function twoWeeks(over: Record<string, number | null> = {}): WindowData[] {
  const dates = [
    ...Array.from({ length: 7 }, (_, i) => `2026-09-${24 + i}`),
    ...Array.from({ length: 9 }, (_, i) => `2026-10-0${i + 1}`),
  ];
  return dates.map((date, i) =>
    costDay(date, date in over ? (over[date] as number | null) : i < 9 ? 10 : 20),
  );
}

test("the page opens with the header, then the periods, the tables with the details beside them, and the days", () => {
  const page = html();
  assert.match(page, /^<!doctype html>/i);
  assert.match(page, /<h1[^>]*>[\s\S]*<span>Corlecti Meter<\/span><\/h1>/);
  assert.ok(page.includes("Updated 9 Oct, 11:30 · UTC · testhost"));
  assert.deepEqual(
    [...page.matchAll(/<section data-panel="([^"]+)"/g)].map((m) => m[1]),
    ["header", "limits-start", "periods", "tables", "details", "chart", "projects"],
  );
  assert.ok(page.includes("What the same work would cost at API list prices. It is not your bill."));
  assert.ok(page.includes("so it is a lower bound (≥)"));
});

test("five cards, the week chosen: each says its figure, its comparison and both ends", () => {
  const page = html();
  const cards = [...page.matchAll(/data-set-win="([^"]+)"[^>]*aria-pressed="(true|false)"/g)];
  assert.deepEqual(
    cards.map((m) => [m[1], m[2]]),
    [
      ["today", "false"],
      ["week", "true"],
      ["last30", "false"],
      ["last90", "false"],
      ["last12m", "false"],
    ],
  );
  assert.equal(card(page, "today"), "Today|$12.34|so far|9 Oct|");
  assert.equal(card(page, "week"), "7 days|$1,234.50|↑ 12.4% vs previous 7 days|7 – 9 Oct, today included|");
  assert.equal(card(page, "last30"), "30 days|$100.00|↓ 20.0% vs previous 30 days|7 – 9 Oct|");
  assert.equal(card(page, "last90"), "90 days|$20.34|n/a, history starts on 7 Oct|7 – 9 Oct|");
  assert.equal(card(page, "last12m"), "All history|$20.34|10 prompts|7 – 9 Oct|");
});

test("without a script the page shows the week: its table of projects, its details and the 30 days of cost", () => {
  const page = html();
  const shown = [
    ...page.matchAll(/data-view="([^"]+)" data-tab="([^"]+)" data-rows="\d+"( hidden)?>/g),
  ].filter((m) => m[3] === undefined);
  assert.deepEqual(
    shown.map((m) => [m[1], m[2]]),
    [["week", "projects"]],
  );
  assert.deepEqual(
    [...page.matchAll(/<div class="det" data-view="([^"]+)" data-title="[^"]*">/g)].map((m) => m[1]),
    ["week"],
  );
  assert.ok(page.includes('<div class="chart" data-metric="cost" data-range="30">'));
  // the rows past the eighth, and every control, wait for the script
  assert.ok(page.includes("html.js #tables:not(.all) tr.x { display: none; }"));
  assert.ok(page.includes('<div class="foot" id="more-row" hidden>'));
});

test("the default period marks its own bars on the chart", () => {
  const cost = chart(html({ days: tenDays() }), "cost");
  const on = [...cost.matchAll(/data-day="([^"]+)" class="on"/g)].map((m) => m[1]);
  assert.deepEqual(on, [
    "2026-10-03",
    "2026-10-04",
    "2026-10-05",
    "2026-10-06",
    "2026-10-07",
    "2026-10-08",
    "2026-10-09",
  ]);
});

test("the tooltip of a day has its date, every figure and its three costliest projects", () => {
  const { today } = rich();
  const page = html({
    days: [
      win({
        ...today,
        rows: [
          row({ project: "one", cost_usd: 1 }),
          row({ project: "four", cost_usd: 4 }),
          row({ project: "two", cost_usd: 2 }),
          row({ project: "three", cost_usd: 3 }),
        ],
      }),
    ],
  });
  const tip = tipOf(page, "2026-10-09");
  assert.ok(tip.includes('<p class="tiphead">Fri 9 Oct</p>'));
  assert.deepEqual(
    [...tip.matchAll(/<dt>([^<]*)<\/dt><dd>([^<]*)<\/dd>/g)].map((m) => [m[1], m[2]]),
    [
      ["Cost", "$12.34"],
      ["Prompts", "7"],
      ["Requests", "40"],
      ["Sessions", "3"],
      ["Input", "1K"],
      ["Output", "≥ 3K"],
      ["Cache read", "3.0M"],
      ["Cache write", "400"],
      ["four", "$4.00"],
      ["three", "$3.00"],
      ["two", "$2.00"],
    ],
  );
});

test("a cost that is not known is n/a everywhere, with the model that has no price beside it", () => {
  const { today } = rich();
  const page = html({
    days: [
      win(yesterday()),
      win({
        ...today,
        totals: totals({ cost_usd: null, unpriced_tokens: 850_000 }),
        trend: { ...today.trend, cost_change_pct: null },
        rows: [row({ project: ALPHA, model: "claude-next", cost_usd: null, unpriced_tokens: 850_000 })],
      }),
    ],
  });
  const why = "Not in the cost: ≥ 850K tokens of claude-next, a model without a price.";
  assert.ok(card(page, "today").startsWith("Today|n/a|"));
  assert.ok(tipOf(page, "2026-10-09").includes("<dt>Cost</dt><dd>n/a</dd>"));
  assert.ok(tipOf(page, "2026-10-09").includes(`<p class="tipnote">${why}</p>`));
  const own = details(page, "2026-10-09");
  assert.ok(own.includes(`<p class="note">${why}</p>`));
  assert.ok(own.includes("<dt>Against the day before, so far</dt><dd>n/a, no price for claude-next</dd>"));
  assert.ok(!own.includes("$0.00"));
  assert.ok(chart(page, "cost").includes("Fri 9 Oct: n/a"));
  assert.ok(!/spent/i.test(page));
  assert.ok(!tipOf(html(), "2026-10-09").includes("tipnote"));
});

test("unpriced requests that name no model are said as such", () => {
  const { today } = rich();
  const page = html({
    days: [win({ ...today, totals: totals({ cost_usd: 5, unpriced_tokens: 2000 }), rows: [] })],
  });
  assert.ok(tipOf(page, "2026-10-09").includes("Not in the cost: ≥ 2K tokens of requests without a price."));
});

test("the details of a day have its hours, its figures, its tokens and its comparisons", () => {
  const own = details(html(), "2026-10-09");
  assert.ok(own.includes('data-title="today"'));
  assert.ok(own.includes('aria-label="Requests by hour: 14:00 40"'));
  assert.equal(own.match(/data-tip="\d+:00 · /g)?.length, 24);
  assert.ok(own.includes('data-tip="14:00 · 40 requests"'));
  assert.ok(own.includes('data-tip="13:00 · 0 requests"'));
  assert.ok(own.includes("<dt>Prompts</dt><dd>7</dd>"));
  assert.ok(own.includes("<dt>Sessions</dt><dd>3</dd>"));
  assert.ok(
    own.includes(
      '<details data-fold="tokens"><summary>Tokens</summary><dl class="facts"><dt>Input</dt><dd>1K</dd><dt>Output</dt><dd>≥ 3K</dd><dt>Cache read</dt><dd>3.0M</dd><dt>Cache write</dt><dd>400</dd></dl></details>',
    ),
  );
  assert.ok(own.includes("<dt>Against the day before, so far</dt><dd>↑ 54.3%</dd>"));
  assert.ok(details(html(), "2026-10-08").includes('data-title="Thu 8 Oct"'));
});

test("the current hour is marked today only", () => {
  const page = html();
  assert.match(details(page, "2026-10-09"), /<i class="now" style="[^"]*" data-tip="11:00/);
  assert.ok(!details(page, "2026-10-08").includes('class="now"'));
  assert.ok(!details(page, "week").includes('class="now"'));
});

test("a day without usage is a true zero with a line, not n/a, and a missing hour list does not fail", () => {
  const own = details(html(), "2026-10-07");
  assert.ok(own.includes("No usage on this day."));
  assert.ok(own.includes("<dt>Cost</dt><dd>$0.00</dd>"));
  assert.ok(own.includes("<dt>Requests</dt><dd>0</dd>"));
  assert.ok(own.includes('aria-label="Requests by hour: none"'));
  const { today } = rich();
  const bare = {
    ...today,
    days: today.days.map((d) => ({ ...d, by_hour: undefined as unknown as PeriodDay["by_hour"] })),
  };
  assert.ok(details(html({ today: bare }), "2026-10-09").includes("Requests by hour: none"));
});

test("a day is compared with the day before, its week and its month; what the history does not cover says so", () => {
  const page = html({ days: twoWeeks() });
  const compared = (date: string): string[][] =>
    [
      ...details(page, date)
        .slice(details(page, date).indexOf('data-fold="comparisons"'))
        .matchAll(/<dt>([^<]*)<\/dt><dd>([^<]*)<\/dd>/g),
    ].map((m) => [m[1] ?? "", m[2] ?? ""]);
  assert.deepEqual(compared("2026-10-09").slice(2), [
    ["7-day average against the week before it", "↑ 100.0%, $20.00 a day"],
    ["October 2026 up to this day", "$160.00"],
  ]);
  assert.equal(compared("2026-10-01")[2]?.[1], "n/a, history starts on 24 Sep");
  assert.equal(compared("2026-09-26")[1]?.[1], "n/a, history starts on 24 Sep");
});

test("an unknown day makes the month so far n/a, never a smaller sum", () => {
  const page = html({ days: tenDays({ "2026-10-04": null }) });
  assert.ok(details(page, "2026-10-03").includes("<dt>October 2026 up to this day</dt><dd>$30.00</dd>"));
  assert.ok(details(page, "2026-10-09").includes("<dt>October 2026 up to this day</dt><dd>n/a</dd>"));
});

test("a table marks the rows past the eighth and says how many it has", () => {
  const many = Array.from({ length: 11 }, (_, i) =>
    row({ project: `p${String(i).padStart(2, "0")}`, cost_usd: 100 - i, requests: 1 }),
  );
  const { last7 } = rich();
  const page = html({ last7: { ...last7, rows: many }, last7Prompts: [] });
  const projects = block(page, "week", "projects");
  assert.ok(projects.includes('data-rows="11"'));
  assert.equal(projects.match(/<tr class="x">/g)?.length, 3);
  assert.equal(projects.match(/<tr>/g)?.length, 8 + 1 + 1);
  assert.ok(page.includes('<input type="search" class="find" id="find" placeholder="Find a project"'));
});

test("the chart has a drawing per figure and range, and its switch offers the figures in the page's order", () => {
  const daily = section(html(), "daily-cost");
  assert.deepEqual(
    [...daily.matchAll(/data-set-metric="([a-z-]+)" aria-pressed="(true|false)">([^<]*)</g)].map((m) => [
      m[1],
      m[2],
      m[3],
    ]),
    [
      ["cost", "true", "Cost"],
      ["prompts", "false", "Prompts"],
      ["requests", "false", "Requests"],
      ["sessions", "false", "Sessions"],
      ["input", "false", "Input"],
      ["output", "false", "Output"],
      ["cache-read", "false", "Cache read"],
      ["cache-write", "false", "Cache write"],
    ],
  );
});

test("the values table has every figure of every day, and a month table by month", () => {
  const daily = section(html({ months: [october()] }), "daily-cost");
  assert.ok(daily.includes("<summary>Values as a table</summary>"));
  const of = (range: string): string => {
    const start = daily.indexOf(`<div class="scroll values" data-range="${range}"`);
    assert.ok(start >= 0, range);
    return daily.slice(start, daily.indexOf("</div>", start));
  };
  assert.ok(of("90").startsWith('<div class="scroll values" data-range="90" hidden>'));
  assert.deepEqual(rows(of("30"), "tbody").at(-1), [
    "2026-10-09",
    "$12.34",
    "7",
    "40",
    "3",
    "1K",
    "≥ 3K",
    "3.0M",
    "400",
  ]);
  assert.deepEqual(rows(of("12m"), "tbody")[0]?.slice(0, 3), ["2026-10", "$20.34", "10"]);
});

test("a day is reached without a pointer too: earlier, later and the way back stand under the chart", () => {
  const daily = section(html(), "daily-cost");
  assert.ok(daily.includes('data-act="prev">← Previous day</button>'));
  assert.ok(daily.includes('data-act="next" disabled>Next day →</button>'));
  assert.ok(daily.includes('data-act="period" hidden>Back to <span class="back-name"></span></button>'));
  assert.ok(
    daily.includes(
      '<a href="#tables" data-act="to-view"><span data-title-of="picked"></span> is shown in the <span data-picked-in>table</span> above</a>',
    ),
  );
  assert.ok(!SCRIPT.includes("scrollIntoView"));
});

test("no date of the page's text is written 2026-10-09 but in the table of values", () => {
  const text = html()
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, "")
    .replace(/<div class="scroll values"[\s\S]*?<\/table><\/div>/g, "");
  const said = [
    ...text.matchAll(/>([^<]+)</g),
    ...text.matchAll(/(?:aria-label|data-tip|data-title)="([^"]*)"/g),
  ];
  assert.deepEqual(
    said.map((m) => m[1] ?? "").filter((t) => /\d{4}-\d{2}/.test(t)),
    [],
  );
});

test("a day without any use has an output of exactly 0; with a request, no logged output is still a lower bound", () => {
  const quiet = dayPeriod("2026-10-08", {
    totals: totals({ requests: 2, tokens: { input: 1, output: 0, cache_read: 0, cache_write: 0 } }),
  });
  const page = html({ days: [win(idle("2026-10-07")), win(quiet), win(rich().today)] });
  assert.ok(tipOf(page, "2026-10-07").includes('<div class="t-output"><dt>Output</dt><dd>0</dd></div>'));
  assert.ok(details(page, "2026-10-07").includes("<dt>Output</dt><dd>0</dd>"));
  assert.ok(tipOf(page, "2026-10-08").includes('<div class="t-output"><dt>Output</dt><dd>≥ 0</dd></div>'));
  // a cost without a request had an output that the logs lack
  const costOnly = dayPeriod("2026-10-08", {
    totals: totals({
      cost_usd: 3,
      requests: 0,
      tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
    }),
  });
  assert.ok(
    details(html({ days: [win(costOnly), win(rich().today)] }), "2026-10-08").includes(
      "<dt>Output</dt><dd>≥ 0</dd>",
    ),
  );
});

test("the output drawing says why its figure is low; no other drawing does", () => {
  const page = html();
  const why =
    "The logs of Claude Code hold only part of the output, and some of its versions left out most of it, so a low stretch here can be the log, not your work.";
  const under = (metric: string): string => {
    const start = page.indexOf(`<div class="chart" data-metric="${metric}" data-range="30"`);
    return page.slice(start, page.indexOf('<div class="chart"', start + 1));
  };
  assert.ok(under("output").includes(why));
  assert.ok(!under("cost").includes(why));
});

test("the computers table marks its output as a lower bound, rows and total", () => {
  const two = win(
    dayPeriod("2026-10-09", {
      totals: totals({ tokens: { input: 0, output: 3500, cache_read: 0, cache_write: 0 } }),
      rows: [row({ host: "desk", output: 3000 }), row({ host: "lap", output: 500 })],
    }),
  );
  const html = hostPanel(two, two);
  assert.ok(html.includes("<td>≥ 3K</td>"));
  assert.ok(html.includes("<td>≥ 500</td>"));
  assert.ok(html.includes("<td>≥ 4K</td>"));
});

test("the chart has older pages of 30 days, back to the first day with usage, each with its table of values", () => {
  const views = pageViews(
    pageInput(input({ days: [win(idle("2026-09-01")), win(yesterday()), win(rich().today)] })),
  );
  const costs = [...views.drawings.keys()].filter((key) => key.endsWith("|cost"));
  assert.deepEqual(costs.slice(0, 2), ["30|cost", "30:1|cost"]);
  assert.ok(views.drawings.get("30:1|cost")?.().includes('data-range="30:1" hidden>'));
  assert.ok(views.values.get("30:1")?.().includes('data-range="30:1" hidden>'));
});
