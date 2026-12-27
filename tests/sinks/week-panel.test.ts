import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { loadConfig } from "../../src/config/index.js";
import type { DashboardData, Row, Slot } from "../../src/contract/dashboard.js";
import { weekProjection } from "../../src/rules/week.js";
import { bundleSource } from "../../src/sinks/dashboard/bundle.js";
import { buildLocalData } from "../../src/sinks/dashboard/local.js";
import { decodeTable } from "../../src/sinks/dashboard/web/decode.js";
import { limitsNowPanel } from "../../src/sinks/dashboard/web/limits.js";
import { model, type WeekView } from "../../src/sinks/dashboard/web/model.js";
import { renderPage } from "../../src/sinks/dashboard/web/page.js";
import { STYLE } from "../../src/sinks/dashboard/web/style.js";
import { weekPanel } from "../../src/sinks/dashboard/web/week.js";
import { openStore } from "../../src/store/index.js";
import { writeLimitSnapshot } from "../../src/store/limits.js";
import { openReader } from "../../src/store/sources.js";
import { ingestFixtures, tempEnv } from "../cli/rollup-helpers.js";
import { TABLE_SPECS_FOR_TEST } from "./web-specs.js";

// The week panel (page side, with the origin words) draws one week of the weekly limit from the table rows, as steps, and
// never invents a value. The model tests first, then the panel's markup.

/** The moment the pages below are from. */
const AT = Date.parse("2026-12-04T19:00:00.000Z");

function data(over: Partial<DashboardData> = {}): DashboardData {
  return {
    schema: "corlecti-meter/dashboard@1",
    tz: "UTC",
    today: "2026-12-09",
    asOf: { source: "ingest", at: "2026-12-09T11:00:00.000Z" },
    usage: [],
    skipped: {},
    refused: {},
    ...over,
  };
}

/** A `limits` row as this build publishes it. */
function weekRow(over: Row = {}): Row {
  return {
    week_end: "2026-12-02",
    week_start: "2026-11-25",
    used_pct: 30,
    cost_usd: 1000,
    usd_per_pct: 25,
    claude_code_pct: null,
    cowork_pct: null,
    chat_pct: null,
    other_pct: null,
    complete: true,
    readings: 2,
    last_reading_at: "2026-11-28T00:00:00.000Z",
    plan: "Max 5x",
    delta_pct: null,
    pace_pct: null,
    staleness_h: 116,
    first_reading_at: "2026-11-25T22:00:00.000Z",
    plan_origin: "claude_code",
    ...over,
  };
}

test("week panel: model: startsAt is the first curve row's at minus its hour", () => {
  const page = model(
    data({
      limits: [weekRow()],
      limitCurve: [
        { week_end: "2026-12-02", hour: 50, at: "2026-11-27T22:00:00.000Z", used_pct: 30 },
        { week_end: "2026-12-02", hour: 2, at: "2026-11-25T22:00:00.000Z", used_pct: 10 },
      ],
    }),
  );
  assert.equal(page.limitWeeks?.[0]?.startsAt, "2026-11-25T20:00:00.000Z");
  assert.deepEqual(page.limitWeeks?.[0]?.curve, [
    { hour: 2, pct: 10 },
    { hour: 50, pct: 30 },
  ]);
});

test("week panel: model: a week without curve rows has startsAt null, exactly like its curve", () => {
  const page = model(data({ limits: [weekRow()] }));
  assert.equal(page.limitWeeks?.[0]?.curve, null);
  assert.equal(page.limitWeeks?.[0]?.startsAt, null);
});

test("week panel: model: a plan origin other than the two words reads as null", () => {
  const page = model(data({ limits: [weekRow({ plan_origin: "bogus" })] }));
  assert.equal(page.limitWeeks?.[0]?.planOrigin, null);
  const user = model(data({ limits: [weekRow({ plan_origin: "user" })] }));
  assert.equal(user.limitWeeks?.[0]?.planOrigin, "user");
});

/** A finished week of 2026-11-25 20:00 UTC to 2026-12-02 20:00 UTC, as `model()` makes it; `over` states what a test is about. */
function finished(over: Partial<WeekView> = {}): WeekView {
  return {
    weekEnd: "2026-12-02",
    weekStart: "2026-11-25",
    peakPct: 30,
    costUsd: 750,
    usdPerPct: 25,
    complete: true,
    readings: 2,
    lastReadingAt: "2026-11-27T22:00:00.000Z",
    plan: "Max 5x",
    firstReadingAt: "2026-11-25T22:00:00.000Z",
    deltaPct: null,
    pacePct: null,
    stalenessH: 118,
    planOrigin: "claude_code",
    curve: [
      { hour: 2, pct: 10 },
      { hour: 50, pct: 30 },
    ],
    startsAt: "2026-11-25T20:00:00.000Z",
    ...over,
  };
}

/** The running week of 2026-12-02 20:00 UTC to 2026-12-09 20:00 UTC. */
function running(over: Partial<WeekView> = {}): WeekView {
  const last = over.lastReadingAt ?? "2026-12-04T18:30:00.000Z";
  return {
    weekEnd: "2026-12-09",
    weekStart: "2026-12-02",
    peakPct: 20,
    costUsd: 400,
    usdPerPct: 20,
    complete: false,
    readings: 2,
    lastReadingAt: "2026-12-04T18:30:00.000Z",
    plan: "Max 5x",
    firstReadingAt: "2026-12-02T22:00:00.000Z",
    deltaPct: -10,
    pacePct: 4.5,
    stalenessH: null,
    planOrigin: "claude_code",
    curve: [
      { hour: 2, pct: 10 },
      { hour: 40, pct: 20 },
      // the last reading counts, so its hour is in the curve
      {
        hour: Math.floor((Date.parse(last) - Date.parse("2026-12-02T20:00:00.000Z")) / 3_600_000),
        pct: over.levelPct ?? over.peakPct ?? 20,
      },
    ],
    startsAt: "2026-12-02T20:00:00.000Z",
    ...over,
  };
}

/** The `.week` block of one week: from its opening tag to the next block or the end of the panel. */
function blockOf(html: string, weekEnd: string): string {
  const start = html.search(new RegExp(`<div class="week" data-week="${weekEnd}"`));
  assert.ok(start >= 0, `no block for ${weekEnd}`);
  const next = html.slice(start + 1).search(/<div class="week" data-week=/);
  return html.slice(start, next < 0 ? undefined : start + 1 + next);
}

function lineOf(block: string): string | undefined {
  return /<path class="wk-line" d="([^"]*)"/.exec(block)?.[1];
}

test("week panel: a finished week's path starts at its first reading, rises in steps and runs to the reset", () => {
  const html = weekPanel([finished()], "UTC", AT);
  assert.equal(lineOf(blockOf(html, "2026-12-02")), "M8 180 H200 V140 H672");
});

test("week panel: a lower later point adds no step down", () => {
  const html = weekPanel(
    [
      finished({
        curve: [
          { hour: 2, pct: 10 },
          { hour: 50, pct: 30 },
          { hour: 60, pct: 20 },
        ],
      }),
    ],
    "UTC",
    AT,
  );
  assert.equal(lineOf(blockOf(html, "2026-12-02")), "M8 180 H200 V140 H672");
});

test("week panel: the running week's path ends at its last reading, never in the future", () => {
  const html = weekPanel([running()], "UTC", AT);
  // 2026-12-02 20:00 to 2026-12-04 18:30 is 46.5 h: x = 4 * 46.5 = 186
  assert.equal(lineOf(blockOf(html, "2026-12-09")), "M8 180 H160 V160 H186");
});

test("week panel: no path but the even-pace line holds an L, C or Q", () => {
  const html = weekPanel([finished(), running()], "UTC", AT);
  const paths = [...html.matchAll(/ d="([^"]*)"/g)].map((m) => m[1] as string);
  assert.ok(paths.includes("M0 200 L672 0"), "the even-pace line");
  const data = paths.filter((d) => d !== "M0 200 L672 0");
  assert.ok(data.length >= 3, "the week lines and the compare line");
  for (const d of data) assert.doesNotMatch(d, /[LCQlcq]/, d);
});

test("week panel: the previous week on the same plan is overlaid on the week", () => {
  const html = weekPanel([finished(), running()], "UTC", AT);
  const block = blockOf(html, "2026-12-09");
  assert.match(block, /<path class="wk-cmp wk-cmp-line" d="M8 180 H200 V140 H672"/);
  assert.doesNotMatch(block, /No previous week to compare/);
});

test("week panel: a previous week on another plan is not overlaid and the note names its plan", () => {
  const html = weekPanel([finished({ plan: "Max 20x" }), running()], "UTC", AT);
  const block = blockOf(html, "2026-12-09");
  assert.doesNotMatch(block, /wk-cmp-line/);
  assert.match(block, /The previous week was on another plan \(Max 20x\); not compared\./);
});

test("week panel: a previous week more than 8 days earlier is no previous week", () => {
  const html = weekPanel(
    [finished({ weekEnd: "2026-11-30", weekStart: "2026-11-23" }), running()],
    "UTC",
    AT,
  );
  const block = blockOf(html, "2026-12-09");
  assert.doesNotMatch(block, /wk-cmp-line/);
  assert.match(block, /No previous week to compare\./);
});

test("week panel: no projection before 24 h of readings", () => {
  const week = running({
    firstReadingAt: "2026-12-04T00:00:00.000Z",
    lastReadingAt: "2026-12-04T23:00:00.000Z",
  });
  assert.equal(weekProjection(week), null);
  const block = blockOf(weekPanel([week], "UTC", AT), "2026-12-09");
  assert.doesNotMatch(block, /wk-proj/);
  assert.doesNotMatch(block, /At the average pace so far/);
});

test("week panel: after 24 h of readings the projection is drawn dotted, titled, and labelled in the legend, not over the curves", () => {
  const block = blockOf(weekPanel([running()], "UTC", AT), "2026-12-09");
  // 20% at 46.5 h: the average pace runs to the reset at 20 + 20 / 46.5 * 121.5 = 72.3%
  assert.match(
    block,
    /<line class="wk-proj" x1="186" y1="160" x2="672" y2="55.4"><title>At the average pace so far: it should last<\/title><\/line>/,
  );
  assert.doesNotMatch(block, /<text [^>]*wk-proj/);
  assert.match(
    block,
    /<li class="wk-key-proj"[^>]*>[\s\S]*?At the average pace so far: it should last<\/li>/,
  );
  assert.doesNotMatch(block, /wk-fore hot/, "no run-out, no red");
});

test("week panel: a finished week has no projection", () => {
  assert.equal(weekProjection(finished()), null);
  assert.doesNotMatch(weekPanel([finished()], "UTC", AT), /wk-proj/);
});

test("week panel: a pace that leads to 126% at the reset is red, on the curve and in the sentence", () => {
  // 60% at 80 h (2026-12-06 04:00): 100% at hour 133.3
  const week = running({ peakPct: 60, lastReadingAt: "2026-12-06T04:00:00.000Z" });
  assert.deepEqual(weekProjection(week), { h100: 133.3, end: 126 });
  const block = blockOf(weekPanel([week], "UTC", AT), "2026-12-09");
  assert.match(block, /<g class="wk-fore hot"/);
  assert.match(block, /<\/svg>At the average pace so far: it may not last<\/li>/);
  assert.match(block, /<line class="wk-proj" x1="320" y1="80" x2="533.2" y2="0"/);
  const said = limitsNowPanel(undefined, [week], "UTC", Date.parse("2026-12-06T04:10:00.000Z"));
  assert.match(said, /<div class="verdict hot"[^>]*><h2>The weekly limit <em>may not last<\/em>/);
});

test("week panel: a pace that leads to about 100% is not red, and the curve says that it will be close", () => {
  // 50% at 80 h: 100% at hour 160, eight hours before the reset, and 105% at it
  const week = running({ peakPct: 50, lastReadingAt: "2026-12-06T04:00:00.000Z" });
  assert.deepEqual(weekProjection(week), { h100: 160, end: 105 });
  const block = blockOf(weekPanel([week], "UTC", AT), "2026-12-09");
  assert.doesNotMatch(block, /wk-fore hot/);
  assert.match(block, /<\/svg>At the average pace so far: it will be close<\/li>/);
});

test("week panel: the forecast on the curve and the verdict of the sentence end at the same instant, by the page's clock", () => {
  // read at 04:00 of the 6th; the page's data is from three days later, or from the minute after: the instant is the same
  const week = running({ peakPct: 60, lastReadingAt: "2026-12-06T04:00:00.000Z" });
  for (const at of ["2026-12-06T04:01:00.000Z", "2026-12-09T04:00:00.000Z"]) {
    const html = weekPanel([week], "UTC", Date.parse(at));
    const said = limitsNowPanel(undefined, [week], "UTC", Date.parse(at));
    const hot = [...said.matchAll(/<div class="verdict hot"[^>]*data-before="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(hot.at(-1), "2026-12-07T04:00:00.000Z");
    assert.match(html, /<g class="wk-fore hot" data-before="2026-12-07T04:00:00\.000Z"/);
    assert.match(html, /<li class="wk-key-proj" data-before="2026-12-07T04:00:00\.000Z"/);
  }
});

test("week panel: a day after the last reading there is no projection and no red, as the sentence gives no verdict", () => {
  const week = running({ peakPct: 60, lastReadingAt: "2026-12-06T04:00:00.000Z" });
  const before = weekPanel([week], "UTC", Date.parse("2026-12-07T03:59:00.000Z"));
  assert.match(
    before,
    /<g class="wk-fore hot" data-before="2026-12-07T04:00:00\.000Z"><line class="wk-proj"/,
  );
  const after = weekPanel([week], "UTC", Date.parse("2026-12-07T04:00:00.000Z"));
  assert.match(after, /<g class="wk-fore hot" data-before="2026-12-07T04:00:00\.000Z" hidden>/);
  assert.match(after, /<li class="wk-key-proj" data-before="2026-12-07T04:00:00\.000Z" hidden>/);
  // the newest reading is named by its figure, not as the present one
  assert.match(after, /<text class="wk-now"[^>]*>60%<\/text>/);
});

test("week panel: a pace that leads to under 90% does not warn", () => {
  // 40% at 80 h: 84% at the reset
  const week = running({ peakPct: 40, lastReadingAt: "2026-12-06T04:00:00.000Z" });
  assert.deepEqual(weekProjection(week), { h100: 200, end: 84 });
  assert.ok(blockOf(weekPanel([week], "UTC", AT), "2026-12-09").startsWith('<div class="week"'));
  assert.match(
    limitsNowPanel(undefined, [week], "UTC", Date.parse("2026-12-06T04:10:00.000Z")),
    /<div class="verdict fine"[^>]*><h2>The weekly limit <em>should last until the reset<\/em>/,
  );
});

test("week panel: the panel's markup carries no colour and every week rule of the style uses existing tokens only", () => {
  const html = weekPanel(
    [finished(), running({ peakPct: 50, lastReadingAt: "2026-12-06T04:00:00.000Z" })],
    "UTC",
    AT,
  );
  assert.doesNotMatch(html, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|fill="|stroke="/i);
  const tokens = new Set([...STYLE.matchAll(/(--[a-z0-9-]+):/g)].map((m) => m[1]));
  const rules = STYLE.split("\n").filter((line) => /\.wk-|\.week\b|week-cmp/.test(line));
  assert.ok(rules.length >= 5, "the week rules are in the style");
  for (const rule of rules) {
    assert.doesNotMatch(rule, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, rule);
    for (const m of rule.matchAll(/var\((--[a-z0-9-]+)\)/g))
      assert.ok(tokens.has(m[1] as string), `${m[1]} in ${rule}`);
  }
});

test("week panel: a plan named like markup reaches the page escaped", () => {
  const evil = "<img src=x onerror=alert(1)>";
  for (const html of [
    weekPanel([finished({ plan: evil })], "UTC", AT),
    limitsNowPanel(undefined, [running({ plan: evil })], "UTC", 0),
  ]) {
    assert.equal(html.includes(evil), false);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  }
});

test("week panel: the plan's origin is said in words, and a plan without one is its name alone", () => {
  assert.match(weekPanel([finished()], "UTC", AT), /Plan Max 5x · from Claude Code/);
  assert.match(
    weekPanel([finished({ plan: "Max 20x", planOrigin: "user" })], "UTC", AT),
    /Plan Max 20x · set by you/,
  );
  const bare = weekPanel([finished({ planOrigin: null })], "UTC", AT);
  assert.match(bare, /Plan Max 5x</);
  assert.doesNotMatch(bare, /Max 5x ·/);
  const now = limitsNowPanel(
    { fetchedAt: null, windows: [], problem: null, plan: "Max 20x", planOrigin: "user" },
    undefined,
    "UTC",
    0,
  );
  assert.match(now, /Plan: Max 20x \(set by you\)/);
  // the running week's plan stands beside the sentence, once
  assert.doesNotMatch(weekPanel([running()], "UTC", AT), /Max 5x/);
  assert.match(limitsNowPanel(undefined, [running()], "UTC", 0), /Plan: Max 5x \(from Claude Code\)/);
});

/** The names and values of a week's numbers row that are on show. */
function numbersOf(block: string): [string, string][] {
  const list = /<dl class="wk-nums">(.*?)<\/dl>/.exec(block)?.[1] ?? "";
  return [...list.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map((m) => [
    (m[1] ?? "").replace(/<span[^>]* hidden>.*?<\/span>/g, "").replace(/<[^>]*>/g, ""),
    m[2] ?? "",
  ]);
}

test("week panel: the running week is compared with last week at the same hour only, never with the whole of it", () => {
  assert.deepEqual(numbersOf(blockOf(weekPanel([running()], "UTC", AT), "2026-12-09")), [
    ["Peak", "20%"],
    ["vs last week at this hour", "+4.5 pts"],
    ["≈ API $ in week", "≈ $400.00"],
    ["$ per 1%", "$20.00"],
  ]);
});

test("week panel: an hour after the page's data the comparison is of the last update, not of this hour", () => {
  const html = weekPanel([running()], "UTC", AT);
  assert.match(html, /<span data-before="2026-12-04T20:00:00.000Z">vs last week at this hour<\/span>/);
  assert.match(
    html,
    /<span data-after="2026-12-04T20:00:00.000Z" hidden>vs last week at the last update<\/span>/,
  );
});

test("week panel: a finished week is compared with the week before", () => {
  const done = numbersOf(blockOf(weekPanel([finished({ deltaPct: -10 })], "UTC", AT), "2026-12-02"));
  assert.deepEqual(done[1], ["vs the week before", "-10 pts"]);
});

test("week panel: a comparison that does not exist is left out", () => {
  const html = weekPanel([finished({ deltaPct: null }), running({ pacePct: null })], "UTC", AT);
  assert.doesNotMatch(html, /vs last week|vs the week before/);
});

test("week panel: a cost figure is a dash where one week lacks it, and gone where every week does", () => {
  const names = (weeks: WeekView[]): string[] =>
    numbersOf(blockOf(weekPanel(weeks, "UTC", AT), "2026-12-09")).map(([name, value]) => `${name} ${value}`);
  assert.ok(names([finished({ usdPerPct: 21 }), running({ usdPerPct: null })]).includes("$ per 1% —"));
  const none = names([
    finished({ usdPerPct: null, costUsd: null }),
    running({ usdPerPct: null, costUsd: null }),
  ]);
  assert.deepEqual(none, ["Peak 20%", "vs last week at this hour +4.5 pts"]);
});

test("week panel: a finished week read long before its reset says how stale its figures are", () => {
  const html = weekPanel([finished({ stalenessH: 118 })], "UTC", AT);
  assert.ok(html.includes("Last reading 118 h before the reset; use after it is not counted."), html);
  assert.doesNotMatch(weekPanel([finished({ stalenessH: 0 })], "UTC", AT), /Last reading/);
});

test("week panel: a week without a curve shows its numbers only and says why", () => {
  const block = blockOf(weekPanel([finished({ curve: null, startsAt: null })], "UTC", AT), "2026-12-02");
  assert.doesNotMatch(block, /<svg/);
  assert.match(block, /<dt>Peak<\/dt><dd>30%<\/dd>/);
  assert.ok(
    block.includes(
      "No hourly readings for this week (the table Plan limit by hour of week is off, or the week is older than 8 weeks).",
    ),
    block,
  );
});

test("week panel: the newest week is shown and the others are hidden, each with its pager label", () => {
  const html = weekPanel([finished(), running()], "UTC", AT);
  assert.match(html, /<div class="week" data-week="2026-12-02" hidden>/);
  assert.match(html, /<div class="week" data-week="2026-12-09" data-now>/);
  assert.match(blockOf(html, "2026-12-09"), /<span class="wk-label">2 Dec – 9 Dec<\/span>/);
  assert.match(blockOf(html, "2026-12-09"), /data-act="week-next" aria-label="Next week" disabled/);
  assert.match(blockOf(html, "2026-12-02"), /data-act="week-prev" aria-label="Previous week" disabled/);
  assert.match(html, /<svg [^>]*role="img" aria-label="Weekly limit, 2 Dec – 9 Dec: peak 20%"/);
});

/** The synthetic fixture store with two literal limit snapshots, as `dashboard-parity.test.ts` builds it. */
async function fixtureData(): Promise<DashboardData> {
  const env = tempEnv({ limits: { publish: true } });
  await ingestFixtures(env);
  const store = openStore(env.db);
  writeLimitSnapshot(
    store,
    "2026-10-02T10:00:00.000Z",
    [{ window: "seven_day", utilization: 55, resetsAt: "2026-10-07T19:59:59.815Z" }],
    null,
    { tier: "max_5x", name: "Max 5x" },
  );
  writeLimitSnapshot(
    store,
    "2026-10-09T10:00:00.000Z",
    [{ window: "seven_day", utilization: 31, resetsAt: "2026-10-14T19:59:59.815Z" }],
    null,
    { tier: "max_5x", name: "Max 5x" },
  );
  store.close();
  const reader = openReader(env.db);
  assert.ok(reader);
  try {
    const config = loadConfig({ path: env.config, env: { HOME: env.dir } });
    return buildLocalData(reader, config, "2026-10-09T12:00:00.000Z", env.dir);
  } finally {
    reader.close();
  }
}

function throughTheBoard(a: DashboardData): DashboardData {
  const b: DashboardData = { ...a };
  const slots: Slot[] = ["usage", "activity", "prompts", "hours", "limits", "limitsNow", "limitCurve"];
  for (const slot of slots) {
    const rows = a[slot];
    if (rows === undefined) continue;
    const spec = TABLE_SPECS_FOR_TEST[slot];
    const columns = ["key", ...spec.map((c) => c.id)];
    const answered = rows.map((row, i) => [
      `synthetic-key-${i}`,
      ...spec.map((c) => {
        const cell = row[c.id];
        return (c.type === "integer" || c.type === "money") && typeof cell === "number" ? String(cell) : cell;
      }),
    ]);
    const decoded = decodeTable(
      slot,
      spec.map((c) => ({ id: c.id, type: c.type })),
      [{ columns, rows: answered }],
    );
    assert.ok(decoded.ok, slot);
    if (decoded.ok) b[slot] = decoded.rows;
  }
  return b;
}

test("week panel: the local and the decoded rows render the same page, with the week chart", async () => {
  const a = await fixtureData();
  const local = renderPage(model(a));
  assert.equal(renderPage(model(throughTheBoard(a))), local);
  const week =
    /<section data-panel="limits-week" id="limits-week">[\s\S]*?<\/section>/.exec(local)?.[0] ?? "";
  assert.match(week, /<svg/);
});

test("week panel: the bundle run in a bare vm context renders the week chart the Node renderer renders", async () => {
  const a = await fixtureData();
  const context: { MeterDashboard?: Record<string, (...args: never[]) => unknown> } = {};
  runInNewContext(bundleSource(), context);
  const browser = context.MeterDashboard;
  assert.ok(browser !== undefined);
  const render = browser.renderPage as (m: unknown) => string;
  const build = browser.model as (d: DashboardData) => unknown;
  const html = render(build(a));
  assert.equal(html, renderPage(model(a)));
  assert.match(html, /data-panel="limits-week"/);
});

test("week panel: the local page without any limit row shows how to get readings", () => {
  const page = model(data({ today: "2026-12-09" }));
  const html = renderPage(page);
  const note = /<section data-panel="limits-start"[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? "";
  assert.match(note, /<h2>Plan limits are <em>not connected<\/em><\/h2>/);
  assert.match(note, /No plan-limit readings yet\./);
  // the page cannot see the config: the switch is named first, for a config that turned limits off
  assert.ok(note.indexOf("meter config set limits.enabled true") >= 0, note);
  assert.ok(
    note.indexOf("meter config set limits.enabled true") < note.indexOf("meter statusline install"),
    note,
  );
  assert.match(note, /<code>meter statusline install<\/code>/);
  assert.match(note, /<code>meter limits record &lt;percent&gt;<\/code>/);
  // naming the plan connects nothing, so it is no step here
  assert.doesNotMatch(note, /limits\.plan/);
});

test("week panel: the getting-started note is not on a board page, nor when a limit table was refused", () => {
  const board = renderPage(model(data({ asOf: { source: "board", at: "2026-12-09T11:00:00.000Z" } })));
  assert.doesNotMatch(board, /data-panel="limits-start"/);
  const refused = renderPage(model(data({ refused: { limits: "a column is missing" } })));
  assert.doesNotMatch(refused, /data-panel="limits-start"/);
  const withWeeks = renderPage(model(data({ limits: [weekRow()] })));
  assert.doesNotMatch(withWeeks, /data-panel="limits-start"/);
});

test("week panel: the compare legend names the previous week by its range, start to reset", () => {
  const block = blockOf(weekPanel([finished(), running()], "UTC", AT), "2026-12-09");
  assert.match(block, /Previous week \(25 Nov – 2 Dec\)/);
});

test("week panel: a previous week on the same plan without a curve says so in one line", () => {
  const block = blockOf(
    weekPanel([finished({ curve: null, startsAt: null }), running()], "UTC", AT),
    "2026-12-09",
  );
  assert.doesNotMatch(block, /wk-cmp-line/);
  assert.match(block, /<p class="note wk-cmp">Previous week has no hourly curve\.<\/p>/);
});

test("week panel: the compare line differs from the week, the even pace and the projection by its dash", () => {
  const dashOf = (cls: string): string | null => {
    const rule = new RegExp(`^\\.${cls} \\{([^}]*)\\}`, "m").exec(STYLE)?.[1] ?? "";
    return /stroke-dasharray: ([^;]+);/.exec(rule)?.[1] ?? null;
  };
  const dashes = [dashOf("wk-line"), dashOf("wk-cmp-line"), dashOf("wk-even"), dashOf("wk-proj")];
  assert.equal(dashes[0], null, "this week is solid");
  assert.notEqual(dashes[1], null, "the compare week is dashed");
  assert.equal(new Set(dashes).size, 4, JSON.stringify(dashes));
});

test("week panel: the line steps down at an hour that holds a grant, then rises from there", () => {
  const week = running({
    peakPct: 66,
    levelPct: 34,
    grantedPct: 47,
    lastReadingAt: "2026-12-05T12:00:00.000Z",
    curve: [
      { hour: 2, pct: 66 },
      { hour: 40, pct: 19, granted: 47 },
      { hour: 50, pct: 18 },
      { hour: 64, pct: 34 },
    ],
  });
  assert.equal(lineOf(blockOf(weekPanel([week], "UTC", AT), "2026-12-09")), "M8 68 H160 V162 H256 V132");
});

test("week panel: two grants step the line down twice, the second time to 0", () => {
  const week = running({
    peakPct: 66,
    levelPct: 0,
    grantedPct: 113,
    lastReadingAt: "2026-12-06T12:00:00.000Z",
    curve: [
      { hour: 2, pct: 66 },
      { hour: 40, pct: 19, granted: 47 },
      { hour: 60, pct: 66 },
      { hour: 80, pct: 0, granted: 66 },
      { hour: 88, pct: 0 },
    ],
  });
  assert.equal(
    lineOf(blockOf(weekPanel([week], "UTC", AT), "2026-12-09")),
    "M8 68 H160 V162 H240 V68 H320 V200 H352",
  );
});

test("week panel: the week's facts show the points given back only when some were", () => {
  const given = blockOf(
    weekPanel([running({ peakPct: 66, levelPct: 34, grantedPct: 47 })], "UTC", AT),
    "2026-12-09",
  );
  assert.ok(given.includes("<dt>Given back</dt><dd>+47 pts</dd>"), given);
  const none = blockOf(weekPanel([running({ levelPct: 20, grantedPct: 0 })], "UTC", AT), "2026-12-09");
  assert.doesNotMatch(none, /Given back/);
});

test("week panel: after a grant the projection starts at the level and runs at the consumption's pace", () => {
  // hLast 80 (2026-12-06 04:00), level 30, 40 given back: pace 70 / 80; 80 + 70 * 80 / 70 = 160
  const week = running({
    peakPct: 60,
    levelPct: 30,
    grantedPct: 40,
    lastReadingAt: "2026-12-06T04:00:00.000Z",
  });
  assert.deepEqual(weekProjection(week), { h100: 160, end: 107 });
  assert.match(
    blockOf(weekPanel([week], "UTC", AT), "2026-12-09"),
    /<line class="wk-proj" x1="320" y1="140" x2="640" y2="0"/,
  );
});
