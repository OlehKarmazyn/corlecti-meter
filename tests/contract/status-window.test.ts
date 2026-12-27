import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { PeriodDay, PeriodObject, PeriodRow } from "../../src/contract/period.js";
import { buildStatus } from "../../src/contract/status.js";
import { loadSchema, validate } from "./validate.js";

function row(project: string, model: string, cost: number | null, requests: number): PeriodRow {
  return {
    host: "h",
    tool: "claude_code",
    project,
    model,
    requests,
    cost_usd: cost,
    cost_logged_usd: cost,
    input: 0,
    output: 0,
    cache_read: 0,
    cache_write: 0,
    unpriced_tokens: 0,
  };
}

function day(date: string, cost: number | null, byHour?: number[]): PeriodDay {
  return {
    date,
    cost_usd: cost,
    cost_logged_usd: cost,
    requests: 0,
    prompts: 0,
    by_hour: byHour as number[],
    rows: [row("other", "m", cost, 1)],
  };
}

function period(rows: PeriodRow[], days: PeriodDay[]): PeriodObject {
  return {
    schema: "corlecti-meter/period@1",
    period: "2026-10",
    kind: "month",
    tz: "UTC",
    sources: [],
    totals: {
      cost_usd: 9,
      cost_logged_usd: 9,
      cost_basis: "logged",
      requests: 5,
      prompts: 2,
      tokens: { input: 1, output: 2, cache_read: 3, cache_write: 4 },
      unpriced_tokens: 77,
      sessions: 4,
      projects: 2,
    },
    rows,
    days,
    non_additive: ["sessions", "projects"],
    pricing_version: "2026-10-08",
    calibration: { factor: null, window: { from: "a", to: "b" }, by_model: {} },
    rate_limits: { hits: 0, last_reset_at: null },
    trend: { previous_period: "2026-09", cost_usd: 6, requests: 3, cost_change_pct: 50 },
    generated_at: "2026-10-09T12:00:00.000Z",
  };
}

const hours = [0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

const rows = [row("alpha", "opus", 5, 3), row("beta", "sonnet", 4, 2)];

const groups = {
  projects: [
    { name: "alpha", cost: 5, requests: 3 },
    { name: "ghost", cost: null, requests: 2 },
  ],
  models: [{ name: "opus", cost: 5, requests: 3 }],
};

function status(over: Partial<{ days: PeriodDay[] }> = {}) {
  const p = period(rows, over.days ?? [day("2026-10-08", 4), day("2026-10-09", null, hours)]);
  return buildStatus({
    now: "2026-10-09T12:00:00.000Z",
    today: p,
    last7: p,
    last30: p,
    tops: { today: groups, last7: groups, last30: { projects: [], models: [] } },
    lastIngestAt: null,
    lastPublishAt: null,
    rateLimit: null,
    planPriceUsd: null,
    publish: { url: "https://map.corlecti.com/api/mcp", boardId: null },
    warnings: [],
  });
}

test("every window carries sessions and unpriced_tokens from the period totals", () => {
  const s = status();
  assert.equal(s.today.sessions, 4);
  assert.equal(s.last7.unpriced_tokens, 77);
  assert.equal(s.last30.sessions, 4);
});

test("top_projects and top_models are the given groups of their window, cost renamed cost_usd, null kept", () => {
  const s = status();
  assert.deepEqual(s.last7.top_projects, [
    { name: "alpha", cost_usd: 5, requests: 3 },
    { name: "ghost", cost_usd: null, requests: 2 },
  ]);
  assert.deepEqual(s.today.top_models, [{ name: "opus", cost_usd: 5, requests: 3 }]);
  assert.deepEqual(s.last30.top_projects, []);
});

test("no file of src/contract/ imports from rollup/ (dependencies point inward)", () => {
  for (const file of readdirSync("src/contract").filter((f) => f.endsWith(".ts"))) {
    assert.doesNotMatch(readFileSync(join("src/contract", file), "utf8"), /from "\.\.\/rollup\//, file);
  }
});

test("daily lists only the days the period has: a day with no usage is absent", () => {
  const s = status({ days: [day("2026-10-01", 1), day("2026-10-03", 2)] });
  assert.deepEqual(s.last7.daily, [
    { date: "2026-10-01", cost_usd: 1 },
    { date: "2026-10-03", cost_usd: 2 },
  ]);
});

test("rich.json reconciles: daily sums to the window cost, last7 days are a subset of last30 days, tops fit the cost", () => {
  const file = JSON.parse(readFileSync("tests/fixtures/status/rich.json", "utf8"));
  const cents = (days: { cost_usd: number | null }[]) =>
    days.reduce((sum, d) => sum + Math.round((d.cost_usd ?? 0) * 100), 0);
  assert.equal(cents(file.last7.daily), Math.round(file.last7.cost_usd * 100));
  assert.equal(cents(file.last30.daily), Math.round(file.last30.cost_usd * 100));
  const last30Dates = file.last30.daily.map((d: { date: string }) => d.date);
  for (const d of file.last7.daily) assert.ok(last30Dates.includes(d.date), d.date);
  assert.equal(file.last7.daily.length, 6);
  assert.ok(file.last7.unpriced_tokens > 0);
  assert.equal(
    file.last7.top_models.some((m: { cost_usd: number | null }) => m.cost_usd === null),
    true,
  );
  assert.ok(file.last7.trend.cost_change_pct < 0);
  assert.equal(file.last30.trend.cost_change_pct, null);
  assert.equal(file.today.cost_usd, file.last7.daily[file.last7.daily.length - 1].cost_usd);
});

test("last7 and last30 carry trend and daily, today does not", () => {
  const s = status();
  assert.deepEqual(s.last7.trend, { previous_cost_usd: 6, cost_change_pct: 50 });
  assert.deepEqual(s.last30.daily, [
    { date: "2026-10-08", cost_usd: 4 },
    { date: "2026-10-09", cost_usd: null },
  ]);
  assert.equal("trend" in s.today, false);
  assert.equal("daily" in s.today, false);
});

test("today carries by_hour of its single day; last7 and last30 do not", () => {
  const s = status({ days: [day("2026-10-09", 1, hours)] });
  assert.deepEqual(s.today.by_hour, hours);
  assert.equal("by_hour" in s.last7, false);
  assert.equal("by_hour" in s.last30, false);
});

test("today has no by_hour when the day has none", () => {
  assert.equal("by_hour" in status({ days: [day("2026-10-09", 1)] }).today, false);
  assert.equal("by_hour" in status({ days: [] }).today, false);
});

test("the schema accepts rich.json and the older fixture without the new fields", () => {
  const schema = loadSchema("status");
  for (const name of ["rich", "ok"]) {
    const file = JSON.parse(readFileSync(`tests/fixtures/status/${name}.json`, "utf8"));
    assert.deepEqual(validate(schema, file), [], name);
  }
});

test("the schema accepts the new file and rejects a by_hour that is not 24 numbers", () => {
  const schema = loadSchema("status");
  const s = status({ days: [day("2026-10-09", 1, hours)] });
  assert.deepEqual(validate(schema, s), []);
  const short = { ...s, today: { ...s.today, by_hour: hours.slice(0, 23) } };
  assert.equal(validate(schema, short).length, 1);
  const text = { ...s, today: { ...s.today, by_hour: [...hours.slice(0, 23), "x"] } };
  assert.equal(validate(schema, text).length, 1);
});
