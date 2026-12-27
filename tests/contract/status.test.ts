import assert from "node:assert/strict";
import { test } from "node:test";
import type { PeriodObject, Tokens } from "../../src/contract/period.js";
import { buildStatus, latestRateLimit, mapUrlOf } from "../../src/contract/status.js";
import { loadSchema, validate } from "./validate.js";

function period(
  cost: number | null,
  requests: number,
  prompts: number,
  tokens: Tokens = { input: 0, output: 0, cache_read: 0, cache_write: 0 },
): PeriodObject {
  return {
    schema: "corlecti-meter/period@1",
    period: "2026-10",
    kind: "month",
    tz: "UTC",
    sources: [],
    totals: {
      cost_usd: cost,
      cost_logged_usd: cost,
      cost_basis: "logged",
      requests,
      prompts,
      tokens,
      unpriced_tokens: 0,
      sessions: 0,
      projects: 0,
    },
    rows: [],
    days: [],
    non_additive: ["sessions", "projects"],
    pricing_version: "2026-10-08",
    calibration: { factor: null, window: { from: "a", to: "b" }, by_model: {} },
    rate_limits: { hits: 0, last_reset_at: null },
    trend: { previous_period: "2026-09", cost_usd: 0, requests: 0, cost_change_pct: null },
    generated_at: "2026-10-09T12:00:00.000Z",
  };
}

const base = {
  now: "2026-10-09T12:00:00.000Z",
  today: period(1.5, 3, 1, { input: 10, output: 20, cache_read: 30, cache_write: 40 }),
  last7: period(10, 30, 4, { input: 100, output: 200, cache_read: 300, cache_write: 400 }),
  last30: period(100, 300, 40, { input: 1000, output: 2000, cache_read: 3000, cache_write: 4000 }),
  lastIngestAt: "2026-10-09T11:00:00.000Z",
  lastPublishAt: null,
  rateLimit: null,
  planPriceUsd: null,
  publish: { url: "https://map.corlecti.com/api/mcp", boardId: null },
  warnings: [],
};

test("the status carries the three windows, the ingest time and the clock", () => {
  const status = buildStatus(base);
  assert.equal(status.schema, "corlecti-meter/status@1");
  assert.equal(status.generatedAt, "2026-10-09T12:00:00.000Z");
  assert.deepEqual(status.today, {
    cost_usd: 1.5,
    requests: 3,
    prompts: 1,
    tokens: { input: 10, output: 20, cache_read: 30, cache_write: 40 },
    sessions: 0,
    unpriced_tokens: 0,
  });
  assert.deepEqual(status.last7, {
    cost_usd: 10,
    requests: 30,
    prompts: 4,
    tokens: { input: 100, output: 200, cache_read: 300, cache_write: 400 },
    sessions: 0,
    unpriced_tokens: 0,
    trend: { previous_cost_usd: 0, cost_change_pct: null },
    daily: [],
  });
  assert.deepEqual(status.last30, {
    cost_usd: 100,
    requests: 300,
    prompts: 40,
    tokens: { input: 1000, output: 2000, cache_read: 3000, cache_write: 4000 },
    sessions: 0,
    unpriced_tokens: 0,
    trend: { previous_cost_usd: 0, cost_change_pct: null },
    daily: [],
  });
  assert.equal(status.lastIngestAt, "2026-10-09T11:00:00.000Z");
  assert.equal(status.lastPublishAt, null);
  assert.deepEqual(validate(loadSchema("status"), status), []);
});

test("mapUrl is null without a boardId and the board page of the server host with one", () => {
  assert.equal(mapUrlOf({ url: "https://map.corlecti.com/api/mcp", boardId: null }), null);
  assert.equal(
    mapUrlOf({ url: "https://map.corlecti.com/api/mcp", boardId: "brd_1" }),
    "https://map.corlecti.com/board/brd_1",
  );
  assert.equal(buildStatus(base).mapUrl, null);
  assert.equal(
    buildStatus({ ...base, publish: { url: "https://map.corlecti.com/api/mcp", boardId: "brd_1" } }).mapUrl,
    "https://map.corlecti.com/board/brd_1",
  );
});

test("valueMultiple is the last 30 days over the plan price, null without a plan price", () => {
  assert.equal(buildStatus(base).valueMultiple, null);
  assert.equal(buildStatus({ ...base, planPriceUsd: 200 }).valueMultiple, 0.5);
  assert.equal(buildStatus({ ...base, planPriceUsd: 30 }).valueMultiple, 3.33);
});

test("a window whose cost is unknown carries null (the menu bar shows n/a) and the warning travels", () => {
  const status = buildStatus({
    ...base,
    today: period(null, 3, 1),
    warnings: ['unpriced model "x": 5 tokens'],
  });
  assert.equal(status.today.cost_usd, null);
  assert.deepEqual(validate(loadSchema("status"), status), []);
  assert.deepEqual(status.warnings, ['unpriced model "x": 5 tokens']);
});

test("valueMultiple is null when the last 30 days have no known cost", () => {
  assert.equal(buildStatus({ ...base, last30: period(null, 3, 1), planPriceUsd: 200 }).valueMultiple, null);
});

test("duplicate warnings are listed once, in first-seen order", () => {
  assert.deepEqual(buildStatus({ ...base, warnings: ["b", "a", "b"] }).warnings, ["b", "a"]);
});

test("the latest 429 of the window gives hits, last time and reset; none gives null", () => {
  const hits = [
    { tsUtc: "2026-10-05T10:00:00.000Z", resetsAt: 1790000000 },
    { tsUtc: "2026-10-07T10:00:00.000Z", resetsAt: null },
    { tsUtc: "2026-09-01T10:00:00.000Z", resetsAt: 1700000000 },
  ];
  const window = { fromUtc: "2026-10-03T00:00:00.000Z", toUtc: "2026-10-10T00:00:00.000Z" };
  assert.deepEqual(latestRateLimit(hits, window), {
    hits: 2,
    lastAt: "2026-10-07T10:00:00.000Z",
    resetsAt: null,
  });
  assert.deepEqual(latestRateLimit(hits.slice(0, 1), window), {
    hits: 1,
    lastAt: "2026-10-05T10:00:00.000Z",
    resetsAt: "2026-09-21T14:13:20.000Z",
  });
  assert.equal(latestRateLimit([], window), null);
  assert.equal(latestRateLimit(hits.slice(2), window), null);
});

test("the status carries display exactly as given, and the schema accepts it", () => {
  const display = {
    title: { metric: "cost" as const, window: "today" as const, second: "tokens" as const },
    windows: ["today" as const, "last30" as const],
    show: ["prompts" as const, "spark" as const],
    tokens: "split" as const,
  };
  const status = buildStatus({ ...base, display });
  assert.deepEqual(status.display, display);
  assert.deepEqual(validate(loadSchema("status"), status), []);
});

test("the status without display has no display key, and the schema accepts it", () => {
  const status = buildStatus(base);
  assert.equal("display" in status, false);
  assert.deepEqual(validate(loadSchema("status"), status), []);
});

test("the status carries timezone when given, the schema accepts it and refuses a non-string", () => {
  const status = buildStatus({ ...base, timezone: "Europe/Kyiv" });
  assert.equal(status.timezone, "Europe/Kyiv");
  assert.deepEqual(validate(loadSchema("status"), status), []);
  assert.notDeepEqual(validate(loadSchema("status"), { ...status, timezone: 3 }), []);
  assert.equal("timezone" in buildStatus(base), false);
});

test("the schema refuses a display with an unknown tokens mode", () => {
  const status = { ...buildStatus(base), display: { tokens: "most" } };
  assert.notDeepEqual(validate(loadSchema("status"), status), []);
});
