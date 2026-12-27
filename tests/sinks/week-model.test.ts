import assert from "node:assert/strict";
import { test } from "node:test";
import type { DashboardData, Row } from "../../src/contract/dashboard.js";
import { decodeTable } from "../../src/sinks/dashboard/web/decode.js";
import { model } from "../../src/sinks/dashboard/web/model.js";

// The page's side of the weeks: the `limitCurve` rows joined to the `limits` weeks by `week_end`, the compare cells as
// published, `limitsNow.plan_origin` as the plan's origin, and an older board without the new columns read as nulls.

function data(over: Partial<DashboardData> = {}): DashboardData {
  return {
    schema: "corlecti-meter/dashboard@1",
    tz: "UTC",
    today: "2026-10-09",
    asOf: { source: "ingest", at: "2026-10-09T11:00:00.000Z" },
    usage: [],
    skipped: {},
    refused: {},
    ...over,
  };
}

/** A `limits` row as this build publishes it, with the five appended cells. */
function week(weekEnd: string, weekStart: string, over: Row = {}): Row {
  return {
    week_end: weekEnd,
    week_start: weekStart,
    used_pct: 40,
    cost_usd: 1000,
    usd_per_pct: 25,
    claude_code_pct: null,
    cowork_pct: null,
    chat_pct: null,
    other_pct: null,
    complete: true,
    readings: 3,
    last_reading_at: "2026-10-07T09:30:00.000Z",
    plan: "Max 5x",
    delta_pct: 5.5,
    pace_pct: null,
    staleness_h: 10.5,
    first_reading_at: "2026-10-01T08:00:00.000Z",
    plan_origin: "claude_code",
    ...over,
  };
}

const point = (weekEnd: string, hour: number, pct: number): Row => ({
  week_end: weekEnd,
  hour,
  at: "2026-10-01T08:00:00.000Z",
  used_pct: pct,
});

test("weeks: model joins limitCurve rows to their week by week_end, sorted by hour", () => {
  const page = model(
    data({
      limits: [week("2026-10-07", "2026-09-30"), week("2026-10-14", "2026-10-07", { complete: false })],
      limitCurve: [
        point("2026-10-14", 30, 12),
        point("2026-10-07", 50, 40),
        point("2026-10-07", 2, 10),
        point("2026-10-14", 3, 4),
      ],
    }),
  );
  assert.deepEqual(
    page.limitWeeks?.map((w) => [w.weekEnd, w.curve]),
    [
      [
        "2026-10-07",
        [
          { hour: 2, pct: 10 },
          { hour: 50, pct: 40 },
        ],
      ],
      [
        "2026-10-14",
        [
          { hour: 3, pct: 4 },
          { hour: 30, pct: 12 },
        ],
      ],
    ],
  );
});

test("weeks: model: a week without limitCurve rows has a null curve, and so does every week without the table", () => {
  const some = model(
    data({
      limits: [week("2026-10-07", "2026-09-30"), week("2026-10-14", "2026-10-07")],
      limitCurve: [point("2026-10-14", 3, 4)],
    }),
  );
  assert.equal(some.limitWeeks?.[0]?.curve, null);
  assert.deepEqual(some.limitWeeks?.[1]?.curve, [{ hour: 3, pct: 4 }]);
  const none = model(data({ limits: [week("2026-10-07", "2026-09-30")] }));
  assert.equal(none.limitWeeks?.[0]?.curve, null);
  assert.equal(none.has.limitCurve, false);
});

test("weeks: model: the compare cells and the first reading are the row's values as published", () => {
  const page = model(data({ limits: [week("2026-10-07", "2026-09-30")] }));
  const [w] = page.limitWeeks ?? [];
  assert.equal(w?.deltaPct, 5.5);
  assert.equal(w?.pacePct, null);
  assert.equal(w?.stalenessH, 10.5);
  assert.equal(w?.firstReadingAt, "2026-10-01T08:00:00.000Z");
  assert.equal(w?.planOrigin, "claude_code");
});

test("weeks: model: an older board's limits rows without the new columns read as nulls, not a refusal", () => {
  const old: Row = {
    week_end: "2026-10-07",
    week_start: "2026-09-30",
    used_pct: 40,
    cost_usd: 1000,
    usd_per_pct: 25,
    claude_code_pct: null,
    cowork_pct: null,
    chat_pct: null,
    other_pct: null,
    complete: true,
    readings: 3,
    last_reading_at: "2026-10-07T09:30:00.000Z",
  };
  const decoded = decodeTable(
    "limits",
    Object.entries(old).map(([id]) => ({
      id,
      type: {
        week_end: "date",
        week_start: "date",
        used_pct: "number",
        cost_usd: "money",
        usd_per_pct: "money",
        claude_code_pct: "number",
        cowork_pct: "number",
        chat_pct: "number",
        other_pct: "number",
        complete: "boolean",
        readings: "integer",
        last_reading_at: "datetime",
      }[id] as string,
    })),
    [{ columns: ["key", ...Object.keys(old)], rows: [["2026-10-07", ...Object.values(old)]] }],
  );
  assert.ok(decoded.ok);
  if (!decoded.ok) return;
  assert.equal(decoded.rows[0]?.delta_pct, null);
  assert.equal(decoded.rows[0]?.plan_origin, null);
  const page = model(data({ limits: decoded.rows }));
  const [w] = page.limitWeeks ?? [];
  assert.equal(w?.deltaPct, null);
  assert.equal(w?.pacePct, null);
  assert.equal(w?.stalenessH, null);
  assert.equal(w?.firstReadingAt, null);
  assert.equal(w?.planOrigin, null);
});

test("weeks: model: an older board's limitsNow rows without plan_origin decode, with no origin", () => {
  const columns = [
    ["window", "text"],
    ["used_pct", "number"],
    ["resets_at", "datetime"],
    ["fetched_at", "datetime"],
    ["plan", "text"],
    ["problem", "text"],
    ["problem_since", "datetime"],
    ["claude_code_pct", "number"],
    ["cowork_pct", "number"],
    ["chat_pct", "number"],
    ["other_pct", "number"],
    ["usd_per_pct", "money"],
    ["usd_withheld", "text"],
    ["split_from", "datetime"],
    ["split_to", "datetime"],
    ["claude_code_usd", "money"],
  ];
  const decoded = decodeTable(
    "limitsNow",
    columns.map(([id, type]) => ({ id: id as string, type: type as string })),
    [
      {
        columns: ["key", ...columns.map(([id]) => id as string)],
        rows: [
          [
            "seven_day",
            "seven_day",
            41,
            "2026-10-14T20:00:00.000Z",
            "2026-10-09T10:00:00.000Z",
            "Max 5x",
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
          ],
        ],
      },
    ],
  );
  assert.ok(decoded.ok);
  if (!decoded.ok) return;
  const page = model(data({ limitsNow: decoded.rows }));
  assert.equal(page.limits?.plan, "Max 5x");
  assert.equal(page.limits?.planOrigin, undefined);
});

test("weeks: decodeTable refuses a limitCurve table without the hour column", () => {
  const decoded = decodeTable(
    "limitCurve",
    [
      { id: "week_end", type: "date" },
      { id: "at", type: "datetime" },
      { id: "used_pct", type: "number" },
    ],
    [{ columns: ["key", "week_end", "at", "used_pct"], rows: [["2026-10-07|2", "2026-10-07", "x", 1]] }],
  );
  assert.deepEqual(decoded, { ok: false, reason: 'required column "hour" is missing' });
});

test("weeks: model takes the plan's origin from limitsNow", () => {
  const page = model(
    data({
      limitsNow: [
        {
          window: "seven_day",
          used_pct: 41,
          resets_at: "2026-10-14T20:00:00.000Z",
          fetched_at: "2026-10-09T10:00:00.000Z",
          plan: "Team",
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
          plan_origin: "user",
        },
      ],
    }),
  );
  assert.equal(page.limits?.plan, "Team");
  assert.equal(page.limits?.planOrigin, "user");
});

test("weeks: a curve row's granted_pct reaches the page's curve; the week's level_pct and granted_pct its week", () => {
  const page = model(
    data({
      limits: [week("2026-10-14", "2026-10-07", { complete: false, level_pct: 34, granted_pct: 47 })],
      limitCurve: [
        { week_end: "2026-10-14", hour: 52, at: "2026-10-09T20:00:00.000Z", used_pct: 19, granted_pct: 47 },
        { week_end: "2026-10-14", hour: 53, at: "2026-10-09T21:00:00.000Z", used_pct: 20, granted_pct: null },
      ],
    }),
  );
  const [only] = page.limitWeeks ?? [];
  assert.deepEqual(only?.curve, [
    { hour: 52, pct: 19, granted: 47 },
    { hour: 53, pct: 20 },
  ]);
  assert.equal(only?.levelPct, 34);
  assert.equal(only?.grantedPct, 47);
});
