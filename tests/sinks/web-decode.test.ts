import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeTable } from "../../src/sinks/dashboard/web/decode.js";

// `activity` is the small table with an optional column: date, host, prompts, requests, sessions (optional)
const COLUMNS = [
  { id: "date", type: "date" },
  { id: "host", type: "text" },
  { id: "prompts", type: "integer" },
  { id: "requests", type: "integer" },
  { id: "sessions", type: "integer" },
];
const PAGE_COLUMNS = ["key", "date", "host", "prompts", "requests", "sessions"];

test("a table missing a required column is refused, and the reason names the column id", () => {
  const columns = COLUMNS.filter((c) => c.id !== "prompts");
  const result = decodeTable("activity", columns, [{ columns: PAGE_COLUMNS, rows: [] }]);
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.reason.includes("prompts"));
});

test("a table whose required column has another type is refused, and the reason names the column id", () => {
  const columns = COLUMNS.map((c) => (c.id === "requests" ? { id: "requests", type: "text" } : c));
  const result = decodeTable("activity", columns, [{ columns: PAGE_COLUMNS, rows: [] }]);
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.reason.includes("requests"));
});

test("a column the meter does not know is ignored and not carried", () => {
  const columns = [...COLUMNS, { id: "zzz", type: "text" }];
  const result = decodeTable("activity", columns, [
    {
      columns: [...PAGE_COLUMNS, "zzz"],
      rows: [["k1", "2026-10-09", "h", "3", "4", "1", "extra"]],
    },
  ]);
  assert.deepEqual(result, {
    ok: true,
    skipped: 0,
    rows: [{ date: "2026-10-09", host: "h", prompts: 3, requests: 4, sessions: 1 }],
  });
});

test("an optional column the table lacks reads as null cells", () => {
  const columns = COLUMNS.filter((c) => c.id !== "sessions");
  const result = decodeTable("activity", columns, [
    {
      columns: PAGE_COLUMNS.filter((c) => c !== "sessions"),
      rows: [["k1", "2026-10-09", "h", "3", "4"]],
    },
  ]);
  assert.deepEqual(result, {
    ok: true,
    skipped: 0,
    rows: [{ date: "2026-10-09", host: "h", prompts: 3, requests: 4, sessions: null }],
  });
});

test("a row whose required cell cannot be read is skipped and counted, the other rows stay", () => {
  const result = decodeTable("activity", COLUMNS, [
    {
      columns: PAGE_COLUMNS,
      rows: [
        ["k1", "2026-10-09", "h", "3", "4", null],
        ["k2", "2026-10-10", "h", "three", "4", null],
      ],
    },
  ]);
  assert.deepEqual(result, {
    ok: true,
    skipped: 1,
    rows: [{ date: "2026-10-09", host: "h", prompts: 3, requests: 4, sessions: null }],
  });
});

test("rows of several pages are joined in order", () => {
  const result = decodeTable("activity", COLUMNS, [
    { columns: PAGE_COLUMNS, rows: [["k1", "2026-10-09", "h", 1, 1, 1]] },
    { columns: PAGE_COLUMNS, rows: [["k2", "2026-10-10", "h", 2, 2, 2]] },
  ]);
  assert.ok(result.ok);
  assert.deepEqual(result.ok ? result.rows.map((r) => r.date) : [], ["2026-10-09", "2026-10-10"]);
});

test("a page whose first column is not key is refused", () => {
  const result = decodeTable("activity", COLUMNS, [
    { columns: ["date", "key", "host", "prompts", "requests", "sessions"], rows: [] },
  ]);
  assert.equal(result.ok, false);
});

test("a page that names a column the table does not have is refused", () => {
  const result = decodeTable("activity", COLUMNS, [{ columns: [...PAGE_COLUMNS, "ghost"], rows: [] }]);
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.reason.includes("ghost"));
});

test("a page that lacks a required column is refused, naming it", () => {
  const result = decodeTable("activity", COLUMNS, [
    { columns: ["key", "date", "host", "prompts", "sessions"], rows: [] },
  ]);
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.reason.includes("requests"));
});

test("a refusal never quotes a cell", () => {
  const result = decodeTable("activity", COLUMNS, [
    {
      columns: [...PAGE_COLUMNS, "ghost"],
      rows: [["SECRET-KEY", "2026-10-09", "SECRET-HOST", 1, 1, 1, "x"]],
    },
  ]);
  assert.ok(!result.ok && !result.reason.includes("SECRET"));
});

test("week panel: decode: a week_end that is not a calendar date skips its row and is counted", () => {
  const limitCurve = decodeTable(
    "limitCurve",
    [
      { id: "week_end", type: "date" },
      { id: "hour", type: "integer" },
      { id: "at", type: "datetime" },
      { id: "used_pct", type: "number" },
    ],
    [
      {
        columns: ["key", "week_end", "hour", "at", "used_pct"],
        rows: [
          ["k1", '2026-12-02"x', 3, "2026-11-25T23:00:00.000Z", 10],
          ["k2", "2026-12-02", 4, "2026-11-26T00:00:00.000Z", 12],
        ],
      },
    ],
  );
  assert.ok(limitCurve.ok);
  if (!limitCurve.ok) return;
  assert.equal(limitCurve.skipped, 1);
  assert.deepEqual(
    limitCurve.rows.map((r) => r.week_end),
    ["2026-12-02"],
  );
});
