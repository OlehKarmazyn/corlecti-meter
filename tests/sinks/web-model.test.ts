import assert from "node:assert/strict";
import { test } from "node:test";
import type { DashboardData, Row } from "../../src/contract/dashboard.js";
import { model, type PeriodView } from "../../src/sinks/dashboard/web/model.js";
import { period } from "./fixtures.js";

// a PeriodObject is assignable to the renderer's PeriodView (a compile-time check: tests/tsconfig builds this file)
const assignable: PeriodView = period();

function usage(date: string, over: Row = {}): Row {
  return {
    date,
    host: "h",
    tool: "claude_code",
    project: "alpha",
    model: "claude-opus-5-5",
    requests: 1,
    input: 0,
    output: 0,
    cache_read: 0,
    cache_write: 0,
    unpriced_tokens: 0,
    cost_usd: 100,
    cost_logged_usd: 100,
    cost_basis: "cc_allocated",
    ...over,
  };
}

function data(over: Partial<DashboardData> = {}): DashboardData {
  return {
    schema: "corlecti-meter/dashboard@1",
    tz: "UTC",
    today: "2026-10-03",
    asOf: { source: "ingest", at: "2026-10-03T11:00:00.000Z" },
    usage: [],
    skipped: {},
    refused: {},
    ...over,
  };
}

test("a PeriodObject is a PeriodView", () => {
  assert.equal(assignable.kind, "month");
});

test("a day with no rows between two days with rows exists and costs 0", () => {
  const page = model(data({ usage: [usage("2026-10-01"), usage("2026-10-03")] }));
  assert.deepEqual(
    page.days.map((d) => d.period.period),
    ["2026-10-01", "2026-10-02", "2026-10-03"],
  );
  const empty = page.days[1]?.period;
  assert.equal(empty?.totals.cost_usd, 0);
  assert.equal(empty?.totals.requests, 0);
  assert.deepEqual(empty?.rows, []);
});

/** The rows of a running limit week that began on Thursday 1 October at 20:00, as the local shell gives them. */
const WEEK = {
  startsAt: "2026-10-01T20:00:00.000Z",
  resetsAt: "2026-10-08T20:00:00.000Z",
  usage: [
    usage("2026-10-01", { cost_usd: 250, requests: 3, input: 7 }),
    usage("2026-10-01", { project: "beta" }),
  ],
  prompts: [
    { date: "2026-10-01", host: "h", kind: "project", name: "alpha", prompts: 4 },
    { date: "2026-10-01", host: "h", kind: "model", name: "claude-opus-5-5", prompts: 4 },
  ],
  hours: [...new Array<number>(20).fill(0), 4, 0, 0, 0],
  promptCount: 4,
  sessions: 2,
  previousCents: 700,
};

test("the local page's limit week is its own rows, counted from the reset", () => {
  const { week } = model(data({ usage: [usage("2026-10-01", { cost_usd: 900 })], limitWeek: WEEK }));
  assert.equal(week?.exact, true);
  assert.equal(week?.startDay, "2026-10-01");
  assert.equal(week?.window.period.totals.cost_usd, 3.5);
  assert.equal(week?.window.period.totals.requests, 4);
  assert.equal(week?.window.period.totals.prompts, 4);
  assert.equal(week?.window.period.totals.sessions, 2);
  assert.equal(week?.window.period.days[0]?.by_hour[20], 4);
  assert.deepEqual([...(week?.window.prompts ?? [])], [["alpha", 4]]);
  assert.equal(week?.window.period.trend.cost_change_pct, -50);
});

/** A board's row of the weekly window: read an hour ago, resetting on Thursday 8 October at 20:00. */
function weekly(over: Row = {}): Row {
  return {
    window: "seven_day",
    used_pct: 30,
    resets_at: "2026-10-08T20:00:00.000Z",
    fetched_at: "2026-10-03T10:00:00.000Z",
    ...over,
  };
}

test("a board's limit week is the whole days since the reset's day, against the same days a week before", () => {
  const { week } = model(
    data({
      asOf: { source: "board", at: "2026-10-03T11:00:00.000Z" },
      usage: [
        usage("2026-09-24", { cost_usd: 200 }),
        usage("2026-09-28", { cost_usd: 5000 }),
        usage("2026-10-01", { cost_usd: 100 }),
        usage("2026-10-03", { cost_usd: 200 }),
      ],
      limitsNow: [weekly()],
    }),
  );
  assert.equal(week?.exact, false);
  assert.equal(week?.startDay, "2026-10-01");
  assert.equal(week?.window.period.totals.cost_usd, 3);
  assert.equal(week?.window.period.trend.cost_usd, 2);
  assert.equal(week?.window.period.trend.cost_change_pct, 50);
});

test("a board whose weekly reset has passed, or that has no limits, has no limit week", () => {
  const board = { source: "board" as const, at: "2026-10-03T11:00:00.000Z" };
  const passed = weekly({ resets_at: "2026-10-03T10:30:00.000Z" });
  assert.equal(
    model(data({ asOf: board, usage: [usage("2026-10-03")], limitsNow: [passed] })).week,
    undefined,
  );
  assert.equal(model(data({ asOf: board, usage: [usage("2026-10-03")] })).week, undefined);
});

test("a day whose every row is unpriced has cost null, a day mixing both keeps the priced sum", () => {
  const page = model(
    data({
      usage: [
        usage("2026-10-01", { cost_usd: null, cost_logged_usd: null }),
        usage("2026-10-02", { cost_usd: null }),
        usage("2026-10-02", { model: "m2", cost_usd: 250 }),
      ],
    }),
  );
  assert.equal(page.days[0]?.period.totals.cost_usd, null);
  assert.equal(page.days[0]?.period.rows[0]?.cost_usd, null);
  assert.equal(page.days[1]?.period.totals.cost_usd, 2.5);
});

test("prompts and sessions are null without the activity table and the day's figures with it", () => {
  const without = model(data({ usage: [usage("2026-10-03")] }));
  assert.equal(without.days[0]?.period.totals.prompts, null);
  assert.equal(without.days[0]?.period.totals.sessions, null);
  assert.equal(without.has.activity, false);
  const withIt = model(
    data({
      usage: [usage("2026-10-03")],
      activity: [{ date: "2026-10-03", host: "h", prompts: 7, requests: 1, sessions: 2 }],
    }),
  );
  assert.equal(withIt.days[0]?.period.totals.prompts, 7);
  assert.equal(withIt.days[0]?.period.totals.sessions, 2);
  assert.equal(withIt.has.activity, true);
});

test("a sessions cell that is null makes the day's sessions null, and a window with such a day has null sessions", () => {
  const page = model(
    data({
      today: "2026-10-03",
      usage: [usage("2026-10-01"), usage("2026-10-02"), usage("2026-10-03")],
      activity: [
        { date: "2026-10-01", host: "h", prompts: 1, requests: 1, sessions: null },
        { date: "2026-10-02", host: "h", prompts: 2, requests: 1, sessions: 3 },
        { date: "2026-10-03", host: "h", prompts: 4, requests: 1, sessions: 5 },
      ],
    }),
  );
  assert.equal(page.days[0]?.period.totals.sessions, null);
  assert.equal(page.last7.period.totals.sessions, null);
  assert.equal(page.last7.period.totals.prompts, 7);
  assert.equal(page.days[1]?.period.totals.sessions, 3);
});

test("a window whose active days all know their sessions adds them", () => {
  const page = model(
    data({
      usage: [usage("2026-10-02"), usage("2026-10-03")],
      activity: [
        { date: "2026-10-02", host: "h", prompts: 2, requests: 1, sessions: 3 },
        { date: "2026-10-03", host: "h", prompts: 4, requests: 1, sessions: 5 },
      ],
    }),
  );
  assert.equal(page.last7.period.totals.sessions, 8);
});

test("a row dated 0001-01-01 or 0050-06-01 is skipped and counted in every slot; days end at today", () => {
  const page = model(
    data({
      usage: [usage("0001-01-01"), usage("0050-06-01"), usage("2026-10-03")],
      activity: [{ date: "0001-01-01", host: "h", prompts: 1, requests: 1, sessions: 1 }],
      prompts: [{ date: "0050-06-01", host: "h", kind: "project", name: "p", prompts: 1 }],
      hours: [{ date: "0001-01-01", host: "h", h00: 1 }],
    }),
  );
  assert.deepEqual(page.skipped, { usage: 2, activity: 1, prompts: 1, hours: 1 });
  assert.equal(page.days.length, 1);
  assert.equal(page.days[0]?.period.period, "2026-10-03");
});

test("a usage row dated after today is skipped and counted", () => {
  const page = model(data({ usage: [usage("2026-10-04"), usage("2026-10-03")] }));
  assert.deepEqual(page.skipped, { usage: 1 });
  assert.equal(page.days.length, 1);
});

test("the 7-day cost is the sum of its days to the cent", () => {
  const page = model(
    data({
      usage: [
        usage("2026-10-01", { cost_usd: 10 }),
        usage("2026-10-02", { cost_usd: 20 }),
        usage("2026-10-03", { cost_usd: 33 }),
      ],
    }),
  );
  assert.equal(page.last7.period.totals.cost_usd, 0.63);
  assert.equal(page.last7.period.totals.requests, 3);
  assert.equal(page.last7.period.period, "2026-09-27");
  assert.equal(page.last30.period.period, "2026-09-04");
  assert.equal(page.last7.period.rows.length, 1);
  assert.equal(page.last7.period.rows[0]?.cost_usd, 0.63);
});

test("a window excludes days outside it", () => {
  const page = model(
    data({
      today: "2026-10-09",
      usage: [
        usage("2026-10-02", { cost_usd: 500 }),
        usage("2026-10-03", { cost_usd: 100 }),
        usage("2026-10-09", { cost_usd: 100 }),
      ],
    }),
  );
  // the 7 days ending 2026-10-09 start on 2026-10-03
  assert.equal(page.last7.period.totals.cost_usd, 2);
  assert.equal(page.last30.period.totals.cost_usd, 7);
});

test("the trend is the change against the previous day, one decimal, by the rollup's formula", () => {
  const page = model(
    data({ usage: [usage("2026-10-02", { cost_usd: 300 }), usage("2026-10-03", { cost_usd: 400 })] }),
  );
  const today = page.days[1]?.period.trend;
  assert.equal(today?.previous_period, "2026-10-02");
  assert.equal(today?.cost_usd, 3);
  assert.equal(today?.requests, 1);
  assert.equal(today?.cost_change_pct, 33.3);
  const first = page.days[0]?.period.trend;
  assert.equal(first?.cost_change_pct, null, "the day before the first has no cost: no change against 0");
});

test("the trend of a day after an all-unpriced day is null, never a change against 0", () => {
  const page = model(
    data({ usage: [usage("2026-10-02", { cost_usd: null }), usage("2026-10-03", { cost_usd: 400 })] }),
  );
  assert.equal(page.days[1]?.period.trend.cost_usd, null);
  assert.equal(page.days[1]?.period.trend.cost_change_pct, null);
});

test("the 7-day trend compares with the 7 days before them", () => {
  const page = model(
    data({
      today: "2026-10-14",
      usage: [
        usage("2026-10-01", { cost_usd: 400 }),
        usage("2026-10-02", { cost_usd: 600 }),
        usage("2026-10-08", { cost_usd: 1500 }),
      ],
    }),
  );
  assert.equal(page.last7.period.trend.previous_period, "2026-10-01");
  assert.equal(page.last7.period.trend.cost_usd, 10);
  assert.equal(page.last7.period.trend.cost_change_pct, 50);
});

test("the board's rule is the whole table's first day: a window before it has no percentage, its cost stays", () => {
  const rows = [usage("2026-10-02", { cost_usd: 1000 }), usage("2026-10-08", { cost_usd: 1500 })];
  const trend = model(data({ today: "2026-10-14", usage: rows })).last7.period.trend;
  assert.deepEqual(trend, {
    previous_period: "2026-10-01",
    cost_usd: 10,
    requests: 1,
    cost_change_pct: null,
  });
});

test("the month list starts at the first month of data", () => {
  const page = model(data({ today: "2026-10-09", usage: [usage("2026-08-15")] }));
  assert.deepEqual(
    page.months.map((m) => m.period),
    ["2026-08", "2026-09", "2026-10"],
  );
});

test("the month list is the last 12 months when the history is longer", () => {
  const page = model(data({ today: "2026-10-09", usage: [usage("2024-01-05")] }));
  assert.equal(page.months.length, 12);
  assert.equal(page.months[0]?.period, "2025-11");
  assert.equal(page.months[11]?.period, "2026-10");
});

test("a month is the sum of its days and its trend is against the month before", () => {
  const page = model(
    data({
      today: "2026-10-09",
      usage: [
        usage("2026-08-31", { cost_usd: 100 }),
        usage("2026-09-10", { cost_usd: 1000 }),
        usage("2026-10-01", { cost_usd: 700 }),
        usage("2026-10-09", { cost_usd: 800 }),
      ],
    }),
  );
  const october = page.months.find((m) => m.period === "2026-10");
  assert.equal(october?.totals.cost_usd, 15);
  assert.equal(october?.kind, "month");
  assert.equal(october?.trend.previous_period, "2026-09");
  assert.equal(october?.trend.cost_change_pct, 50);
});

test("the rows of a window are merged by host, tool, project and model, cents exact", () => {
  const page = model(
    data({
      usage: [
        usage("2026-10-02", { cost_usd: 10, requests: 2, input: 5 }),
        usage("2026-10-03", { cost_usd: 20, requests: 3, input: 7 }),
        usage("2026-10-03", { project: "beta", cost_usd: 1 }),
      ],
    }),
  );
  const rows = page.last7.period.rows;
  assert.equal(rows.length, 2);
  const alpha = rows.find((r) => r.project === "alpha");
  assert.equal(alpha?.requests, 5);
  assert.equal(alpha?.input, 12);
  assert.equal(alpha?.cost_usd, 0.3);
});

test("prompts per project and per model come from the prompts rows, a null model name is the no-reply key", () => {
  const page = model(
    data({
      usage: [usage("2026-10-03")],
      prompts: [
        { date: "2026-10-03", host: "h", kind: "project", name: "alpha", prompts: 4 },
        { date: "2026-10-03", host: "h", kind: "model", name: "claude-opus-5-5", prompts: 3 },
        { date: "2026-10-03", host: "h", kind: "model", name: null, prompts: 1 },
      ],
    }),
  );
  const today = page.days[0];
  assert.deepEqual([...(today?.prompts ?? [])], [["alpha", 4]]);
  assert.deepEqual([...(today?.modelPrompts ?? [])].sort(), [
    ["", 1],
    ["claude-opus-5-5", 3],
  ]);
  assert.deepEqual([...page.last7.prompts], [["alpha", 4]]);
});

test("the hours row gives the day's by_hour, zeros when there is none", () => {
  const hours: Row = { date: "2026-10-03", host: "h" };
  for (let h = 0; h < 24; h++) hours[`h${String(h).padStart(2, "0")}`] = h === 9 ? 6 : 0;
  const page = model(data({ usage: [usage("2026-10-02"), usage("2026-10-03")], hours: [hours] }));
  assert.equal(page.days[1]?.period.days[0]?.by_hour[9], 6);
  assert.deepEqual(page.days[0]?.period.days[0]?.by_hour, new Array<number>(24).fill(0));
  assert.equal(page.has.hours, true);
});

test("the host is the activity host, else the first usage host", () => {
  const rows = [usage("2026-10-03", { host: "zeta" }), usage("2026-10-03", { host: "alpha" })];
  assert.equal(model(data({ usage: rows })).host, "alpha");
  assert.equal(
    model(
      data({
        usage: rows,
        activity: [{ date: "2026-10-03", host: "mac", prompts: 1, requests: 1, sessions: 1 }],
      }),
    ).host,
    "mac",
  );
});

test("an empty store has one day, today, with zero counts, and its cost is 0", () => {
  const page = model(data());
  assert.equal(page.days.length, 1);
  assert.equal(page.days[0]?.period.period, "2026-10-03");
  assert.equal(page.days[0]?.period.totals.requests, 0);
  assert.equal(page.days[0]?.period.totals.cost_usd, 0);
  assert.equal(page.lastIngestAt, "2026-10-03T11:00:00.000Z");
});

test("a store that was never read has every cost null, never 0", () => {
  const page = model(data({ asOf: { source: "ingest", at: null } }));
  assert.equal(page.lastIngestAt, null);
  assert.equal(page.days[0]?.period.totals.cost_usd, null);
  assert.equal(page.days[0]?.period.totals.cost_logged_usd, null);
  assert.equal(page.last7.period.totals.cost_usd, null);
  assert.equal(page.last30.period.totals.cost_usd, null);
  assert.equal(page.months[0]?.totals.cost_usd, null);
  const withRows = model(data({ asOf: { source: "ingest", at: null }, usage: [usage("2026-10-03")] }));
  assert.equal(withRows.days[0]?.period.rows[0]?.cost_usd, null);
  assert.equal(withRows.days[0]?.period.totals.cost_usd, null);
  assert.equal(withRows.last7.period.rows[0]?.cost_usd, null);
});

test("a store never read has no dollars on its limit weeks either", () => {
  const page = model(
    data({
      asOf: { source: "ingest", at: null },
      limits: [
        {
          week_end: "2026-09-27",
          week_start: "2026-09-20",
          used_pct: 41,
          cost_usd: 1234,
          usd_per_pct: 30,
          complete: true,
          readings: 12,
          last_reading_at: "2026-09-27T10:00:00.000Z",
          plan: null,
        },
      ],
    }),
  );
  assert.equal(page.limitWeeks?.[0]?.costUsd, null);
  assert.equal(page.limitWeeks?.[0]?.usdPerPct, null);
  assert.equal(page.limitWeeks?.[0]?.peakPct, 41);
});

test("skipped and refused pass through, and a refused slot is not present", () => {
  const page = model(
    data({
      usage: [usage("2026-10-03")],
      hours: [],
      skipped: { usage: 2 },
      refused: { hours: "required column is missing" },
    }),
  );
  assert.deepEqual(page.skipped, { usage: 2 });
  assert.deepEqual(page.refused, { hours: "required column is missing" });
  assert.equal(page.has.hours, false);
  assert.equal(page.has.usage, true);
});

function limitNow(window: string, over: Row = {}): Row {
  return {
    window,
    used_pct: 10,
    resets_at: "2026-10-04T00:00:00.000Z",
    fetched_at: "2026-10-03T10:00:00.000Z",
    plan: null,
    problem: null,
    problem_since: null,
    claude_code_pct: null,
    cowork_pct: null,
    chat_pct: null,
    other_pct: null,
    usd_per_pct: null,
    usd_withheld: null,
    split_from: null,
    split_to: null,
    claude_code_usd: null,
    ...over,
  };
}

test("limit windows are sorted five_hour, seven_day, seven_day_opus, seven_day_sonnet, then by name", () => {
  const page = model(
    data({
      limitsNow: [
        limitNow("zeta"),
        limitNow("seven_day_sonnet"),
        limitNow("five_hour", { fetched_at: "2026-10-03T10:05:00.000Z", plan: "Max 5x" }),
        limitNow("alpha"),
        limitNow("seven_day"),
        limitNow("seven_day_opus", { problem: "stage failed", problem_since: "2026-10-03T09:00:00.000Z" }),
      ],
    }),
  );
  assert.deepEqual(
    page.limits?.windows.map((w) => w.window),
    ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "alpha", "zeta"],
  );
  assert.equal(page.limits?.fetchedAt, "2026-10-03T10:05:00.000Z");
  assert.equal(page.limits?.plan, "Max 5x");
  assert.deepEqual(page.limits?.problem, { reason: "stage failed", since: "2026-10-03T09:00:00.000Z" });
  assert.equal(page.limits?.windows[0]?.utilization, 10);
});

test("the product split of the seven_day row becomes the breakdown, its shares sum to 100", () => {
  const page = model(
    data({
      limitsNow: [
        limitNow("seven_day", {
          claude_code_pct: 50,
          cowork_pct: 30,
          chat_pct: 20,
          usd_per_pct: 200,
          split_from: "2026-10-01T00:00:00.000Z",
          split_to: "2026-10-03T10:00:00.000Z",
        }),
      ],
    }),
  );
  const split = page.limits?.breakdown;
  assert.deepEqual(
    split?.rows.map((r) => [r.key, r.displayName, r.percent, r.percentOfLimit, r.usd, r.basis]),
    [
      ["claude_code", "Claude Code", 50, 50, 100, "measured"],
      ["cowork", "Cowork", 30, 30, 60, "estimate"],
      ["chat", "Chats", 20, 20, 40, "estimate"],
    ],
  );
  assert.equal(
    split?.rows.reduce((a, r) => a + r.percent, 0),
    100,
  );
  assert.equal(split?.usdPerPercent, 2);
  assert.equal(split?.limitUsd, 200);
  assert.equal(split?.windowStartedAt, "2026-10-01T00:00:00.000Z");
  assert.equal(split?.asOf, "2026-10-03T10:00:00.000Z");
});

test("a split without a price per point has no dollars and a withheld reason", () => {
  const page = model(
    data({
      limitsNow: [
        limitNow("seven_day", { claude_code_pct: 40, other_pct: 10, usd_withheld: "base too small" }),
      ],
    }),
  );
  const split = page.limits?.breakdown;
  assert.deepEqual(
    split?.rows.map((r) => r.usd),
    [null, null],
  );
  assert.equal(split?.usdPerPercent, null);
  assert.equal(split?.limitUsd, null);
  assert.equal(split?.withheld, "base too small");
});

test("a seven_day row without a split has no breakdown, and an empty limitsNow table has no windows", () => {
  assert.equal(model(data({ limitsNow: [limitNow("seven_day")] })).limits?.breakdown, undefined);
  const none = model(data({ limitsNow: [] }));
  assert.deepEqual(none.limits, { fetchedAt: null, windows: [], problem: null });
  assert.equal(model(data()).limits, undefined);
});

test("the weeks of the limits table become week views in dollars, oldest first", () => {
  const week = (end: string, over: Row = {}): Row => ({
    week_end: end,
    week_start: "2026-09-20",
    used_pct: 41,
    cost_usd: 1234,
    usd_per_pct: 30,
    claude_code_pct: null,
    cowork_pct: null,
    chat_pct: null,
    other_pct: null,
    complete: true,
    readings: 12,
    last_reading_at: "2026-09-27T10:00:00.000Z",
    plan: "Max 5x",
    ...over,
  });
  const page = model(
    data({ limits: [week("2026-10-04", { cost_usd: null, plan: null }), week("2026-09-27")] }),
  );
  assert.deepEqual(
    page.limitWeeks?.map((w) => w.weekEnd),
    ["2026-09-27", "2026-10-04"],
  );
  assert.deepEqual(page.limitWeeks?.[0], {
    weekEnd: "2026-09-27",
    weekStart: "2026-09-20",
    peakPct: 41,
    costUsd: 12.34,
    usdPerPct: 0.3,
    complete: true,
    readings: 12,
    lastReadingAt: "2026-09-27T10:00:00.000Z",
    plan: "Max 5x",
    firstReadingAt: null,
    deltaPct: null,
    pacePct: null,
    stalenessH: null,
    planOrigin: null,
    curve: null,
    startsAt: null,
  });
  assert.equal(page.limitWeeks?.[1]?.costUsd, null);
  assert.equal(page.limitWeeks?.[1]?.plan, null);
});

test("a day with no activity row counts 0 sessions when the activity table has the sessions column", () => {
  const page = model(
    data({
      today: "2026-10-03",
      usage: [usage("2026-10-02")],
      activity: [{ date: "2026-10-01", host: "h", prompts: 1, requests: 1, sessions: 3 }],
    }),
  );
  assert.equal(page.days[1]?.period.totals.sessions, 0); // 2026-10-02 has usage, no activity row
  assert.equal(page.last7.period.totals.sessions, 3);
});

test("a window over days [0, 3] has 3 sessions", () => {
  const page = model(
    data({
      today: "2026-10-03",
      usage: [usage("2026-10-02"), usage("2026-10-03")],
      activity: [
        { date: "2026-10-02", host: "h", prompts: 0, requests: 1, sessions: 0 },
        { date: "2026-10-03", host: "h", prompts: 1, requests: 1, sessions: 3 },
      ],
    }),
  );
  assert.equal(page.last7.period.totals.sessions, 3);
});

test("an activity table without the sessions column leaves a day with no row unknown", () => {
  const page = model(
    data({
      today: "2026-10-03",
      usage: [usage("2026-10-02")],
      activity: [{ date: "2026-10-01", host: "h", prompts: 1, requests: 1 }],
    }),
  );
  assert.equal(page.days[0]?.period.totals.sessions, null);
});

test("an activity table whose sessions cells are all null (the column is absent) leaves sessions unknown", () => {
  const page = model(
    data({
      today: "2026-10-03",
      usage: [usage("2026-10-02")],
      activity: [{ date: "2026-10-01", host: "h", prompts: 1, requests: 1, sessions: null }],
    }),
  );
  assert.equal(page.days[1]?.period.totals.sessions, null);
  assert.equal(page.last7.period.totals.sessions, null);
});

test("no day before the first usage day: a prompt-only day earlier is not a day of the page", () => {
  const page = model(
    data({
      today: "2026-10-03",
      usage: [usage("2026-10-02")],
      activity: [{ date: "2026-09-21", host: "h", prompts: 1, requests: null, sessions: 0 }],
    }),
  );
  assert.deepEqual(
    page.days.map((d) => d.period.period),
    ["2026-10-02", "2026-10-03"],
  );
  // nor an entry of the 30-day window's days (the chart's tooltip would show $0.00 and 0 requests for it)
  assert.deepEqual(
    page.last30.period.days.map((d) => d.date),
    ["2026-10-02"],
  );
});

test("the split's dollars come from Claude Code's measured dollars, rounded once: 1767 over 54 points is 523.56 for 16", () => {
  const page = model(
    data({
      limitsNow: [
        limitNow("seven_day", {
          claude_code_pct: 54,
          cowork_pct: 16,
          usd_per_pct: 3272,
          claude_code_usd: 176700,
          split_from: "2026-10-01T00:00:00.000Z",
          split_to: "2026-10-03T10:00:00.000Z",
        }),
      ],
    }),
  );
  const split = page.limits?.breakdown;
  assert.deepEqual(
    split?.rows.map((r) => [r.key, r.usd]),
    [
      ["claude_code", 1767],
      ["cowork", 523.56],
    ],
  );
  assert.equal(split?.limitUsd, 3272.22);
});

test("a board's limit week counts no prompt from before the first day with usage", () => {
  const prompts = (date: string, n: number) => ({
    date,
    host: "h",
    kind: "project",
    name: "alpha",
    prompts: n,
  });
  const { week } = model(
    data({
      asOf: { source: "board", at: "2026-10-03T11:00:00.000Z" },
      usage: [usage("2026-10-03")],
      activity: [
        { date: "2026-10-01", host: "h", prompts: 5 },
        { date: "2026-10-03", host: "h", prompts: 2 },
      ],
      prompts: [prompts("2026-10-01", 5), prompts("2026-10-03", 2)],
      limitsNow: [weekly()],
    }),
  );
  assert.equal(week?.window.period.totals.prompts, 2);
  assert.deepEqual([...(week?.window.prompts ?? [])], [["alpha", 2]]);
});
