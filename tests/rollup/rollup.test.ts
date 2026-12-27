import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActivityObject, PeriodObject } from "../../src/contract/period.js";
import type { AllocatedRow } from "../../src/pricing/allocate.js";
import { canonicalJson, contentHash } from "../../src/rollup/hash.js";
import { type RollupInputs, rollup } from "../../src/rollup/rollup.js";
import { loadSchema, validate } from "../contract/validate.js";

const NOW = "2026-10-09T12:00:00.000Z";

/** An allocated row; a test names every field it asserts on. Tokens default to none, the model to opus 5.5. */
function row(fields: Partial<AllocatedRow>): AllocatedRow {
  return {
    sessionId: "s1",
    day: "2026-10-09",
    projectRoot: "/work/app",
    model: "claude-opus-5-5",
    at: "",
    requests: 1,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheW5m: 0,
    cacheW1h: 0,
    costUsd: 0,
    costBasis: "cc_allocated",
    unpricedTokens: 0,
    ...fields,
  };
}

function inputs(fields: Partial<RollupInputs>): RollupInputs {
  return {
    rows: [],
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
    ...fields,
  };
}

const month = { kind: "month", period: "2026-10", tz: "UTC", host: "mbp", aliases: {}, groups: {} } as const;

function monthOf(fields: Partial<RollupInputs>, dims: Record<string, unknown> = {}): PeriodObject {
  return rollup(inputs(fields), { ...month, ...dims } as typeof month, { now: NOW });
}

function cents(value: number | null): number {
  return Math.round((value ?? 0) * 100);
}

test("rows, the day and the totals reconcile to the cent: three parts of 0.333 give 0.34 + 0.33 + 0.33 = 1.00", () => {
  const result = monthOf({
    rows: [
      row({ sessionId: "a", projectRoot: "/w/p1", costUsd: 0.333 }),
      row({ sessionId: "b", projectRoot: "/w/p2", costUsd: 0.333 }),
      row({ sessionId: "c", projectRoot: "/w/p3", costUsd: 0.333 }),
    ],
  });
  assert.equal(result.totals.cost_usd, 1);
  assert.deepEqual(result.rows.map((r) => cents(r.cost_usd)).sort(), [33, 33, 34]);
  assert.equal(
    result.rows.reduce((sum, r) => sum + cents(r.cost_usd), 0),
    100,
  );
  assert.equal(result.days.length, 1);
  assert.equal(result.days[0]?.cost_usd, 1);
  assert.equal(
    result.days[0]?.rows.reduce((sum, r) => sum + cents(r.cost_usd), 0),
    100,
  );
});

test("the days sum to the period total in cents", () => {
  const result = monthOf({
    rows: [
      row({ day: "2026-10-01", costUsd: 0.333 }),
      row({ day: "2026-10-02", costUsd: 0.333 }),
      row({ day: "2026-10-03", costUsd: 0.333 }),
    ],
  });
  assert.equal(result.totals.cost_usd, 0.99);
  assert.equal(
    result.days.reduce((sum, d) => sum + cents(d.cost_usd), 0),
    99,
  );
  assert.deepEqual(
    result.days.map((d) => d.date),
    ["2026-10-01", "2026-10-02", "2026-10-03"],
  );
});

test("a period costs the sum of its rounded days: three days of $0.004 are $0.00, not $0.01", () => {
  const result = monthOf({
    rows: [
      row({ day: "2026-10-01", costUsd: 0.004 }),
      row({ day: "2026-10-02", costUsd: 0.004 }),
      row({ day: "2026-10-03", costUsd: 0.004 }),
    ],
  });
  assert.deepEqual(
    result.days.map((d) => d.cost_usd),
    [0, 0, 0],
  );
  assert.equal(result.totals.cost_usd, 0);
  assert.equal(result.rows[0]?.cost_usd, 0);
});

test("the previous period costs the sum of its rounded days too: two days of $0.006 are $0.02", () => {
  const result = monthOf({
    rows: [row({ day: "2026-09-01", costUsd: 0.006 }), row({ day: "2026-09-02", costUsd: 0.006 })],
  });
  assert.equal(result.trend.cost_usd, 0.02);
});

test("a period's logged cost is the sum of its rounded days: two days of 1 500 tokens at $0.006 are $0.02", () => {
  const result = monthOf({
    rows: [row({ day: "2026-10-01", input: 1_500 }), row({ day: "2026-10-02", input: 1_500 })],
  });
  assert.equal(result.totals.cost_logged_usd, 0.02);
  assert.equal(result.rows[0]?.cost_logged_usd, 0.02);
});

test("an unpriced model with a cost share on one day only keeps that cost over the period", () => {
  const result = monthOf({
    rows: [
      row({ day: "2026-10-01", model: "claude-next-9", unpricedTokens: 10, costUsd: 1.25 }),
      row({ day: "2026-10-02", model: "claude-next-9", unpricedTokens: 10 }),
    ],
  });
  assert.equal(result.days[1]?.cost_usd, null);
  assert.equal(result.rows[0]?.cost_usd, 1.25);
  assert.equal(result.totals.cost_usd, 1.25);
});

test("a day keeps its top 10 rows by cost and an other row so the rows sum to the day", () => {
  const rows = Array.from({ length: 13 }, (_, i) =>
    row({ sessionId: `s${i}`, projectRoot: `/w/p${i}`, requests: 2, costUsd: 1 + i / 100 }),
  );
  const day = monthOf({ rows }).days[0];
  assert.equal(day?.rows.length, 11);
  const other = day?.rows[10];
  assert.equal(other?.project, "other");
  assert.equal(other?.model, "other");
  assert.equal(other?.requests, 6);
  assert.deepEqual(
    day?.rows.slice(0, 10).map((r) => r.project),
    ["p12", "p11", "p10", "p9", "p8", "p7", "p6", "p5", "p4", "p3"],
  );
  assert.equal(
    day?.rows.reduce((sum, r) => sum + cents(r.cost_usd), 0),
    cents(day?.cost_usd ?? 0),
  );
  assert.equal(
    day?.rows.reduce((sum, r) => sum + r.requests, 0),
    day?.requests,
  );
});

test("a day with ten rows or fewer has no other row", () => {
  const day = monthOf({ rows: [row({ costUsd: 1 }), row({ projectRoot: "/w/b", costUsd: 2 })] }).days[0];
  assert.equal(day?.rows.length, 2);
});

test("a 25-hour DST day has a 24-entry by_hour that sums to the day's requests", () => {
  // Warsaw 2026-10-25: local 00:00 is 2026-10-24T22:00Z and the day ends at 2026-10-25T23:00Z (25 hours).
  const requestMinutes = Array.from({ length: 25 }, (_, h) => {
    const at = new Date(Date.parse("2026-10-24T22:00:00.000Z") + h * 3_600_000).toISOString();
    return { minute: at.slice(0, 16), requests: 2 };
  });
  const result = monthOf(
    { rows: [row({ day: "2026-10-25", requests: 50, costUsd: 5 })], requestMinutes },
    { tz: "Europe/Warsaw" },
  );
  const byHour = result.days[0]?.by_hour ?? [];
  assert.equal(byHour.length, 24);
  assert.equal(
    byHour.reduce((a, b) => a + b, 0),
    50,
  );
  assert.equal(byHour[2], 4);
  assert.equal(byHour[0], 2);
});

test("two zones give different days for the same request", () => {
  const stamp = { minute: "2026-10-09T23:30", prompts: 1 };
  const requests = { minute: "2026-10-09T23:30", requests: 3 };
  const warsaw = rollup(
    inputs({
      promptMinutes: [stamp],
      requestMinutes: [requests],
      rows: [row({ day: "2026-10-10", requests: 3 })],
    }),
    { kind: "day", period: "2026-10-10", tz: "Europe/Warsaw", host: "mbp", aliases: {}, groups: {} },
    { now: NOW },
  );
  assert.equal(warsaw.totals.prompts, 1);
  assert.equal(warsaw.days[0]?.by_hour[1], 3);
  const utc = rollup(
    inputs({
      promptMinutes: [stamp],
      requestMinutes: [requests],
      rows: [row({ day: "2026-10-09", requests: 3 })],
    }),
    { kind: "day", period: "2026-10-10", tz: "UTC", host: "mbp", aliases: {}, groups: {} },
    { now: NOW },
  );
  assert.equal(utc.totals.prompts, 0);
  assert.deepEqual(utc.days, []);
});

test("sessions and projects are distinct counts, listed as non-additive", () => {
  const result = monthOf({
    rows: [
      row({ sessionId: "a", projectRoot: "/w/p1", model: "claude-opus-5-5", costUsd: 1 }),
      row({ sessionId: "a", projectRoot: "/w/p1", model: "claude-haiku-4-5", costUsd: 1 }),
      row({ sessionId: "b", projectRoot: "/w/p1", model: "claude-opus-5-5", costUsd: 1, day: "2026-10-10" }),
      row({ sessionId: "c", projectRoot: "/w/p2", model: "claude-opus-5-5", costUsd: 1, day: "2026-10-10" }),
    ],
  });
  assert.deepEqual(result.non_additive, ["sessions", "projects"]);
  assert.equal(result.totals.sessions, 3);
  assert.equal(result.totals.projects, 2);
  assert.equal(result.rows.length, 3);
});

test("a month object over 64 KB is not truncated and carries no size warning", () => {
  const rows = Array.from({ length: 700 }, (_, i) =>
    row({ sessionId: `s${i}`, projectRoot: `/w/project-number-${i}`, costUsd: 1, requests: 1 }),
  );
  const result = monthOf({ rows });
  assert.equal(result.rows.length, 700);
  assert.equal(result.warnings, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) > 65_536);
});

test("a small month has no warnings key at all", () => {
  const result = monthOf({ rows: [row({ costUsd: 1 })] });
  assert.equal("warnings" in result, false);
});

test("an unknown model is unpriced_tokens and a null cost, never $0", () => {
  const result = monthOf({
    rows: [row({ model: "claude-mystery-1", input: 600, output: 400, unpricedTokens: 1000, costUsd: 0 })],
  });
  assert.equal(result.rows[0]?.unpriced_tokens, 1000);
  assert.equal(result.rows[0]?.cost_usd, null);
  assert.equal(result.rows[0]?.cost_logged_usd, null);
  assert.equal(result.totals.unpriced_tokens, 1000);
  assert.equal(result.totals.cost_usd, null);
  assert.ok(result.warnings?.some((w) => w.includes('unpriced model "claude-mystery-1"')));
});

test("an unpriced model that carries a cost-state share keeps that cost, and its tokens stay unpriced", () => {
  const result = monthOf({
    rows: [row({ model: "claude-mystery-1", input: 1000, unpricedTokens: 1000, costUsd: 2.5 })],
  });
  assert.equal(result.rows[0]?.cost_usd, 2.5);
  assert.equal(result.rows[0]?.cost_logged_usd, null);
  assert.equal(result.totals.cost_usd, 2.5);
  assert.equal(result.totals.unpriced_tokens, 1000);
});

test("cost_logged_usd prices the logged tokens and cache_write adds both cache write classes", () => {
  const result = monthOf({
    rows: [row({ input: 1_000_000, cacheW5m: 100, cacheW1h: 50, costUsd: 9 })],
  });
  assert.equal(result.rows[0]?.cost_logged_usd, 4);
  assert.equal(result.rows[0]?.cache_write, 150);
  assert.deepEqual(result.totals.tokens, { input: 1_000_000, output: 0, cache_read: 0, cache_write: 150 });
});

test("projects with the same display name are summed into one row and the warning names the name, not a root", () => {
  const result = monthOf({
    rows: [
      row({ sessionId: "a", projectRoot: "/Users/you/work/app", requests: 2, costUsd: 1 }),
      row({ sessionId: "b", projectRoot: "/Users/you/play/app", requests: 3, costUsd: 2 }),
    ],
  });
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0]?.project, "app");
  assert.equal(result.rows[0]?.requests, 5);
  assert.equal(result.totals.projects, 1);
  const warning = result.warnings?.find((w) => w.includes('"app"'));
  assert.ok(warning, JSON.stringify(result.warnings));
  assert.ok(!warning.includes("/"));
});

test("no project of any row or day carries a slash or a transcript slug; an alias beats both", () => {
  const result = monthOf(
    {
      rows: [
        row({ sessionId: "a", projectRoot: "-Users-you-Documents-gone", costUsd: 1 }),
        row({ sessionId: "b", projectRoot: "/Users/you/Documents/kept", costUsd: 1 }),
        row({ sessionId: "c", projectRoot: "/Users/you/Documents/aliased", costUsd: 1 }),
        row({ sessionId: "d", projectRoot: null, costUsd: 1 }),
      ],
      projectCwds: [{ root: "-Users-you-Documents-gone", cwd: "/Users/you/Documents/gone", count: 4 }],
    },
    { aliases: { "/Users/you/Documents/aliased": "Pretty" }, groups: {} },
  );
  const names = [...result.rows, ...result.days.flatMap((d) => d.rows)].map((r) => r.project).sort();
  assert.deepEqual([...new Set(names)], ["Pretty", "gone", "kept", "unknown"]);
  for (const name of names) {
    assert.ok(!name.includes("/") && !name.includes("-Users-"), name);
  }
});

test("rows keep only contract fields: no path, branch or file name travels", () => {
  const result = monthOf({ rows: [row({ costUsd: 1 })] });
  assert.deepEqual(Object.keys(result.rows[0] ?? {}), [
    "host",
    "tool",
    "project",
    "model",
    "requests",
    "cost_usd",
    "cost_logged_usd",
    "input",
    "output",
    "cache_read",
    "cache_write",
    "unpriced_tokens",
  ]);
  assert.equal(result.rows[0]?.host, "mbp");
  assert.equal(result.rows[0]?.tool, "claude_code");
  assert.deepEqual(result.sources, [{ host: "mbp", tool: "claude_code", coverage: "full" }]);
});

test("rows are ordered by cost, the most expensive first", () => {
  const result = monthOf({
    rows: [
      row({ sessionId: "a", projectRoot: "/w/cheap", costUsd: 1 }),
      row({ sessionId: "b", projectRoot: "/w/dear", costUsd: 5 }),
    ],
  });
  assert.deepEqual(
    result.rows.map((r) => r.project),
    ["dear", "cheap"],
  );
});

test("rows outside the period do not count; the previous period feeds the trend", () => {
  const result = monthOf({
    rows: [
      row({ day: "2026-10-05", requests: 4, costUsd: 3 }),
      row({ day: "2026-09-20", requests: 2, costUsd: 2 }),
      row({ day: "2026-08-01", requests: 9, costUsd: 99 }),
    ],
  });
  assert.equal(result.totals.cost_usd, 3);
  assert.equal(result.totals.requests, 4);
  assert.deepEqual(result.trend, {
    previous_period: "2026-09",
    cost_usd: 2,
    requests: 2,
    cost_change_pct: 50,
  });
});

test("the trend has no percentage when the store's first day is inside the previous period; what was counted stays", () => {
  const rows = [
    row({ day: "2026-10-05", requests: 4, costUsd: 3 }),
    row({ day: "2026-09-20", requests: 2, costUsd: 2 }),
  ];
  assert.deepEqual(monthOf({ rows, firstDay: "2026-09-02" }).trend, {
    previous_period: "2026-09",
    cost_usd: 2,
    requests: 2,
    cost_change_pct: null,
  });
});

test("the previous period that starts exactly on the store's first day is covered: the percentage stays", () => {
  const rows = [
    row({ day: "2026-10-05", requests: 4, costUsd: 3 }),
    row({ day: "2026-09-01", requests: 2, costUsd: 2 }),
  ];
  assert.equal(monthOf({ rows, firstDay: "2026-09-01" }).trend.cost_change_pct, 50);
});

test("a store without a usage day has no percentage", () => {
  assert.equal(monthOf({ rows: [], firstDay: null }).trend.cost_change_pct, null);
});

test("the trend percentage is null when the previous period cost nothing", () => {
  const result = monthOf({ rows: [row({ day: "2026-10-05", costUsd: 3 })] });
  assert.deepEqual(result.trend, {
    previous_period: "2026-09",
    cost_usd: 0,
    requests: 0,
    cost_change_pct: null,
  });
});

test("rate limits count the 429s of the period and report the latest announced reset", () => {
  const result = monthOf({
    rateLimitHits: [
      { tsUtc: "2026-10-01T10:10:00.000Z", resetsAt: 1790000000 },
      { tsUtc: "2026-10-02T10:10:00.000Z", resetsAt: null },
      { tsUtc: "2026-09-30T23:59:00.000Z", resetsAt: 1700000000 },
    ],
  });
  assert.deepEqual(result.rate_limits, { hits: 2, last_reset_at: "2026-09-21T14:13:20.000Z" });
  assert.deepEqual(monthOf({}).rate_limits, { hits: 0, last_reset_at: null });
});

test("calibration is published as factor, window and by_model; pricing_version and generated_at are passed through", () => {
  const result = monthOf({
    calibration: {
      overall: 1.23456789,
      window: { from: "2026-10-02T00:00:00.000Z", to: "2026-11-01T00:00:00.000Z" },
      byModel: { "claude-opus-5-5": 1.5 },
    },
  });
  assert.deepEqual(result.calibration, {
    factor: 1.2346,
    window: { from: "2026-10-02T00:00:00.000Z", to: "2026-11-01T00:00:00.000Z" },
    by_model: { "claude-opus-5-5": 1.5 },
  });
  assert.equal(result.pricing_version, "2026-10-08");
  assert.equal(result.generated_at, NOW);
  assert.equal(result.schema, "corlecti-meter/period@1");
});

test("cost_basis is the common basis of the rows, mixed when they differ, logged when empty", () => {
  assert.equal(monthOf({ rows: [row({ costUsd: 1 })] }).totals.cost_basis, "cc_allocated");
  assert.equal(
    monthOf({ rows: [row({ costUsd: 1 }), row({ sessionId: "b", costUsd: 1, costBasis: "logged" })] }).totals
      .cost_basis,
    "mixed",
  );
  assert.equal(monthOf({}).totals.cost_basis, "logged");
});

test("prompts are summed per local day and every listed day carries them", () => {
  const result = monthOf({
    rows: [row({ day: "2026-10-02", costUsd: 1 })],
    promptMinutes: [
      { minute: "2026-10-02T09:00", prompts: 2 },
      { minute: "2026-10-02T09:01", prompts: 1 },
      { minute: "2026-10-03T09:00", prompts: 4 },
      { minute: "2026-09-30T09:00", prompts: 9 },
    ],
  });
  assert.equal(result.totals.prompts, 7);
  assert.deepEqual(
    result.days.map((d) => [d.date, d.prompts, d.cost_usd]),
    [
      ["2026-10-02", 3, 1],
      ["2026-10-03", 4, 0],
    ],
  );
});

test("rolling kinds are labelled by their start date and end today", () => {
  const result = rollup(
    inputs({ rows: [row({ day: "2026-10-09", costUsd: 1 })] }),
    { ...month, kind: "last7" },
    { now: NOW },
  );
  assert.equal(result.period, "2026-10-03");
  assert.equal(result.kind, "last7");
  assert.equal(result.totals.cost_usd, 1);
});

test("every rollup validates against period.v1.schema.json", () => {
  const schema = loadSchema("period");
  const full = inputs({
    rows: [
      row({ costUsd: 1.234 }),
      row({ sessionId: "b", model: "claude-mystery-1", input: 5, unpricedTokens: 5 }),
    ],
    requestMinutes: [{ minute: "2026-10-09T10:00", requests: 2 }],
    promptMinutes: [{ minute: "2026-10-09T10:00", prompts: 1 }],
    rateLimitHits: [{ tsUtc: "2026-10-09T10:00:00.000Z", resetsAt: 1790000000 }],
  });
  for (const kind of ["day", "month", "today", "last7", "last30"] as const) {
    const dims = {
      kind,
      period: kind === "day" ? "2026-10-09" : "2026-10",
      tz: "UTC",
      host: "mbp",
      aliases: {},
      groups: {},
    };
    assert.deepEqual(validate(schema, rollup(full, dims, { now: NOW })), [], kind);
  }
  assert.deepEqual(validate(schema, rollup(inputs({}), month, { now: NOW })), []);
  assert.deepEqual(validate(schema, rollup(full, { ...month, kind: "activity" }, { now: NOW })), []);
});

test("an activity record is per-day prompts and requests from the first month with a prompt, with no totals or rows", () => {
  const result = rollup(
    inputs({
      promptMinutes: [
        { minute: "2026-03-05T09:00", prompts: 2 },
        { minute: "2026-03-05T10:00", prompts: 1 },
        { minute: "2026-04-01T09:00", prompts: 4 },
      ],
      requestMinutes: [
        { minute: "2026-02-20T09:00", requests: 7 },
        { minute: "2026-03-05T09:00", requests: 5 },
        { minute: "2026-04-02T09:00", requests: 6 },
      ],
    }),
    { ...month, kind: "activity" },
    { now: NOW },
  ) as ActivityObject;
  assert.equal(result.kind, "activity");
  assert.equal(result.period, "2026-03");
  assert.deepEqual(result.days, [
    { date: "2026-03-05", prompts: 3, requests: 5 },
    { date: "2026-04-01", prompts: 4, requests: 0 },
    { date: "2026-04-02", prompts: 0, requests: 6 },
  ]);
  assert.equal(result.generated_at, NOW);
  assert.equal("totals" in result, false);
  assert.equal("rows" in result, false);
});

test("an activity record with no prompts is the current month with no days", () => {
  const result = rollup(inputs({}), { ...month, kind: "activity" }, { now: NOW }) as ActivityObject;
  assert.equal(result.period, "2026-10");
  assert.deepEqual(result.days, []);
});

test("contentHash ignores generated_at and key order, and changes when a figure changes", () => {
  const a = monthOf({ rows: [row({ costUsd: 1 })] });
  const later = rollup(inputs({ rows: [row({ costUsd: 1 })] }), month, { now: "2026-10-09T13:00:00.000Z" });
  assert.notEqual(a.generated_at, later.generated_at);
  assert.equal(contentHash(a as never), contentHash(later as never));
  const reordered = Object.fromEntries(Object.entries(a).reverse());
  assert.equal(contentHash(reordered), contentHash(a as never));
  const changed = monthOf({ rows: [row({ costUsd: 2 })] });
  assert.notEqual(contentHash(changed as never), contentHash(a as never));
  assert.match(contentHash(a as never), /^[0-9a-f]{64}$/);
});

test("canonicalJson is compact and sorts keys at every level", () => {
  assert.equal(canonicalJson({ b: [{ z: 1, a: 2 }], a: null }), '{"a":null,"b":[{"a":2,"z":1}]}');
});

test("an invalid period for the kind is rejected", () => {
  assert.throws(() => rollup(inputs({}), { ...month, period: "2026-1" }, { now: NOW }), /period/);
});

test("a project at the home directory is published as home", () => {
  const result = rollup(
    inputs({ rows: [row({ projectRoot: "/Users/you", costUsd: 1 })] }),
    { ...month, home: "/Users/you" },
    { now: NOW },
  );
  assert.equal(result.rows[0]?.project, "home");
  assert.ok(!JSON.stringify(result).includes("someone"));
});

// Claude Code keeps its list of prompts longer than the chats: a new store has prompts from before its first usage day
const EARLY_PROMPTS = [
  { minute: "2026-09-20T10:00", prompts: 5 },
  { minute: "2026-10-03T10:00", prompts: 3 },
  { minute: "2026-10-08T10:00", prompts: 2 },
];

test("a rolling window counts its prompts from the first day with usage, in the total and in its days", () => {
  const result = rollup(
    inputs({
      rows: [row({ day: "2026-10-05", costUsd: 1 })],
      promptMinutes: EARLY_PROMPTS,
      firstDay: "2026-10-05",
    }),
    { kind: "last30", tz: "UTC", host: "mbp", aliases: {}, groups: {} },
    { now: NOW },
  );
  assert.equal(result.totals.prompts, 2);
  assert.deepEqual(
    result.days.map((d) => [d.date, d.prompts]),
    [
      ["2026-10-05", 0],
      ["2026-10-08", 2],
    ],
  );
});

test("a month keeps every prompt, those before the first day with usage too, as the daily tables do", () => {
  assert.equal(monthOf({ promptMinutes: EARLY_PROMPTS, firstDay: "2026-10-05" }).totals.prompts, 5);
});

test("a rolling window of a store without any usage keeps its prompts: there is nothing to disagree with", () => {
  const result = rollup(
    inputs({ promptMinutes: EARLY_PROMPTS, firstDay: null }),
    { kind: "last30", tz: "UTC", host: "mbp", aliases: {}, groups: {} },
    { now: NOW },
  );
  assert.equal(result.totals.prompts, 10);
});
