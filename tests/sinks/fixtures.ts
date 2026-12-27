import type { ActivityObject, PeriodDay, PeriodObject, PeriodRow } from "../../src/contract/period.js";

// Builders for contract objects. Values a test asserts on are written in the test, not read from here.

export function row(over: Partial<PeriodRow> = {}): PeriodRow {
  return {
    host: "testhost",
    tool: "claude_code",
    project: "alpha",
    model: "claude-opus-5-5",
    requests: 10,
    cost_usd: 5,
    cost_logged_usd: 4,
    input: 100,
    output: 200,
    cache_read: 300,
    cache_write: 400,
    unpriced_tokens: 0,
    ...over,
  };
}

export function day(date: string, rows: PeriodRow[] = [row()]): PeriodDay {
  return {
    date,
    cost_usd: 5,
    cost_logged_usd: 4,
    requests: 10,
    prompts: 3,
    by_hour: Array.from({ length: 24 }, (_, hour) => (hour === 9 ? 10 : 0)),
    rows,
  };
}

export function period(over: Partial<PeriodObject> = {}): PeriodObject {
  return {
    schema: "corlecti-meter/period@1",
    period: "2026-10",
    kind: "month",
    tz: "UTC",
    sources: [{ host: "testhost", tool: "claude_code", coverage: "full" }],
    totals: {
      cost_usd: 5,
      cost_logged_usd: 4,
      cost_basis: "cc_allocated",
      requests: 10,
      prompts: 3,
      tokens: { input: 100, output: 200, cache_read: 300, cache_write: 400 },
      unpriced_tokens: 0,
      sessions: 1,
      projects: 1,
    },
    rows: [row()],
    days: [day("2026-10-01")],
    non_additive: ["sessions", "projects"],
    pricing_version: "2026-10-08",
    calibration: {
      factor: 1,
      window: { from: "2026-09-01T00:00:00.000Z", to: "2026-10-01T00:00:00.000Z" },
      by_model: {},
    },
    rate_limits: { hits: 0, last_reset_at: null },
    trend: { previous_period: "2026-09", cost_usd: 0, requests: 0, cost_change_pct: null },
    generated_at: "2026-10-09T12:00:00.000Z",
    ...over,
  };
}

export function activity(over: Partial<ActivityObject> = {}): ActivityObject {
  return {
    schema: "corlecti-meter/period@1",
    period: "2026-03",
    kind: "activity",
    tz: "UTC",
    days: [
      { date: "2026-03-01", prompts: 4, requests: 9 },
      { date: "2026-03-02", prompts: 6, requests: 12 },
      { date: "2026-04-01", prompts: 5, requests: 7 },
    ],
    generated_at: "2026-10-09T12:00:00.000Z",
    ...over,
  };
}
