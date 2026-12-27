import assert from "node:assert/strict";
import { test } from "node:test";
import type { PeriodObject } from "../../src/contract/period.js";
import type { AllocatedRow } from "../../src/pricing/allocate.js";
import { type RollupInputs, rollup } from "../../src/rollup/rollup.js";
import { loadSchema, validate } from "../contract/validate.js";

const NOW = "2026-10-09T12:00:00.000Z";

function priced(day: string, costUsd: number, fields: Partial<AllocatedRow> = {}): AllocatedRow {
  return {
    sessionId: `s-${day}`,
    day,
    projectRoot: "/work/app",
    model: "claude-opus-5-5",
    at: "",
    requests: 1,
    input: 1000,
    output: 0,
    cacheRead: 0,
    cacheW5m: 0,
    cacheW1h: 0,
    costUsd,
    costBasis: "cc_allocated",
    unpricedTokens: 0,
    ...fields,
  };
}

function unpriced(day: string, fields: Partial<AllocatedRow> = {}): AllocatedRow {
  return priced(day, 0, {
    sessionId: `u-${day}`,
    model: "mystery-model",
    costBasis: "logged",
    unpricedTokens: 1000,
    ...fields,
  });
}

function month(rows: AllocatedRow[]): PeriodObject {
  const inputs: RollupInputs = {
    rows,
    requestMinutes: [],
    promptMinutes: [],
    rateLimitHits: [],
    projectCwds: [],
    calibration: {
      overall: null,
      window: { from: "2026-09-10T00:00:00.000Z", to: "2026-10-10T00:00:00.000Z" },
      byModel: {},
    },
    pricingVersion: "2026-10-08",
    firstDay: "2025-01-01",
  };
  return rollup(
    inputs,
    { kind: "month", period: "2026-10", tz: "UTC", host: "mbp", aliases: {}, groups: {} },
    { now: NOW },
  );
}

test("a day whose only usage is unpriced has cost_usd and cost_logged_usd null, not 0", () => {
  const result = month([priced("2026-10-01", 4), unpriced("2026-10-05")]);
  const day = result.days.find((d) => d.date === "2026-10-05");
  assert.equal(day?.cost_usd, null);
  assert.equal(day?.cost_logged_usd, null);
  assert.equal(day?.rows[0]?.cost_usd, null);
});

test("a day that mixes priced and unpriced usage keeps its priced number", () => {
  const result = month([priced("2026-10-05", 4), unpriced("2026-10-05")]);
  const day = result.days.find((d) => d.date === "2026-10-05");
  assert.equal(day?.cost_usd, 4);
});

test("the priced days still add up to the total when another day is null", () => {
  const result = month([priced("2026-10-01", 4.5), priced("2026-10-02", 1.25), unpriced("2026-10-05")]);
  const sum = result.days.reduce((a, d) => a + Math.round((d.cost_usd ?? 0) * 100), 0);
  assert.equal(sum, 575);
  assert.equal(result.totals.cost_usd, 5.75);
});

test("a month of unpriced usage only: every day and the total are null", () => {
  const result = month([unpriced("2026-10-05"), unpriced("2026-10-06")]);
  assert.equal(result.totals.cost_usd, null);
  assert.deepEqual(
    result.days.map((d) => d.cost_usd),
    [null, null],
  );
});

test("a day with only a prompt (no usage) is still $0, not null", () => {
  const inputs = { prompt: [{ minute: "2026-10-07T10:00", prompts: 2 }] };
  const result = rollup(
    {
      rows: [priced("2026-10-01", 4)],
      requestMinutes: [],
      promptMinutes: inputs.prompt,
      rateLimitHits: [],
      projectCwds: [],
      calibration: { overall: null, window: { from: "", to: "" }, byModel: {} },
      pricingVersion: "2026-10-08",
      firstDay: "2025-01-01",
    },
    { kind: "month", period: "2026-10", tz: "UTC", host: "mbp", aliases: {}, groups: {} },
    { now: NOW },
  );
  assert.equal(result.days.find((d) => d.date === "2026-10-07")?.cost_usd, 0);
});

test("trend: an unpriced-only previous period gives cost_usd null and no percentage", () => {
  const result = month([unpriced("2026-09-10"), priced("2026-10-01", 4)]);
  assert.equal(result.trend.cost_usd, null);
  assert.equal(result.trend.cost_change_pct, null);
});

test("trend: an unpriced-only current period gives no percentage, not -100 %", () => {
  const result = month([priced("2026-09-10", 4), unpriced("2026-10-01")]);
  assert.equal(result.totals.cost_usd, null);
  assert.equal(result.trend.cost_usd, 4);
  assert.equal(result.trend.cost_change_pct, null);
});

test("trend: priced on both sides still gives the percentage", () => {
  const result = month([priced("2026-09-10", 4), priced("2026-10-01", 6)]);
  assert.equal(result.trend.cost_usd, 4);
  assert.equal(result.trend.cost_change_pct, 50);
});

test("trend: a period that is priced in part gives no percentage, on either side; what was counted stays", () => {
  const now = month([priced("2026-09-10", 4), priced("2026-10-01", 6), unpriced("2026-10-02")]);
  assert.equal(now.totals.cost_usd, 6);
  assert.equal(now.trend.cost_usd, 4);
  assert.equal(now.trend.cost_change_pct, null);
  const before = month([priced("2026-09-10", 4), unpriced("2026-09-11"), priced("2026-10-01", 6)]);
  assert.equal(before.trend.cost_usd, 4);
  assert.equal(before.trend.cost_change_pct, null);
});

test("trend: an empty previous period is 0 with no percentage, as before", () => {
  const result = month([priced("2026-10-01", 6)]);
  assert.equal(result.trend.cost_usd, 0);
  assert.equal(result.trend.cost_change_pct, null);
});

test("the schema accepts null day costs and a null trend cost", () => {
  const result = month([unpriced("2026-09-10"), unpriced("2026-10-05")]);
  assert.deepEqual(validate(loadSchema("period"), result), []);
});
