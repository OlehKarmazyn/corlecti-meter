import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { loadConfig } from "../../src/config/index.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { openStore } from "../../src/store/index.js";
import { type LimitReading, type PlanStamp, writeLimitReadings } from "../../src/store/limits.js";
import { openReader } from "../../src/store/sources.js";
import type { LedgerEntry } from "../../src/store/table-ledger.js";
import { collectTables } from "../../src/tables/table-collect.js";
import { planSlot } from "../../src/tables/table-plan.js";
import {
  LIMIT_CURVE_COLUMNS,
  LIMIT_CURVE_TABLE_TITLE,
  sourceLabel,
  TABLE_SLOTS,
  TABLE_VIEWS,
} from "../../src/tables/tables.js";
import { tempEnv } from "../cli/rollup-helpers.js";

// The `limitCurve` slot, "Plan limit by hour of week": one row per (week, hour) where a reading landed, never a carried
// hour; the 8 newest weeks only; behind `limits.publish` (an all-projects target) and its own switch `tables.limitCurve`.

const NOW = "2026-12-09T12:00:00.000Z";
const OWNER = '{"timezone":"UTC","hostLabel":"testhost","limits":{"publish":true}}';

function collect(
  configJson: string,
  readings: LimitReading[],
  plan: PlanStamp,
  target: { projects: "all" | string[] } = { projects: "all" },
) {
  const env = tempEnv();
  writeFileSync(env.config, configJson);
  const store = openStore(env.db);
  ensurePricingVersion(store);
  writeLimitReadings(store, readings, plan);
  store.close();
  const config = loadConfig({ path: env.config, env: { HOME: env.dir } });
  const reader = openReader(env.db);
  assert.ok(reader);
  try {
    return collectTables(
      reader,
      config,
      { ...target, tables: config.targets[0]?.tables },
      { now: NOW, home: env.dir },
    );
  } finally {
    reader.close();
  }
}

const NO_PLAN: PlanStamp = { tier: null, name: null, origin: null };

/** Readings in hours 2, 2 and 50 of the week that resets 2026-12-02T20:00Z (hour 0 starts 2026-11-25T20:00Z). */
const THREE: LimitReading[] = [
  {
    at: "2026-11-25T22:10:00.000Z",
    window: "seven_day",
    utilization: 10,
    resetsAt: "2026-12-02T20:00:00.000Z",
    source: "statusline",
  },
  {
    at: "2026-11-25T22:50:00.000Z",
    window: "seven_day",
    utilization: 12,
    resetsAt: "2026-12-02T20:00:00.000Z",
    source: "statusline",
  },
  {
    at: "2026-11-27T22:05:00.000Z",
    window: "seven_day",
    utilization: 30,
    resetsAt: "2026-12-02T20:00:00.000Z",
    source: "manual",
  },
];

test("weeks: limitCurve table: the frozen column spec, title, source label, view and place", () => {
  assert.equal(LIMIT_CURVE_TABLE_TITLE, "Plan limit by hour of week");
  assert.equal(sourceLabel("limitCurve"), "corlecti-meter:limitCurve@1");
  assert.deepEqual(LIMIT_CURVE_COLUMNS, [
    { id: "week_end", name: "Week ends", type: "date" },
    { id: "hour", name: "Hour of week", type: "integer" },
    { id: "at", name: "Hour starts", type: "datetime" },
    { id: "used_pct", name: "Weekly limit used, %", type: "number" },
    { id: "granted_pct", name: "Given back in the hour, points", type: "number" },
  ]);
  assert.deepEqual(TABLE_VIEWS.limitCurve, { kind: "table" });
  assert.equal(TABLE_SLOTS.at(-1), "limitCurve", "last: a daily write cap hits it last");
});

test("weeks: limitCurve rows: readings in hours 2, 2 and 50 make exactly two rows, no carried hour", () => {
  const found = collect(OWNER, THREE, NO_PLAN);
  assert.deepEqual(
    found.limitCurve?.rows.map((r) => r.key),
    ["2026-12-02|2", "2026-12-02|50"],
  );
  assert.deepEqual(found.limitCurve?.rows[0]?.values, {
    week_end: "2026-12-02",
    hour: 2,
    at: "2026-11-25T22:00:00.000Z",
    used_pct: 12,
    granted_pct: null,
  });
  assert.deepEqual(found.limitCurve?.rows[1]?.values, {
    week_end: "2026-12-02",
    hour: 50,
    at: "2026-11-27T22:00:00.000Z",
    used_pct: 30,
    granted_pct: null,
  });
});

test("weeks: limitCurve: the default config publishes no part", () => {
  const found = collect('{"timezone":"UTC","hostLabel":"testhost"}', THREE, NO_PLAN);
  assert.equal(found.limitCurve, undefined);
});

test("weeks: limitCurve: tables.limitCurve false publishes no part (the limits part stays)", () => {
  const found = collect(
    '{"timezone":"UTC","hostLabel":"testhost","limits":{"publish":true},"publish":{"boardId":null,"tables":{"limitCurve":false}}}',
    THREE,
    NO_PLAN,
  );
  assert.equal(found.limitCurve, undefined);
  assert.equal(found.limits?.rows.length, 1);
});

test("weeks: limitCurve: a target with a project list gets no part", () => {
  const found = collect(OWNER, THREE, NO_PLAN, { projects: ["alpha"] });
  assert.equal(found.limitCurve, undefined);
});

/** One reading at hour 1 of each of `n` consecutive weeks, the last resetting 2026-12-09T20:00Z. */
function weekly(n: number): LimitReading[] {
  return Array.from({ length: n }, (_, i) => {
    const reset = Date.parse("2026-12-09T20:00:00.000Z") - (n - 1 - i) * 7 * 24 * 3_600_000;
    return {
      at: new Date(reset - 7 * 24 * 3_600_000 + 90 * 60_000).toISOString(),
      window: "seven_day" as const,
      utilization: 10 + i,
      resetsAt: new Date(reset).toISOString(),
      source: "statusline" as const,
    };
  });
}

test("weeks: limitCurve: 10 stored weeks give rows of the 8 newest; covered holds all 10", () => {
  const found = collect(OWNER, weekly(10), NO_PLAN);
  assert.deepEqual(
    found.limitCurve?.rows.map((r) => r.key),
    [
      "2026-10-21|1",
      "2026-10-28|1",
      "2026-11-04|1",
      "2026-11-11|1",
      "2026-11-18|1",
      "2026-11-25|1",
      "2026-12-02|1",
      "2026-12-09|1",
    ],
  );
  assert.deepEqual([...(found.limitCurve?.covered ?? [])].sort(), [
    "2026-10-07",
    "2026-10-14",
    "2026-10-21",
    "2026-10-28",
    "2026-11-04",
    "2026-11-11",
    "2026-11-18",
    "2026-11-25",
    "2026-12-02",
    "2026-12-09",
  ]);
});

const held = (day: string): LedgerEntry => ({
  day,
  hash: "ledgered",
  counts: { requests: null, input: null, output: null, cacheRead: null, cacheWrite: null, prompts: null },
});

test("weeks: limitCurve retention: a ledgered row of a stored week past the 8 kept is removed", () => {
  const found = collect(OWNER, weekly(10), NO_PLAN);
  const plan = planSlot({
    slot: "limitCurve",
    produced: found.limitCurve?.rows ?? [],
    ledger: new Map([["2026-10-07|1", held("2026-10-07")]]),
    covered: found.limitCurve?.covered ?? new Set(),
    allowShrink: false,
  });
  assert.deepEqual(plan.remove, ["2026-10-07|1"]);
  assert.deepEqual(plan.refused, []);
});

test("weeks: limitCurve retention: a ledgered key of a week the store does not hold is kept", () => {
  const found = collect(OWNER, weekly(10), NO_PLAN);
  const plan = planSlot({
    slot: "limitCurve",
    produced: found.limitCurve?.rows ?? [],
    ledger: new Map([["2026-09-30|4", held("2026-09-30")]]),
    covered: found.limitCurve?.covered ?? new Set(),
    allowShrink: false,
  });
  assert.deepEqual(plan.remove, []);
});

/** One reading of the running week (now is 2026-12-09T12:00Z), so `Plan limits now` has a row too. */
const RUNNING: LimitReading[] = [
  {
    at: "2026-12-09T10:00:00.000Z",
    window: "seven_day",
    utilization: 41,
    resetsAt: "2026-12-14T20:00:00.000Z",
    source: "statusline",
  },
];

test("weeks: plan_origin cells: the plan's origin on limits and limitsNow rows", () => {
  const found = collect(OWNER, RUNNING, { tier: null, name: "Team", origin: "user" });
  assert.equal(found.limits?.rows[0]?.values.plan, "Team");
  assert.equal(found.limits?.rows[0]?.values.plan_origin, "user");
  assert.equal(found.limitsNow?.rows[0]?.values.plan_origin, "user");
});

test("weeks: plan_origin cells: a plan from Claude Code reads claude_code; no plan, null", () => {
  const named = collect(OWNER, RUNNING, {
    tier: "default_claude_max_5x",
    name: "Max 5x",
    origin: "claude_code",
  });
  assert.equal(named.limits?.rows[0]?.values.plan_origin, "claude_code");
  assert.equal(named.limitsNow?.rows[0]?.values.plan_origin, "claude_code");
  const none = collect(OWNER, RUNNING, NO_PLAN);
  assert.equal(none.limits?.rows[0]?.values.plan_origin, null);
  assert.equal(none.limitsNow?.rows[0]?.values.plan_origin, null);
});

test("weeks: no limits, limitsNow or limitCurve cell is a source word", () => {
  const found = collect(OWNER, RUNNING, { tier: null, name: "Team", origin: "user" });
  const cells = [
    ...(found.limits?.rows ?? []),
    ...(found.limitsNow?.rows ?? []),
    ...(found.limitCurve?.rows ?? []),
  ].flatMap((r) => Object.values(r.values));
  assert.ok(cells.length > 0);
  for (const cell of cells)
    assert.ok(!["statusline", "manual", "oauth"].includes(String(cell)), String(cell));
});

test("weeks: limitCurve rows: the hour that holds a grant carries granted_pct and the level after it", () => {
  const found = collect(
    OWNER,
    [
      {
        at: "2026-11-25T22:10:00.000Z",
        window: "seven_day",
        utilization: 66,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "manual",
      },
      {
        at: "2026-11-27T22:05:00.000Z",
        window: "seven_day",
        utilization: 19,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "manual",
      },
    ],
    NO_PLAN,
  );
  assert.deepEqual(found.limitCurve?.rows[1]?.values, {
    week_end: "2026-12-02",
    hour: 50,
    at: "2026-11-27T22:00:00.000Z",
    used_pct: 19,
    granted_pct: 47,
  });
  assert.equal(found.limits?.rows[0]?.values.used_pct, 66);
  assert.equal(found.limits?.rows[0]?.values.level_pct, 19);
  assert.equal(found.limits?.rows[0]?.values.granted_pct, 47);
});
