import assert from "node:assert/strict";
import { test } from "node:test";
import type { DashboardData, Row } from "../../src/contract/dashboard.js";
import { localPage } from "../../src/sinks/dashboard/local.js";
import { model } from "../../src/sinks/dashboard/web/model.js";
import { packData, packRows, unpackData, unpackRows } from "../../src/sinks/dashboard/web/pack.js";
import { renderPage } from "../../src/sinks/dashboard/web/page.js";
import { type PageViews, pageViews } from "../../src/sinks/dashboard/web/views.js";

const usage = (date: string, project: string, over: Partial<Row> = {}): Row => ({
  date,
  host: "h",
  tool: "claude_code",
  project,
  model: "claude-opus-5-5",
  requests: 3,
  input: 10,
  output: 20,
  cache_read: 30,
  cache_write: 40,
  unpriced_tokens: 0,
  cost_usd: 1.25,
  cost_logged_usd: 1.25,
  cost_basis: "logged",
  ...over,
});

const DATA: DashboardData = {
  schema: "corlecti-meter/dashboard@1",
  tz: "Europe/Warsaw",
  today: "2026-10-09",
  asOf: { source: "ingest", at: "2026-10-09T11:00:00.000Z" },
  usage: [
    usage("2026-07-01", "alpha"),
    usage("2026-10-06", "</script><b>x"),
    usage("2026-10-09", "alpha", { cost_usd: null, unpriced_tokens: 100, model: "claude-next" }),
  ],
  activity: [
    { date: "2026-10-06", host: "h", prompts: 4 },
    { date: "2026-10-09", host: "h", prompts: null },
  ],
  prompts: [{ date: "2026-10-06", host: "h", kind: "project", name: "alpha", prompts: 4 }],
  hours: [{ date: "2026-10-09", host: "h", hour: 9, requests: 3 }],
  folders: [
    { project: "alpha", folders: [{ folder: "a", cents: 125, requests: 1 }] },
    {
      project: "</script><b>x",
      folders: [
        { folder: "one", cents: 125, requests: 2 },
        { folder: "two", cents: null, requests: 1 },
      ],
    },
  ],
  skipped: { usage: 1 },
  refused: { hours: "a column is missing" },
};

const written = (views: PageViews): Record<string, string[]> =>
  Object.fromEntries(
    (["details", "tables", "drawings", "values", "tips", "projects"] as const).map((name) => [
      name,
      [...views[name]].map(([key, make]) => `${key}: ${make()}`),
    ]),
  );

test("packed rows come back as they were: numbers, texts, nulls and a column of one value", () => {
  const rows: Row[] = [
    { date: "2026-10-08", host: "h", cost_usd: 1.5, note: null },
    { date: "2026-10-09", host: "h", cost_usd: null, note: "x" },
    { date: "2026-10-09", host: "h", cost_usd: 0, note: null },
  ];
  assert.deepEqual(unpackRows(packRows(rows)), rows);
  assert.deepEqual(unpackRows(packRows([])), []);
});

test("every later view of the page's own rows is the view of all the data", () => {
  const all = written(pageViews(model(DATA)));
  assert.deepEqual(written(pageViews(model(unpackData(packData(DATA))))), all);
  assert.equal(all.details?.length, 4 + 101, "week, 30 and 90 days, 12 months, and every day since 1 July");
});

test("the part on show at the start is the same text that the later views would make", () => {
  const page = renderPage(model(DATA));
  const views = pageViews(model(DATA));
  for (const part of [
    views.details.get("week"),
    views.tables.get("week|projects"),
    views.drawings.get("30|cost"),
  ]) {
    assert.ok(part && page.includes(part()));
  }
});

test("no name can end the element that holds the rows", () => {
  const page = localPage(DATA);
  const packed =
    /<script type="application\/json" id="meter-data">([\s\S]*?)<\/script>/.exec(page)?.[1] ?? "";
  assert.ok(!packed.includes("<"));
  assert.deepEqual(
    unpackData(packed).usage.map((r) => r.project),
    ["alpha", "</script><b>x", "alpha"],
  );
});

test("the plan limits, the settings and what no view shows are not repeated in the rows", () => {
  const packed = packData({ ...DATA, limits: [{ window: "seven_day" }], boards: [] } as DashboardData);
  for (const absent of ["seven_day", "boards", "cost_basis", "cost_logged_usd"]) {
    assert.ok(!packed.includes(absent), absent);
  }
});
