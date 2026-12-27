import assert from "node:assert/strict";
import { test } from "node:test";
import { STAGE_FAILED } from "../../src/cli/limits.js";
import type { ActivityObject, PeriodObject } from "../../src/contract/period.js";
import type { StatusLimits } from "../../src/contract/status.js";
import { NOT_EXPECTED } from "../../src/secrets/index.js";
import { TOKEN_EXPIRED } from "../../src/sources/limits/index.js";
import {
  activityRows,
  HOURS_COLUMNS,
  hoursRows,
  LIMITS_NOW_COLUMNS,
  limitsNowRows,
  MAX_ROW_BYTES,
  PROMPTS_COLUMNS,
  promptsRows,
  storedRowBytes,
} from "../../src/tables/tables.js";
import { day, period } from "./fixtures.js";

// The three new tables and the new `sessions` cell. Literals inline; one behaviour per test.

const NAMES = (m: Record<string, number>): Map<string, number> => new Map(Object.entries(m));

test("promptsRows: a hidden project folds into other and its name is in no row", () => {
  const { rows, refused } = promptsRows(
    [
      {
        date: "2026-12-01",
        byProject: NAMES({ alpha: 3, secret: 2, other: 1, unknown: 4 }),
        byModel: NAMES({}),
      },
    ],
    "mac",
    ["alpha"],
  );
  assert.deepEqual(refused, []);
  assert.deepEqual(rows, [
    {
      key: "2026-12-01|mac|project|alpha",
      values: { date: "2026-12-01", host: "mac", kind: "project", name: "alpha", prompts: 3 },
    },
    {
      key: "2026-12-01|mac|project|other",
      values: { date: "2026-12-01", host: "mac", kind: "project", name: "other", prompts: 7 },
    },
  ]);
  assert.doesNotMatch(JSON.stringify(rows), /secret/);
});

test("promptsRows: all projects keep their names; zero counts make no row; models go as they are", () => {
  const { rows } = promptsRows(
    [
      {
        date: "2026-12-01",
        byProject: NAMES({ alpha: 2, beta: 0 }),
        byModel: NAMES({ "claude-opus-5-5": 2 }),
      },
    ],
    "mac",
    "all",
  );
  assert.deepEqual(
    rows.map((r) => r.key),
    ["2026-12-01|mac|model|claude-opus-5-5", "2026-12-01|mac|project|alpha"],
  );
});

test("promptsRows: prompts no request answered have name null and an empty key segment", () => {
  const { rows } = promptsRows(
    [{ date: "2026-12-01", byProject: NAMES({}), byModel: NAMES({ "": 2 }) }],
    "mac",
    "all",
  );
  assert.equal(rows[0]?.key, "2026-12-01|mac|model|");
  assert.equal(rows[0]?.values.name, null);
  assert.equal(rows[0]?.values.prompts, 2);
});

test("promptsRows: a path-like project name is refused and blanked", () => {
  const { rows, refused } = promptsRows(
    [{ date: "2026-12-01", byProject: NAMES({ "/Users/you/secret": 2 }), byModel: NAMES({}) }],
    "mac",
    "all",
  );
  assert.deepEqual(rows, []);
  assert.equal(refused.length, 1);
  assert.equal(refused[0]?.project, "");
  assert.match(refused[0]?.reason ?? "", /project looks like a path/);
  assert.doesNotMatch(JSON.stringify(refused), /secret/);
});

test("promptsRows: a Windows path as a project name is refused and blanked", () => {
  const { rows, refused } = promptsRows(
    [{ date: "2026-12-01", byProject: NAMES({ "C:\\Users\\you\\secret": 2 }), byModel: NAMES({}) }],
    "mac",
    "all",
  );
  assert.deepEqual(rows, []);
  assert.match(refused[0]?.reason ?? "", /project looks like a path/);
});

function dayObject(date: string, byHour: number[]): PeriodObject {
  return period({ kind: "day", period: date, days: [{ ...day(date), by_hour: byHour }] });
}
const hours = (at: Record<number, number>): number[] => Array.from({ length: 24 }, (_, h) => at[h] ?? 0);

test("hoursRows: an empty day and a day before the first request make no row; the others sum to the requests", () => {
  const { rows, refused } = hoursRows(
    [
      dayObject("2026-11-30", hours({ 9: 5 })),
      dayObject("2026-12-01", hours({ 9: 4, 14: 6 })),
      dayObject("2026-12-02", hours({})),
    ],
    "mac",
    "2026-12-01",
  );
  assert.deepEqual(refused, []);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.key, "2026-12-01|mac");
  assert.equal(rows[0]?.values.h09, 4);
  assert.equal(rows[0]?.values.h14, 6);
  assert.equal(rows[0]?.values.h00, 0);
  assert.deepEqual(
    Object.keys(rows[0]?.values ?? {}),
    HOURS_COLUMNS.map((c) => c.id),
  );
  const sum = HOURS_COLUMNS.slice(2).reduce((a, c) => a + Number(rows[0]?.values[c.id]), 0);
  assert.equal(sum, 10);
});

test("hoursRows: no first request day, no row", () => {
  assert.deepEqual(hoursRows([dayObject("2026-12-01", hours({ 9: 4 }))], "mac", null).rows, []);
});

const SEVEN_DAY = { window: "seven_day", utilization: 41.5, resetsAt: "2026-12-08T19:59:59.589Z" };
const FIVE_HOUR = { window: "five_hour", utilization: 12, resetsAt: null };

function view(over: Partial<StatusLimits> = {}): StatusLimits {
  return {
    fetchedAt: "2026-12-04T10:00:29.700Z",
    windows: [FIVE_HOUR, SEVEN_DAY],
    problem: null,
    ...over,
  };
}

test("limitsNowRows: no fetch, no row", () => {
  const { rows } = limitsNowRows(view({ fetchedAt: null, windows: [] }));
  assert.deepEqual(rows, []);
});

test("limitsNowRows: one row per window keyed by the window; times rounded to the nearest minute", () => {
  const { rows, refused } = limitsNowRows(view({ plan: "Max 5x" }));
  assert.deepEqual(refused, []);
  assert.deepEqual(rows.map((r) => r.key).sort(), ["five_hour", "seven_day"]);
  const seven = rows.find((r) => r.key === "seven_day")?.values;
  assert.equal(seven?.used_pct, 41.5);
  assert.equal(seven?.resets_at, "2026-12-08T20:00:00.000Z");
  assert.equal(seven?.fetched_at, "2026-12-04T10:00:00.000Z");
  assert.equal(seven?.plan, "Max 5x");
  assert.equal(rows.find((r) => r.key === "five_hour")?.values.resets_at, null);
  assert.deepEqual(
    Object.keys(seven ?? {}),
    LIMITS_NOW_COLUMNS.map((c) => c.id),
  );
});

test("limitsNowRows: an unknown problem text becomes unknown, a closed one stays, HTTP codes stay", () => {
  const reasonOf = (reason: string): unknown =>
    limitsNowRows(view({ problem: { reason, since: "2026-12-04T09:00:10.000Z" } })).rows[0]?.values.problem;
  assert.equal(reasonOf("something with /Users/you/secret in it"), "unknown");
  assert.equal(reasonOf("HTTP 503"), "HTTP 503");
  assert.equal(reasonOf("HTTP 5031"), "unknown");
  assert.equal(reasonOf("endpoint unreachable"), "endpoint unreachable");
  assert.equal(reasonOf("sign-in not read"), "sign-in not read");
  assert.equal(reasonOf("unexpected answer"), "unexpected answer");
  assert.equal(reasonOf("no Claude Code sign-in in the Keychain"), "no Claude Code sign-in in the Keychain");
  assert.equal(reasonOf("Keychain refused"), "Keychain refused");
  assert.equal(
    reasonOf("the Claude Code sign-in is not in the expected form"),
    "the Claude Code sign-in is not in the expected form",
  );
  assert.equal(limitsNowRows(view()).rows[0]?.values.problem, null);
  assert.equal(
    limitsNowRows(view({ problem: { reason: "x", since: "2026-12-04T09:00:10.000Z" } })).rows[0]?.values
      .problem_since,
    "2026-12-04T09:00:00.000Z",
  );
});

test("limitsNowRows: the closed reasons are pinned to the constants the modules write", () => {
  const reasonOf = (reason: string): unknown =>
    limitsNowRows(view({ problem: { reason, since: "2026-12-04T09:00:10.000Z" } })).rows[0]?.values.problem;
  assert.equal(TOKEN_EXPIRED, "token expired — open Claude Code");
  assert.equal(STAGE_FAILED, "stage failed");
  assert.equal(NOT_EXPECTED, "the Claude Code sign-in is not in the expected form");
  assert.equal(reasonOf(NOT_EXPECTED), NOT_EXPECTED);
  assert.equal(reasonOf(TOKEN_EXPIRED), TOKEN_EXPIRED);
  assert.equal(reasonOf(STAGE_FAILED), STAGE_FAILED);
});

test("limitsNowRows: the split fills the seven_day row only, unknown products add into other_pct", () => {
  const { rows, unknownProducts } = limitsNowRows(
    view({
      breakdown: {
        windowStartedAt: "2026-12-01T20:00:20.000Z",
        asOf: "2026-12-04T10:00:40.000Z",
        rows: [
          {
            key: "claude_code",
            displayName: "Claude Code",
            percent: 50,
            percentOfLimit: 20.5,
            usd: 12,
            basis: "measured",
          },
          { key: "chat", displayName: "Chats", percent: 25, percentOfLimit: 10.1, usd: 6, basis: "estimate" },
          {
            key: "brand_new",
            displayName: "New",
            percent: 10,
            percentOfLimit: 0.1,
            usd: 1,
            basis: "estimate",
          },
          { key: "other", displayName: "Other", percent: 15, percentOfLimit: 0.2, usd: 1, basis: "estimate" },
        ],
        usdPerPercent: 0.5849,
        limitUsd: 58.49,
        withheld: null,
      },
    }),
  );
  assert.equal(unknownProducts, 1);
  const seven = rows.find((r) => r.key === "seven_day")?.values;
  assert.equal(seven?.claude_code_pct, 20.5);
  assert.equal(seven?.chat_pct, 10.1);
  assert.equal(seven?.cowork_pct, null);
  assert.equal(seven?.other_pct, 0.3);
  assert.equal(seven?.usd_per_pct, 58);
  assert.equal(seven?.claude_code_usd, 1200); // the Claude Code row's measured dollars, in cents, unrounded by the rate
  assert.equal(seven?.usd_withheld, null);
  assert.equal(seven?.split_from, "2026-12-01T20:00:00.000Z");
  assert.equal(seven?.split_to, "2026-12-04T10:01:00.000Z");
  const five = rows.find((r) => r.key === "five_hour")?.values;
  assert.equal(five?.claude_code_pct, null);
  assert.equal(five?.usd_per_pct, null);
  assert.equal(five?.claude_code_usd, null);
  assert.equal(five?.split_from, null);
});

test("limitsNowRows: a withheld estimate has no cents and names why", () => {
  const { rows } = limitsNowRows(
    view({
      breakdown: {
        windowStartedAt: "2026-12-01T20:00:00.000Z",
        asOf: "2026-12-04T10:00:00.000Z",
        rows: [
          {
            key: "claude_code",
            displayName: "Claude Code",
            percent: 100,
            percentOfLimit: 2,
            usd: null,
            basis: "measured",
          },
        ],
        usdPerPercent: null,
        limitUsd: null,
        withheld: "the split has no Claude Code row",
      },
    }),
  );
  const seven = rows.find((r) => r.key === "seven_day")?.values;
  assert.equal(seven?.usd_per_pct, null);
  assert.equal(seven?.usd_withheld, "the split has no Claude Code row");
});

const ACTIVITY: ActivityObject = {
  schema: "corlecti-meter/period@1",
  period: "2026-11",
  kind: "activity",
  tz: "UTC",
  days: [
    { date: "2026-11-30", prompts: 2, requests: 0 },
    { date: "2026-12-01", prompts: 4, requests: 9 },
    { date: "2026-12-02", prompts: 1, requests: 3 },
  ],
  generated_at: "2026-12-04T10:00:00.000Z",
};

test("activityRows: a null sessions map gives sessions null on every row", () => {
  const { rows } = activityRows(ACTIVITY, "mac", "2026-12-01", null);
  assert.deepEqual(
    rows.map((r) => r.values.sessions),
    [null, null, null],
  );
});

test("activityRows: sessions is the map's count, 0 on a day without a start (also before the first request day)", () => {
  const { rows } = activityRows(ACTIVITY, "mac", "2026-12-01", new Map([["2026-12-01", 3]]));
  assert.deepEqual(
    rows.map((r) => [r.values.date, r.values.sessions]),
    [
      ["2026-11-30", 0],
      ["2026-12-01", 3],
      ["2026-12-02", 0],
    ],
  );
});

test("activityRows: no first request day, the sessions map still gives 0 and the count", () => {
  const { rows } = activityRows(ACTIVITY, "mac", null, new Map([["2026-12-01", 3]]));
  assert.deepEqual(
    rows.map((r) => r.values.sessions),
    [0, 3, 0],
  );
});

test("a worst-case row of each new table is within the row cap or refused by name", () => {
  const long = "n".repeat(200);
  const prompts = promptsRows(
    [{ date: "2026-12-01", byProject: NAMES({ [long]: 1 }), byModel: NAMES({}) }],
    "mac",
    "all",
  );
  assert.equal(prompts.rows.length + prompts.refused.length, 1);
  for (const r of prompts.rows) assert.ok(storedRowBytes(PROMPTS_COLUMNS, r.values) <= MAX_ROW_BYTES);
  assert.ok(prompts.refused.every((r) => /over 200/.test(r.reason)));
  const full = {
    date: "2026-12-01",
    host: "h".repeat(190),
    ...Object.fromEntries(HOURS_COLUMNS.slice(2).map((c) => [c.id, 999999999])),
  };
  assert.ok(storedRowBytes(HOURS_COLUMNS, full) <= MAX_ROW_BYTES);
  const now = limitsNowRows(
    view({
      plan: long,
      problem: { reason: "x".repeat(200), since: "2026-12-04T09:00:00.000Z" },
      breakdown: {
        windowStartedAt: "2026-12-01T20:00:00.000Z",
        asOf: "2026-12-04T10:00:00.000Z",
        rows: [],
        usdPerPercent: 1,
        limitUsd: 100,
        withheld: long,
      },
    }),
  );
  assert.equal(now.rows.length + now.refused.length, 2);
  for (const r of now.rows) assert.ok(storedRowBytes(LIMITS_NOW_COLUMNS, r.values) <= MAX_ROW_BYTES);
});
