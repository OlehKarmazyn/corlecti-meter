import assert from "node:assert/strict";
import { test } from "node:test";
import type { PeriodObject } from "../../src/contract/period.js";
import type { PageInput, WindowView } from "../../src/sinks/dashboard/web/model.js";
import { renderPage } from "../../src/sinks/dashboard/web/page.js";
import { PANELS } from "../../src/sinks/dashboard/web/panels.js";
import { day, period, row } from "./fixtures.js";
import { wholePage } from "./page-input.js";

// The panels of the page: each is hidden by itself when its table is absent, and every panel is the same HTML alone and in
// the page. The inputs are literal `PageInput`s.

function window(p: PeriodObject): WindowView {
  return { period: p, prompts: new Map([["alpha", 3]]), modelPrompts: new Map([["claude-opus-5-5", 3]]) };
}

function dayWindow(date: string): WindowView {
  return window(period({ kind: "day", period: date, days: [day(date)] }));
}

function input(over: Partial<PageInput> = {}): PageInput {
  const remote = { host: "lab", tool: "claude_code", coverage: "full" as const };
  const sources = [{ host: "testhost", tool: "claude_code", coverage: "full" as const }, remote];
  return {
    days: [dayWindow("2026-10-07"), dayWindow("2026-10-08"), dayWindow("2026-10-09")],
    last7: window(period({ kind: "last7", period: "2026-10-03", sources })),
    last30: window(period({ kind: "last30", period: "2026-09-10", sources })),
    months: [period({ kind: "month", period: "2026-10" })],
    lastIngestAt: "2026-10-09T11:00:00.000Z",
    tz: "UTC",
    host: "testhost",
    limits: {
      fetchedAt: "2026-10-09T11:30:00.000Z",
      windows: [{ window: "seven_day", utilization: 40, resetsAt: "2026-10-12T20:00:00.000Z" }],
      problem: null,
      breakdown: {
        windowStartedAt: "2026-10-05T20:00:00.000Z",
        asOf: "2026-10-09T11:00:00.000Z",
        rows: [
          {
            key: "claude_code",
            displayName: "Claude Code",
            percent: 100,
            percentOfLimit: 40,
            usd: 80,
            basis: "measured",
          },
        ],
        usdPerPercent: 2,
        limitUsd: 200,
        withheld: null,
      },
    },
    limitWeeks: [
      {
        weekEnd: "2026-10-05",
        weekStart: "2026-09-28",
        peakPct: 90,
        costUsd: 180,
        usdPerPct: 2,
        complete: true,
        readings: 10,
        lastReadingAt: "2026-10-05T19:00:00.000Z",
        plan: null,
        firstReadingAt: null,
        deltaPct: null,
        pacePct: null,
        stalenessH: null,
        planOrigin: null,
        curve: null,
        startsAt: null,
      },
    ],
    has: {
      usage: true,
      activity: true,
      prompts: true,
      hours: true,
      limits: true,
      limitsNow: true,
      limitCurve: true,
    },
    asOf: { source: "board", at: "2026-10-09T11:00:00.000Z" },
    skipped: {},
    refused: {},
    settings: [
      {
        key: "limits.enabled",
        label: "Read plan limits",
        group: "Plan limits",
        value: "true",
        change: "meter config set limits.enabled false",
        help: "A plain sentence.",
      },
    ],
    ...over,
  };
}

const WINDOW: NonNullable<PageInput["windows"]>[number] = {
  startsAt: "2026-10-09T08:00:00.000Z",
  resetsAt: "2026-10-09T13:00:00.000Z",
  readAt: "2026-10-09T10:00:00.000Z",
  fullAt: null,
  used: 0,
  givenBack: 0,
  unseen: 0,
  notRead: 0,
  notReadFrom: null,
  logsReadAt: null,
  cents: 0,
  centsWithoutPoints: 0,
  unpricedTokens: 0,
  steps: [{ to: "2026-10-09T10:00:00.000Z", points: 0, cents: 0, most: null }],
  families: [],
  rest: null,
};

/** The sections of a page by panel id: the inner HTML of each `<section data-panel="…">`, nested sections counted. */
function sections(page: string): Map<string, string> {
  const found = new Map<string, string>();
  const open = /<section data-panel="([^"]+)"[^>]*>/g;
  for (let m = open.exec(page); m !== null; m = open.exec(page)) {
    let depth = 1;
    const tag = /<section\b|<\/section>/g;
    tag.lastIndex = open.lastIndex;
    for (let t = tag.exec(page); t !== null; t = tag.exec(page)) {
      depth += t[0] === "</section>" ? -1 : 1;
      if (depth === 0) {
        found.set(m[1] as string, page.slice(open.lastIndex, t.index));
        break;
      }
    }
  }
  return found;
}

/** The sections other than the header, whose panels menu lists the panels the page has. */
function body(parts: Map<string, string>): Map<string, string> {
  const rest = new Map(parts);
  rest.delete("header");
  return rest;
}

test("panels: the registry has its ids in page order; the header, the line about sharing and the two views are not in the menu", () => {
  assert.deepEqual(
    PANELS.map((p) => [p.id, p.title, p.switchable]),
    [
      ["header", "Header", false],
      ["limits-now", "Plan limits", true],
      ["limits-start", "Plan limits: getting started", true],
      ["limits-week", "The week's curve", true],
      ["limits-window", "Where the 5-hour limit went", true],
      ["periods", "Periods", true],
      ["tables", "Projects and models", true],
      ["details", "Details", true],
      ["chart", "Day by day", true],
      ["limits-product", "This week by product", true],
      ["limits-weeks", "Previous limit weeks", true],
      ["hosts", "Computers", true],
      ["leaves", "What leaves this Mac", false],
      ["projects", "Project details", false],
      ["settings", "Settings", false],
    ],
  );
});

test("panels: a page with every table has a section for every panel but the getting-started note", () => {
  assert.deepEqual(
    [...sections(wholePage(input({ boards: [], windows: [WINDOW] }))).keys()],
    PANELS.map((p) => p.id).filter((id) => id !== "limits-start"),
  );
});

test("panels: without the hours table only the hours of the details are gone; every other section is byte for byte the same", () => {
  const full = sections(wholePage(input()));
  const bare = sections(wholePage(input({ has: { ...input().has, hours: false } })));
  assert.deepEqual([...bare.keys()], [...full.keys()]);
  assert.match(full.get("details") as string, /Requests by hour/);
  assert.doesNotMatch(bare.get("details") as string, /Requests by hour/);
  assert.match(bare.get("details") as string, /<dt>Requests<\/dt>/);
  for (const [id, html] of bare) if (id !== "details") assert.equal(html, full.get(id), id);
});

test("panels: without the limitsNow table the split is gone and the sentence still stands on the week's own readings", () => {
  const full = sections(wholePage(input()));
  const { limits: _limits, ...rest } = input();
  const bare = sections(wholePage({ ...rest, has: { ...input().has, limitsNow: false } }));
  assert.equal(bare.has("limits-product"), false);
  assert.equal(bare.has("limits-weeks"), true);
  assert.match(bare.get("limits-now") as string, /class="verdict"/);
  for (const [id, html] of body(bare)) if (id !== "limits-now") assert.equal(html, full.get(id), id);
  // without the weeks as well there is nothing to say about the limits
  const { limitWeeks: _weeks, ...none } = rest;
  const nothing = wholePage({ ...none, has: { ...input().has, limitsNow: false, limits: false } });
  assert.equal(sections(nothing).has("limits-now"), false);
});

test("panels: without the limits table only the two week sections are gone", () => {
  const full = sections(wholePage(input()));
  const { limitWeeks: _weeks, ...rest } = input();
  const bare = sections(wholePage({ ...rest, has: { ...input().has, limits: false } }));
  assert.equal(bare.has("limits-weeks"), false);
  assert.equal(bare.has("limits-week"), false);
  assert.equal(bare.has("limits-now"), true);
  for (const [id, html] of body(bare)) assert.equal(html, full.get(id), id);
});

test("panels: without a split by product the product section is gone and the note comes back under Plan limits", () => {
  const withSplit = input();
  const { breakdown: _split, ...limits } = withSplit.limits as NonNullable<PageInput["limits"]>;
  const bare = sections(wholePage({ ...withSplit, limits }));
  assert.equal(bare.has("limits-product"), false);
  assert.match(
    bare.get("limits-now") as string,
    /The limit covers claude\.ai, Claude Code and every other channel/,
  );
});

test("panels: a limits table with no week has no by-week section", () => {
  const bare = sections(wholePage(input({ limitWeeks: [] })));
  assert.equal(bare.has("limits-weeks"), false);
  assert.equal(bare.has("limits-now"), true);
});

test("panels: without the prompts table the sections stay and the project and model prompt cells read n/a, never 0", () => {
  const full = sections(wholePage(input()));
  const bare = sections(wholePage(input({ has: { ...input().has, prompts: false } })));
  assert.deepEqual([...bare.keys()], [...full.keys()]);
  for (const id of ["header", "periods", "details", "chart", "hosts", "limits-now"]) {
    assert.equal(bare.get(id), full.get(id), id);
  }
  const row =
    /alpha<\/button><\/td><td><i [^>]*><\/i>\d+%<\/td><td>\$5\.00<\/td><td>(\d+|n\/a)<\/td><td>10<\/td>/g;
  const prompts = (parts: Map<string, string>): (string | undefined)[] => [
    ...new Set([...(parts.get("tables") as string).matchAll(row)].map((m) => m[1])),
  ];
  assert.deepEqual(prompts(full).includes("3"), true);
  assert.deepEqual(prompts(bare), ["n/a"]);
  assert.match(full.get("projects") as string, /<td>Fri 9 Oct<\/td><td>\$5\.00<\/td><td>3<\/td>/);
  assert.match(bare.get("projects") as string, /<td>Fri 9 Oct<\/td><td>\$5\.00<\/td><td>n\/a<\/td>/);
});

test("panels: without the activity table prompts and sessions read n/a, the chart does not offer them and the sections stay", () => {
  const nulls = (w: WindowView): WindowView => ({
    ...w,
    period: {
      ...w.period,
      totals: { ...w.period.totals, prompts: null, sessions: null },
      days: w.period.days.map((d) => ({ ...d, prompts: null })),
    },
  });
  const base = input();
  const bare = wholePage({
    ...base,
    days: base.days.map(nulls),
    last7: nulls(base.last7),
    last30: nulls(base.last30),
    months: [],
    has: { ...base.has, activity: false },
  });
  const parts = sections(bare);
  assert.match(parts.get("details") as string, /<dt>Prompts<\/dt><dd>n\/a<\/dd>/);
  assert.match(parts.get("details") as string, /<dt>Sessions<\/dt><dd>n\/a<\/dd>/);
  assert.doesNotMatch(parts.get("chart") as string, /data-set-metric="prompts"/);
  assert.doesNotMatch(parts.get("chart") as string, /data-set-metric="sessions"/);
  assert.doesNotMatch(parts.get("chart") as string, /class="t-prompts"/);
  assert.doesNotMatch(parts.get("header") as string, /data-tipcol="(prompts|sessions)"/);
  assert.match(parts.get("chart") as string, /data-set-metric="requests"/);
});

test("panels: each panel rendered alone is the inner HTML of its section in the page", () => {
  const page = input();
  const parts = sections(renderPage(page));
  // the getting-started note and the line about sharing are the local page's only: no section for them here
  for (const panel of PANELS.filter((p) => parts.has(p.id)))
    assert.equal(panel.render(page), parts.get(panel.id), panel.id);
});

test("panels: the View menu has the figures of the tooltip and of the tables, and exactly the switchable panels of the page", () => {
  const html = wholePage(input({ limitWeeks: [] }));
  const ticks = (attr: string): [string | undefined, boolean, string | undefined][] =>
    [
      ...html.matchAll(
        new RegExp(`<label><input type="checkbox" ${attr}="([^"]+)"( checked)?> ([^<]*)</label>`, "g"),
      ),
    ].map((m) => [m[1], m[2] !== undefined, m[3]]);
  assert.deepEqual(ticks("data-tipcol"), [
    ["prompts", true, "Prompts"],
    ["requests", true, "Requests"],
    ["sessions", true, "Sessions"],
    ["input", true, "Input"],
    ["output", true, "Output"],
    ["cache-read", true, "Cache read"],
    ["cache-write", true, "Cache write"],
  ]);
  assert.deepEqual(ticks("data-col"), [
    ["share", true, "Share"],
    ["prompts", true, "Prompts"],
    ["requests", true, "Requests"],
    ["input", false, "Input"],
    ["output", false, "Output"],
    ["cache-read", false, "Cache read"],
    ["cache-write", false, "Cache write"],
  ]);
  const listed = ticks("data-panel-toggle").map((t) => t[0]);
  const rendered = [...sections(html).keys()].filter((id) => PANELS.find((p) => p.id === id)?.switchable);
  assert.deepEqual(listed, rendered);
  assert.equal(listed.includes("limits-weeks"), false);
  assert.match(
    html,
    /<button type="button" class="btn view" aria-haspopup="true" aria-expanded="false" aria-controls="view-menu" data-js hidden>View<\/button>/,
  );
  assert.match(
    html,
    /<div class="menu" id="view-menu" role="group" aria-label="What the page shows" hidden>/,
  );
});

test("panels: the page is a fragment: no html, head or script element", () => {
  const html = wholePage(input());
  assert.doesNotMatch(html, /<html|<head[ >]|<script/);
  assert.match(html, /<section data-panel="chart" id="daily-cost" class="block">/);
  assert.match(html, /<section data-panel="tables" id="tables" class="block" tabindex="-1">/);
  assert.match(html, /<section data-panel="limits-now" id="limits" class="say">/);
});

test("panels: the header names a refused table and the rows not read", () => {
  const html = wholePage(
    input({
      has: { ...input().has, hours: false },
      refused: { hours: "a column is missing" },
      skipped: { usage: 2, prompts: 1 },
    }),
  );
  const header = sections(html).get("header") as string;
  assert.match(header, /Requests by hour: not shown \(a column is missing\)/);
  assert.match(header, /Rows not read: 3/);
});

test("panels: a project named like markup and a model named like a tag reach the page escaped", () => {
  const evilProject = "<img src=x onerror=alert(1)>";
  const evilModel = '"><script>';
  const hostile = (w: WindowView): WindowView => ({
    period: { ...w.period, rows: [row({ project: evilProject, model: evilModel })] },
    prompts: new Map([[evilProject, 2]]),
    modelPrompts: new Map([[evilModel, 2]]),
  });
  const base = input();
  const html = wholePage({
    ...base,
    days: base.days.map(hostile),
    last7: hostile(base.last7),
    last30: hostile(base.last30),
  });
  assert.equal(html.includes(evilProject), false);
  assert.equal(html.includes(evilModel), false);
  assert.equal(html.includes("<script"), false);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /&quot;&gt;&lt;script&gt;/);
});
