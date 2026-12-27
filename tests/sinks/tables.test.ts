import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActivityObject, PeriodObject, PeriodRow } from "../../src/contract/period.js";
import {
  ACTIVITY_COLUMNS,
  ACTIVITY_TABLE_TITLE,
  activityRows,
  HOURS_COLUMNS,
  HOURS_TABLE_TITLE,
  LIMITS_NOW_COLUMNS,
  LIMITS_NOW_TABLE_TITLE,
  MAX_ROW_BYTES,
  PROMPTS_COLUMNS,
  PROMPTS_TABLE_TITLE,
  refusalOf,
  sourceLabel,
  storedRowBytes,
  TABLES_VERSION,
  USAGE_COLUMNS,
  USAGE_TABLE_TITLE,
  usageRows,
} from "../../src/tables/tables.js";
import { day, period, row } from "./fixtures.js";

const ALL = { projects: "all" } as const;

/** A `kind: "day"` object as `rollup(..., {tableDays: true})` gives it. */
function dayObject(date: string, rows: PeriodRow[]): PeriodObject {
  return period({ kind: "day", period: date, days: [day(date, rows)] });
}

const priced = (over: Partial<PeriodRow> = {}): PeriodRow => row({ cost_basis: "cc_allocated", ...over });

test("the column specs are frozen: ids, names, types, currency", () => {
  assert.deepEqual(USAGE_COLUMNS, [
    { id: "date", name: "Date", type: "date" },
    { id: "host", name: "Host", type: "text" },
    { id: "tool", name: "Tool", type: "text" },
    { id: "project", name: "Project", type: "text" },
    { id: "model", name: "Model", type: "text" },
    { id: "requests", name: "Requests", type: "integer" },
    { id: "input", name: "Input tokens (uncached)", type: "integer" },
    { id: "output", name: "Output tokens", type: "integer" },
    { id: "cache_read", name: "Cache read tokens", type: "integer" },
    { id: "cache_write", name: "Cache write tokens", type: "integer" },
    { id: "unpriced_tokens", name: "Unpriced tokens", type: "integer" },
    { id: "cost_usd", name: "Cost (API-equivalent)", type: "money", currency: "USD" },
    { id: "cost_logged_usd", name: "Logged cost", type: "money", currency: "USD" },
    { id: "cost_basis", name: "Cost basis", type: "text" },
  ]);
  assert.deepEqual(ACTIVITY_COLUMNS, [
    { id: "date", name: "Date", type: "date" },
    { id: "host", name: "Host", type: "text" },
    { id: "prompts", name: "Prompts", type: "integer" },
    { id: "requests", name: "Requests", type: "integer" },
    { id: "sessions", name: "Sessions started", type: "integer" },
  ]);
  assert.deepEqual(PROMPTS_COLUMNS, [
    { id: "date", name: "Date", type: "date" },
    { id: "host", name: "Host", type: "text" },
    { id: "kind", name: "Kind", type: "text" },
    { id: "name", name: "Name", type: "text" },
    { id: "prompts", name: "Prompts", type: "integer" },
  ]);
  assert.deepEqual(HOURS_COLUMNS, [
    { id: "date", name: "Date", type: "date" },
    { id: "host", name: "Host", type: "text" },
    ...Array.from({ length: 24 }, (_, h) => ({
      id: `h${String(h).padStart(2, "0")}`,
      name: `${String(h).padStart(2, "0")}:00`,
      type: "integer",
    })),
  ]);
  assert.equal(HOURS_COLUMNS[2]?.id, "h00");
  assert.equal(HOURS_COLUMNS[25]?.name, "23:00");
  assert.deepEqual(LIMITS_NOW_COLUMNS, [
    { id: "window", name: "Window", type: "text" },
    { id: "used_pct", name: "Used, %", type: "number" },
    { id: "resets_at", name: "Resets", type: "datetime" },
    { id: "fetched_at", name: "Fetched", type: "datetime" },
    { id: "plan", name: "Plan", type: "text" },
    { id: "problem", name: "Not current because", type: "text" },
    { id: "problem_since", name: "Not current since", type: "datetime" },
    { id: "claude_code_pct", name: "Claude Code, % of limit", type: "number" },
    { id: "cowork_pct", name: "Cowork, % of limit", type: "number" },
    { id: "chat_pct", name: "Chats, % of limit", type: "number" },
    { id: "other_pct", name: "Other, % of limit", type: "number" },
    { id: "usd_per_pct", name: "Cost per 1% (Claude Code measured)", type: "money", currency: "USD" },
    { id: "usd_withheld", name: "No estimate because", type: "text" },
    { id: "split_from", name: "Split from", type: "datetime" },
    { id: "split_to", name: "Split to", type: "datetime" },
    {
      id: "claude_code_usd",
      name: "Claude Code measured dollars (split window)",
      type: "money",
      currency: "USD",
    },
    { id: "plan_origin", name: "Plan from", type: "text" },
  ]);
  assert.equal(PROMPTS_TABLE_TITLE, "Prompts by day");
  assert.equal(HOURS_TABLE_TITLE, "Requests by hour");
  assert.equal(LIMITS_NOW_TABLE_TITLE, "Plan limits now");
  for (const slot of ["prompts", "hours", "limitsNow"] as const) {
    assert.equal(sourceLabel(slot), `corlecti-meter:${slot}@1`);
  }
  for (const column of [
    ...USAGE_COLUMNS,
    ...ACTIVITY_COLUMNS,
    ...PROMPTS_COLUMNS,
    ...HOURS_COLUMNS,
    ...LIMITS_NOW_COLUMNS,
  ]) {
    assert.match(column.id, /^[a-z][a-z0-9_]{0,39}$/);
    assert.notEqual(column.id, "key");
    assert.notEqual(column.id, "row_key");
  }
  assert.equal(TABLES_VERSION, "1");
  assert.equal(sourceLabel("usage"), "corlecti-meter:usage@1");
  assert.equal(sourceLabel("activity"), "corlecti-meter:activity@1");
  assert.equal(USAGE_TABLE_TITLE, "Usage by day");
  assert.equal(ACTIVITY_TABLE_TITLE, "Activity by day");
});

test("a priced row becomes whole cents and keeps its basis; values hold every column in spec order", () => {
  const { rows, refused } = usageRows(
    [dayObject("2026-10-09", [priced({ cost_usd: 0.07, cost_logged_usd: 12.34 })])],
    ALL,
  );
  assert.deepEqual(refused, []);
  assert.deepEqual(
    Object.keys(rows[0]?.values ?? {}),
    USAGE_COLUMNS.map((c) => c.id),
  );
  assert.equal(rows[0]?.key, "2026-10-09|testhost|claude_code|alpha|claude-opus-5-5");
  assert.equal(rows[0]?.values.cost_usd, 7);
  assert.equal(rows[0]?.values.cost_logged_usd, 1234);
  assert.equal(rows[0]?.values.cost_basis, "cc_allocated");
});

test("an unpriced row has a null cost and a null basis, never 0", () => {
  const { rows } = usageRows(
    [dayObject("2026-10-09", [priced({ cost_usd: null, cost_logged_usd: null, unpriced_tokens: 50 })])],
    ALL,
  );
  assert.equal(rows[0]?.values.cost_usd, null);
  assert.equal(rows[0]?.values.cost_logged_usd, null);
  assert.equal(rows[0]?.values.cost_basis, null);
  assert.equal(rows[0]?.values.unpriced_tokens, 50);
});

test("| and \\ are escaped in the key and the cells keep the raw text; colliding pairs differ", () => {
  const { rows } = usageRows(
    [
      dayObject("2026-10-09", [
        priced({ project: "a|b", model: "c" }),
        priced({ project: "a", model: "b|c" }),
        priced({ project: "x\\", model: "y" }),
      ]),
    ],
    ALL,
  );
  assert.deepEqual(
    rows.map((r) => r.key),
    [
      "2026-10-09|testhost|claude_code|a\\|b|c",
      "2026-10-09|testhost|claude_code|a|b\\|c",
      "2026-10-09|testhost|claude_code|x\\\\|y",
    ],
  );
  assert.equal(rows[0]?.values.project, "a|b");
});

test("a bad row is refused by name while the good row beside it is returned", () => {
  const long = "p".repeat(190);
  const { rows, refused } = usageRows(
    [
      dayObject("2026-10-09", [
        priced({ project: "good" }),
        priced({ project: long }),
        priced({ project: "ctl\u0007x" }),
        priced({ project: "zork\ud800x" }),
        priced({ project: "/x/y" }),
        priced({ project: "-Users-you" }),
      ]),
    ],
    ALL,
  );
  assert.deepEqual(
    rows.map((r) => r.values.project),
    ["good"],
  );
  assert.equal(refused.length, 5);
  assert.ok(refused.every((r) => r.date === "2026-10-09" && /aliases/.test(r.reason)));
  assert.ok(refused.some((r) => /over 200/.test(r.reason)));
  assert.ok(refused.every((r) => r.project === ""));
});

test("a key of exactly 200 units passes, 201 is refused", () => {
  // key = "2026-10-09|testhost|claude_code|" (32) + project + "|claude-opus-5-5" (16)
  const fits = "p".repeat(200 - 32 - 16);
  const over = "p".repeat(200 - 32 - 16 + 1);
  const { rows, refused } = usageRows(
    [dayObject("2026-10-09", [priced({ project: fits }), priced({ project: over })])],
    ALL,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.key.length, 200);
  assert.equal(refused.length, 1);
});

test("the stored row is measured with numbers as strings and nulls omitted; over 4096 bytes is refused", () => {
  const values = { date: "2026-10-09", requests: 12, cost_usd: null };
  assert.equal(storedRowBytes(USAGE_COLUMNS, values), '{"date":"2026-10-09","requests":"12"}'.length);
  const big = { ...values, model: "m".repeat(MAX_ROW_BYTES) };
  assert.match(refusalOf(USAGE_COLUMNS, "k", [], big) ?? "", /over 4096/);
  assert.equal(refusalOf(USAGE_COLUMNS, "k", [], values), null);
});

test("a hidden project becomes other, rows merge, the basis mixes, and the name appears nowhere", () => {
  const { rows, refused } = usageRows(
    [
      dayObject("2026-10-09", [
        priced({ project: "shown", requests: 1 }),
        priced({ project: "secret-a", requests: 2, cost_usd: 1.5, cost_logged_usd: 1, cost_basis: "logged" }),
        priced({
          project: "secret-b",
          requests: 4,
          cost_usd: 2.25,
          cost_logged_usd: 2,
          cost_basis: "cc_allocated",
        }),
        priced({ project: "secret-c/x", requests: 8, cost_usd: null, cost_logged_usd: null }),
      ]),
    ],
    { projects: ["shown"] },
  );
  assert.deepEqual(refused, []);
  assert.deepEqual(
    rows.map((r) => r.values.project),
    ["other", "shown"],
  );
  const other = rows[0];
  assert.equal(other?.values.requests, 14);
  assert.equal(other?.values.cost_usd, 375);
  assert.equal(other?.values.cost_logged_usd, 300);
  assert.equal(other?.values.cost_basis, "mixed");
  assert.ok(!JSON.stringify({ rows, refused }).includes("secret"));
});

test("a hidden path-like project is folded before validation, so it neither leaks nor is refused", () => {
  const { rows, refused } = usageRows([dayObject("2026-10-09", [priced({ project: "/Users/you/secret" })])], {
    projects: ["shown"],
  });
  assert.deepEqual(refused, []);
  assert.equal(rows[0]?.values.project, "other");
});

test("opts.host replaces the row's host", () => {
  const { rows } = usageRows([dayObject("2026-10-09", [priced()])], { projects: "all", host: "mbp" });
  assert.equal(rows[0]?.values.host, "mbp");
});

test("stability: days built apart and together give equal cells, and a later day does not move an earlier one", () => {
  const a = dayObject("2026-10-08", [priced({ project: "x", cost_usd: 0.33 })]);
  const b = dayObject("2026-10-09", [priced({ project: "x", cost_usd: 0.67 })]);
  const apart = [...usageRows([a], ALL).rows, ...usageRows([b], ALL).rows];
  const together = usageRows([b, a], ALL).rows;
  assert.deepEqual(together, apart);
  assert.deepEqual(usageRows([a], ALL).rows, together.slice(0, 1));
});

test("usageRows of nothing is empty", () => {
  assert.deepEqual(usageRows([], ALL), { rows: [], refused: [] });
});

test("a day of 12 entries gives 12 rows, none of them other, each within the limits", () => {
  const entries = Array.from({ length: 12 }, (_, i) => priced({ project: `p${i}`, cost_usd: 0.1 }));
  const { rows } = usageRows([dayObject("2026-10-09", entries)], ALL);
  assert.equal(rows.length, 12);
  assert.ok(rows.every((r) => r.values.project !== "other"));
});

test("six fat rows stay within 4096 stored bytes and 200 key units", () => {
  const fat = [
    priced({ project: "é".repeat(100), model: "m" }),
    priced({ project: "😀".repeat(40), model: "m" }),
    priced({ project: "日".repeat(100), model: "m" }),
    priced({ project: "a|".repeat(60), model: "m" }),
    priced({
      project: "p",
      model: "m".repeat(120),
      requests: Number.MAX_SAFE_INTEGER,
      input: Number.MAX_SAFE_INTEGER,
    }),
    priced({ project: "\\".repeat(80), model: "m", cost_usd: 90071992547409.91 }),
  ];
  const { rows, refused } = usageRows([dayObject("2026-10-09", fat)], ALL);
  assert.equal(rows.length, 5);
  assert.equal(refused.length, 1);
  assert.match(refused[0]?.reason ?? "", /over 200/);
  assert.ok(rows.some((r) => r.values.project === "😀".repeat(40)));
  assert.ok(rows.some((r) => r.values.cost_usd === 9007199254740991));
  for (const r of rows) {
    assert.ok(r.key.length <= 200);
    assert.ok(storedRowBytes(USAGE_COLUMNS, r.values) <= MAX_ROW_BYTES);
  }
});

const activity: ActivityObject = {
  schema: "corlecti-meter/period@1",
  period: "2026-09",
  kind: "activity",
  tz: "UTC",
  days: [
    { date: "2026-10-01", prompts: 4, requests: 9 },
    { date: "2026-09-30", prompts: 2, requests: 0 },
  ],
  generated_at: "2026-10-09T12:00:00.000Z",
};

test("activityRows: the host is the argument, a prompts-only day has requests 0, one row per day sorted by key", () => {
  const { rows, refused } = activityRows(activity, "mbp", "2026-09-30");
  assert.deepEqual(refused, []);
  assert.deepEqual(rows, [
    {
      key: "2026-09-30|mbp",
      values: { date: "2026-09-30", host: "mbp", prompts: 2, requests: 0, sessions: null },
    },
    {
      key: "2026-10-01|mbp",
      values: { date: "2026-10-01", host: "mbp", prompts: 4, requests: 9, sessions: null },
    },
  ]);
});

test("activityRows: a host with a control character refuses every row but does not throw", () => {
  const { rows, refused } = activityRows(activity, "m\u0000bp", "2026-09-30");
  assert.equal(rows.length, 0);
  assert.equal(refused.length, 2);
  assert.equal(refused[0]?.project, "");
});

test("0.29 dollars is 29 cents (rounded, not floored)", () => {
  const { rows } = usageRows(
    [dayObject("2026-10-09", [priced({ cost_usd: 0.29, cost_logged_usd: 0.57 })])],
    ALL,
  );
  assert.equal(rows[0]?.values.cost_usd, 29);
  assert.equal(rows[0]?.values.cost_logged_usd, 57);
});

test("a line separator U+2028 in a project is refused", () => {
  const { rows, refused } = usageRows([dayObject("2026-10-09", [priced({ project: "a\u2028b" })])], ALL);
  assert.equal(rows.length, 0);
  assert.equal(refused.length, 1);
});

test("a model name that starts with -Users- is refused like a project", () => {
  const { rows, refused } = usageRows([dayObject("2026-10-09", [priced({ model: "-Users-you" })])], ALL);
  assert.equal(rows.length, 0);
  assert.equal(refused[0]?.model, "");
  assert.equal(refused[0]?.project, "alpha");
});

test("a refusal reason never repeats the refused value and is well-formed", () => {
  const { refused } = usageRows(
    [
      dayObject("2026-10-09", [
        priced({ project: "-Users-you-code" }),
        priced({ project: "zork\ud800x" }),
        priced({ project: "zesc\u001b[31mred" }),
        priced({ project: "/home/bob/secret" }),
        priced({ project: "p".repeat(250) }),
      ]),
    ],
    ALL,
  );
  assert.equal(refused.length, 5);
  for (const r of refused) {
    assert.match(r.reason, /^(project |the row key)/);
    assert.ok(!/\p{Cs}/u.test(r.reason));
    assert.ok(!/alice|zork|zesc|bob|secret/.test(r.reason));
    assert.ok(!r.reason.includes(String.fromCharCode(27)));
    assert.ok(!r.reason.includes("pppp"));
  }
});

test("usageRows throws on an object that is not a day object", () => {
  const month = period({ kind: "month", days: [day("2026-10-09", [priced()])] });
  assert.throws(() => usageRows([month], ALL), /kind "day"/);
});

test("usageRows throws on a priced row without cost_basis (not rolled with tableDays)", () => {
  assert.throws(() => usageRows([dayObject("2026-10-09", [row()])], ALL), /tableDays/);
});

test("usageRows throws on an unpriced row without cost_basis too (an all-unpriced day not rolled with tableDays)", () => {
  assert.throws(
    () => usageRows([dayObject("2026-10-09", [row({ cost_usd: null, cost_logged_usd: null })])], ALL),
    /tableDays/,
  );
});

test("the same date twice throws, across objects and inside one", () => {
  const a = dayObject("2026-10-09", [priced()]);
  assert.throws(() => usageRows([a, a], ALL), /2026-10-09/);
  const twice = period({ kind: "day", days: [day("2026-10-09", [priced()]), day("2026-10-09", [priced()])] });
  assert.throws(() => usageRows([twice], ALL), /2026-10-09/);
});

test("each refusal names the setting that fixes it: host hostLabel, project aliases, model and tool none", () => {
  const reasonOf = (over: Partial<PeriodRow>): string =>
    usageRows([dayObject("2026-10-09", [priced(over)])], ALL).refused[0]?.reason ?? "";
  assert.match(reasonOf({ host: "h\u0007" }), /hostLabel/);
  assert.match(reasonOf({ project: "/x/y" }), /aliases/);
  assert.match(reasonOf({ model: "-Users-you" }), /not publishable/);
  assert.doesNotMatch(reasonOf({ model: "-Users-you" }), /aliases|hostLabel/);
  assert.match(reasonOf({ tool: "t\u0007" }), /not publishable/);
});

test("a refused row blanks the value the refusal is about and keeps the other", () => {
  const { refused } = usageRows(
    [
      dayObject("2026-10-09", [
        priced({ project: "/x/y", model: "m1" }),
        priced({ project: "p2", model: "-Users-you" }),
        priced({ project: "p3\ud800", model: "m3" }),
        priced({ project: "p4\u0007", model: "m4" }),
      ]),
    ],
    ALL,
  );
  const byModel = (m: string) => refused.find((r) => r.model === m || r.project === "p2");
  assert.deepEqual(refused.map((r) => [r.project, r.model]).sort(), [
    ["", "m1"],
    ["", "m3"],
    ["", "m4"],
    ["p2", ""],
  ]);
  assert.ok(byModel("m1"));
});

test("activityRows: requests is null on a date before the first recorded request, kept from that date on", () => {
  const { rows } = activityRows(activity, "mbp", "2026-10-01");
  assert.equal(rows[0]?.values.requests, null);
  assert.equal(rows[1]?.values.requests, 9);
  const same = activityRows(activity, "mbp", "2026-09-30").rows;
  assert.equal(same[0]?.values.requests, 0);
});

test("activityRows: with no recorded request at all every requests cell is null", () => {
  const { rows } = activityRows(activity, "mbp", null);
  assert.deepEqual(
    rows.map((r) => r.values.requests),
    [null, null],
  );
});

test("a refused row blanks every failing value, not only the first", () => {
  const { refused } = usageRows(
    [dayObject("2026-10-09", [priced({ host: "h\u0007", project: "/x/y", model: "m1" })])],
    ALL,
  );
  assert.deepEqual(
    refused.map((r) => [r.project, r.model]),
    [["", "m1"]],
  );
  const both = usageRows([dayObject("2026-10-09", [priced({ project: "/x/y", model: "-Users-you" })])], ALL);
  assert.deepEqual(
    both.refused.map((r) => [r.project, r.model]),
    [["", ""]],
  );
});

test("the key-length hint names what applies: an activity row only hostLabel, a usage row aliases and hostLabel, a long model no fix", () => {
  const activityReason = activityRows(activity, "h".repeat(250), "2026-09-30").refused[0]?.reason ?? "";
  assert.match(activityReason, /hostLabel/);
  assert.doesNotMatch(activityReason, /aliases|project/);
  const usageReason =
    usageRows([dayObject("2026-10-09", [priced({ project: "p".repeat(250) })])], ALL).refused[0]?.reason ??
    "";
  assert.match(usageReason, /aliases/);
  assert.match(usageReason, /hostLabel/);
  assert.match(usageReason, /no setting shortens a model/);
});

test("every spec has at most 50 columns", () => {
  for (const columns of [
    USAGE_COLUMNS,
    ACTIVITY_COLUMNS,
    PROMPTS_COLUMNS,
    HOURS_COLUMNS,
    LIMITS_NOW_COLUMNS,
  ]) {
    assert.ok(columns.length <= 50);
  }
});

test("activityRows: on an all-projects target a day without session starts has sessions 0, even before the first request", () => {
  const { rows } = activityRows(activity, "mbp", "2026-10-01", new Map([["2026-10-01", 2]]));
  assert.equal(rows[0]?.values.sessions, 0); // 2026-09-30, prompts only
  assert.equal(rows[1]?.values.sessions, 2); // 2026-10-01
});

test("activityRows: a list target (no sessions map) keeps sessions null", () => {
  const { rows } = activityRows(activity, "mbp", "2026-09-30", null);
  assert.deepEqual(
    rows.map((r) => r.values.sessions),
    [null, null],
  );
});
