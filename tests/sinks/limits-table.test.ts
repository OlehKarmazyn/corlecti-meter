import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createClient } from "../../src/sinks/corlecti-map/client.js";
import { createDatasetsClient } from "../../src/sinks/corlecti-map/datasets.js";
import { sinkIdFor } from "../../src/sinks/corlecti-map/publish.js";
import { runTables } from "../../src/sinks/corlecti-map/table-publish.js";
import { limitsWeeksPanel } from "../../src/sinks/dashboard/web/limits.js";
import { openStore } from "../../src/store/index.js";
import { readLedger } from "../../src/store/table-ledger.js";
import type { TableCollection } from "../../src/tables/table-collect.js";
import {
  LIMITS_COLUMNS,
  LIMITS_TABLE_TITLE,
  limitsRows,
  sourceLabel,
  type TableRow,
} from "../../src/tables/tables.js";
import { FakeMap } from "./fake-map.js";
import { TableServer } from "./table-server.js";

// The third Map table, "Plan limits by week": one row per week of the seven_day window, keyed by the week's end date in the
// board's zone. ONE-WAY DOOR: its columns are frozen here as literals, like the two day tables'.

test("limits table: the frozen column spec, title and source label", () => {
  assert.equal(LIMITS_TABLE_TITLE, "Plan limits by week");
  assert.equal(sourceLabel("limits"), "corlecti-meter:limits@1");
  assert.deepEqual(LIMITS_COLUMNS, [
    { id: "week_end", name: "Week ends", type: "date" },
    { id: "week_start", name: "Week starts", type: "date" },
    { id: "used_pct", name: "Weekly limit used, %", type: "number" },
    {
      id: "cost_usd",
      name: "Claude Code cost in the week (API-equivalent)",
      type: "money",
      currency: "USD",
    },
    {
      id: "usd_per_pct",
      name: "Claude Code cost per 1% of the limit",
      type: "money",
      currency: "USD",
    },
    { id: "claude_code_pct", name: "Claude Code, % of limit", type: "number" },
    { id: "cowork_pct", name: "Cowork, %", type: "number" },
    { id: "chat_pct", name: "Chats, %", type: "number" },
    { id: "other_pct", name: "Other, %", type: "number" },
    { id: "complete", name: "Week finished", type: "boolean" },
    { id: "readings", name: "Readings", type: "integer" },
    { id: "last_reading_at", name: "Last reading", type: "datetime" },
    { id: "plan", name: "Plan", type: "text" },
    { id: "delta_pct", name: "Change from previous week, points", type: "number" },
    { id: "pace_pct", name: "Ahead of previous week at this hour, points", type: "number" },
    { id: "staleness_h", name: "Hours after last reading", type: "number" },
    { id: "first_reading_at", name: "First reading", type: "datetime" },
    { id: "plan_origin", name: "Plan from", type: "text" },
    { id: "level_pct", name: "Weekly limit used at the end, %", type: "number" },
    { id: "granted_pct", name: "Given back in the week, points", type: "number" },
  ]);
});

test("limits rows: a finished week in Europe/Warsaw — local dates, peak, cents, products, finished", () => {
  const built = limitsRows(
    [
      {
        resetsAt: "2026-12-02T20:00:00.000Z",
        startsAt: "2026-11-25T20:00:00.000Z",
        peakPct: 96,
        readings: 18,
        firstReadingAt: "2026-12-01T14:14:00.000Z",
        lastReadingAt: "2026-12-02T19:10:00.123Z",
        products: { claude_code: 54, cowork: 40, chat: 2, other: 0 },
        plan: "Ultra",
        planAt: "2026-12-02T19:10:00.123Z",
        costUsd: 1767.004,
        usdPerPct: 18.40629,
        complete: true,
      },
    ],
    "Europe/Warsaw",
  );
  assert.deepEqual(built, {
    rows: [
      {
        key: "2026-12-02",
        values: {
          week_end: "2026-12-02",
          week_start: "2026-11-25",
          used_pct: 96,
          cost_usd: 176700,
          usd_per_pct: 1841,
          claude_code_pct: 54,
          cowork_pct: 40,
          chat_pct: 2,
          other_pct: 0,
          complete: true,
          readings: 18,
          last_reading_at: "2026-12-02T19:10:00.123Z",
          plan: "Ultra",
          delta_pct: null,
          pace_pct: null,
          staleness_h: null,
          first_reading_at: "2026-12-01T14:14:00.000Z",
          plan_origin: null,
          level_pct: 96,
          granted_pct: 0,
        },
      },
    ],
    refused: [],
    unknownProducts: 0,
  });
});

test("limits rows: the end date is the board's local day (a reset at 23:30Z is the next day in Warsaw)", () => {
  const built = limitsRows(
    [
      {
        resetsAt: "2026-12-09T23:30:00.000Z",
        startsAt: "2026-12-02T23:30:00.000Z",
        peakPct: 5,
        readings: 1,
        firstReadingAt: "2026-12-04T10:00:00.000Z",
        lastReadingAt: "2026-12-04T10:00:00.000Z",
        products: null,
        costUsd: null,
        usdPerPct: null,
        complete: false,
      },
    ],
    "Europe/Warsaw",
  );
  assert.equal(built.rows[0]?.key, "2026-12-10");
  assert.equal(built.rows[0]?.values.week_start, "2026-12-03");
});

test("limits rows: a week without a split has null products; no cost is null money, never 0", () => {
  const built = limitsRows(
    [
      {
        resetsAt: "2026-12-09T20:00:00.000Z",
        startsAt: "2026-12-02T20:00:00.000Z",
        peakPct: 22,
        readings: 21,
        firstReadingAt: "2026-12-02T21:00:00.000Z",
        lastReadingAt: "2026-12-04T18:52:36.099Z",
        products: null,
        costUsd: null,
        usdPerPct: null,
        complete: false,
      },
    ],
    "UTC",
  );
  const values = built.rows[0]?.values;
  assert.equal(values?.claude_code_pct, null);
  assert.equal(values?.cowork_pct, null);
  assert.equal(values?.chat_pct, null);
  assert.equal(values?.other_pct, null);
  assert.equal(values?.cost_usd, null);
  assert.equal(values?.usd_per_pct, null);
  assert.equal(values?.complete, false);
});

test("limits rows: an unknown product key is added into other_pct and counted once", () => {
  const week = (resetsAt: string, products: Record<string, number>) => ({
    resetsAt,
    startsAt: new Date(Date.parse(resetsAt) - 7 * 86_400_000).toISOString(),
    peakPct: 30,
    readings: 2,
    firstReadingAt: "2026-12-01T10:00:00.000Z",
    lastReadingAt: "2026-12-01T11:00:00.000Z",
    products,
    costUsd: 10,
    usdPerPct: 1 / 3,
    complete: true,
  });
  const built = limitsRows(
    [
      week("2026-12-02T20:00:00.000Z", { claude_code: 20, other: 0.1, design: 0.2 }),
      week("2026-12-09T20:00:00.000Z", { claude_code: 20, design: 3 }),
    ],
    "UTC",
  );
  assert.equal(built.rows[0]?.values.other_pct, 0.3);
  assert.equal(built.rows[1]?.values.other_pct, 3);
  assert.equal(built.rows[0]?.values.usd_per_pct, 33);
  assert.equal(built.unknownProducts, 1);
});

test("limits rows: a week that resets at 20:00 UTC ends the next local day in Asia/Tokyo, and the page says so", () => {
  const built = limitsRows(
    [
      {
        resetsAt: "2026-12-02T20:00:00.000Z",
        startsAt: "2026-11-25T20:00:00.000Z",
        peakPct: 96,
        readings: 18,
        firstReadingAt: "2026-12-01T14:14:00.000Z",
        lastReadingAt: "2026-12-02T19:10:00.123Z",
        products: null,
        costUsd: null,
        usdPerPct: null,
        complete: true,
      },
    ],
    "Asia/Tokyo",
  );
  const values = built.rows[0]?.values;
  assert.equal(values?.week_end, "2026-12-03");
  assert.equal(values?.week_start, "2026-11-26");
  const html = limitsWeeksPanel(
    [
      {
        weekEnd: String(values?.week_end),
        weekStart: String(values?.week_start),
        peakPct: 96,
        readings: 18,
        lastReadingAt: "2026-12-02T19:10:00.123Z",
        plan: null,
        costUsd: null,
        usdPerPct: null,
        firstReadingAt: null,
        deltaPct: null,
        pacePct: null,
        stalenessH: null,
        planOrigin: null,
        curve: null,
        startsAt: null,
        complete: true,
      },
    ],
    "2026-12-05",
  );
  assert.ok(html.includes('data-set-week="2026-12-03">Thu 3 Dec</button></td>'), html);
});

// ---------------------------------------------------------------- the runner

const NOW = "2026-12-04T19:00:00.000Z";

function weekRow(weekEnd: string, usedPct: number): TableRow {
  return {
    key: weekEnd,
    values: {
      week_end: weekEnd,
      week_start: "2026-11-25",
      used_pct: usedPct,
      cost_usd: 176700,
      usd_per_pct: 1841,
      claude_code_pct: 54,
      cowork_pct: 40,
      chat_pct: 2,
      other_pct: 0,
      complete: true,
      readings: 18,
      last_reading_at: "2026-12-02T19:10:00.123Z",
      plan: "Ultra",
      delta_pct: null,
      pace_pct: null,
      staleness_h: null,
      first_reading_at: null,
      plan_origin: null,
      level_pct: usedPct,
      granted_pct: 0,
    },
  };
}

function collection(limits: TableRow[] | null, unknownProducts = 0): TableCollection {
  return {
    host: "testhost",
    usage: { rows: [], refused: [] },
    activity: { rows: [], refused: [] },
    coveredUsage: new Set(),
    coveredActivity: new Set(),
    firstRequestDay: null,
    ...(limits === null
      ? {}
      : {
          limits: { rows: limits, refused: [], unknownProducts, covered: new Set(limits.map((r) => r.key)) },
        }),
  };
}

function setup() {
  const fake = new FakeMap();
  const board = fake.addBoard("AI Usage · test");
  const server = new TableServer();
  fake.datasetHandler = server.handler;
  const mcp = createClient({
    url: "https://map.example.test/api/mcp",
    key: fake.key,
    allowedBoards: [board],
    fetch: fake.fetch,
  });
  const client = createDatasetsClient(mcp, {
    sleep: async () => {},
    random: () => 0.5,
    now: () => new Date(NOW),
  });
  const store = openStore(join(mkdtempSync(join(tmpdir(), "meter-limits-table-")), "m.db"));
  const sinkId = sinkIdFor(board);
  const run = (c: TableCollection, dryRun = false) =>
    runTables({
      client,
      boardId: board,
      sinkId,
      timezone: "UTC",
      collection: c,
      reader: store,
      store: dryRun ? null : store,
      allowShrink: false,
      now: NOW,
    });
  return { fake, board, server, store, sinkId, run };
}

test("limits runner: the third table is created with its label, key, position and zone, then filled", async () => {
  const h = setup();
  const report = await h.run(collection([weekRow("2026-12-02", 96)]));
  assert.equal(report.failure, null);
  assert.deepEqual(
    report.slots.map((s) => [s.title, s.added]),
    [
      ["Usage by day", 0],
      ["Activity by day", 0],
      ["Plan limits by week", 1],
    ],
  );
  const table = h.server.byTitle("Plan limits by week");
  assert.equal(table.source, "corlecti-meter:limits@1");
  assert.equal(table.positionX, 1600);
  assert.equal(table.positionY, 1200);
  const create = h.fake.calls("create_dataset").find((c) => c.args.title === "Plan limits by week");
  assert.equal(create?.idempotencyKey, createHash("sha256").update(`${h.board}limits1`).digest("hex"));
  assert.deepEqual(table.rows.get("2026-12-02"), {
    week_end: "2026-12-02",
    week_start: "2026-11-25",
    used_pct: 96,
    cost_usd: "176700",
    usd_per_pct: "1841",
    claude_code_pct: 54,
    cowork_pct: 40,
    chat_pct: 2,
    other_pct: 0,
    complete: true,
    readings: "18",
    last_reading_at: "2026-12-02T19:10:00.123Z",
    plan: "Ultra",
    delta_pct: null,
    pace_pct: null,
    staleness_h: null,
    first_reading_at: null,
    plan_origin: null,
    level_pct: 96,
    granted_pct: 0,
  });
  assert.deepEqual([...readLedger(h.store, h.sinkId, "limits").keys()], ["2026-12-02"]);
});

test("limits runner: a rising peak is a changed row; the same week again is unchanged", async () => {
  const h = setup();
  await h.run(collection([weekRow("2026-12-09", 20)]));
  const second = await h.run(collection([weekRow("2026-12-09", 22)]));
  const limits = second.slots.find((s) => s.slot === "limits");
  assert.deepEqual([limits?.added, limits?.changed, limits?.unchanged], [0, 1, 0]);
  const third = await h.run(collection([weekRow("2026-12-09", 22)]));
  const steady = third.slots.find((s) => s.slot === "limits");
  assert.deepEqual(
    [steady?.added, steady?.changed, steady?.unchanged, steady?.refusals.length],
    [0, 0, 1, 0],
  );
});

test("limits runner: a lost ledger is rebuilt from the whole table (it has no host column) and nothing is resent", async () => {
  const h = setup();
  await h.run(collection([weekRow("2026-12-02", 96), weekRow("2026-12-09", 22)]));
  h.store.db.prepare("DELETE FROM table_ledger WHERE slot = 'limits'").run();
  h.store.db.prepare("DELETE FROM sync_state WHERE period_key = 'table:limits:rebuilt'").run();
  const before = h.fake.calls("upsert_rows").length;
  const again = await h.run(collection([weekRow("2026-12-02", 96), weekRow("2026-12-09", 22)]));
  const limits = again.slots.find((s) => s.slot === "limits");
  assert.deepEqual([limits?.added, limits?.changed, limits?.unchanged], [0, 0, 2]);
  const query = h.fake.calls("query_dataset").at(-1);
  assert.notEqual(query, undefined);
  assert.equal((query?.args.query as Record<string, unknown> | undefined)?.where, undefined);
  assert.equal(h.fake.calls("upsert_rows").length, before, "nothing is resent");
});

test("limits runner: without weeks in the collection there is no third table and no third report", async () => {
  const h = setup();
  const report = await h.run(collection(null));
  assert.deepEqual(
    report.slots.map((s) => s.slot),
    ["usage", "activity"],
  );
  assert.equal(h.server.tables.size, 2);
});

test("limits runner: a dry run says it would create the table and sends no row", async () => {
  const h = setup();
  const report = await h.run(collection([weekRow("2026-12-02", 96)], 1), true);
  const limits = report.slots.find((s) => s.slot === "limits");
  assert.equal(limits?.wouldCreate, true);
  assert.deepEqual(limits?.keys, { add: ["2026-12-02"], change: [], delete: [] });
  assert.equal(limits?.unknownProducts, 1);
  assert.equal(h.fake.calls("create_dataset").length, 0);
  assert.equal(h.fake.calls("upsert_rows").length, 0);
});

test("limits runner: a reset moved within one local day keeps the week's row (changed, not deleted) and the run is not refused", async () => {
  const h = setup();
  await h.run(collection([weekRow("2026-12-02", 96), weekRow("2026-12-09", 20)]));
  // the view merges the two resets of 2026-12-09 into one week, so the collection still has one row for that day
  const again = await h.run(collection([weekRow("2026-12-02", 96), weekRow("2026-12-09", 22)]));
  const limits = again.slots.find((s) => s.slot === "limits");
  assert.deepEqual([limits?.changed, limits?.deleted, limits?.refusals.length], [1, 0, 0]);
  assert.deepEqual([...h.server.byTitle("Plan limits by week").rows.keys()].sort(), [
    "2026-12-02",
    "2026-12-09",
  ]);
});

test("limits rows: a week without a plan has a null plan; the week's plan is passed on as it is", () => {
  const week = {
    resetsAt: "2026-12-09T20:00:00.000Z",
    startsAt: "2026-12-02T20:00:00.000Z",
    peakPct: 5,
    readings: 1,
    firstReadingAt: "2026-12-04T10:00:00.000Z",
    lastReadingAt: "2026-12-04T10:00:00.000Z",
    products: null,
    costUsd: null,
    usdPerPct: null,
    complete: false,
  };
  const built = limitsRows(
    [week, { ...week, resetsAt: "2026-12-16T20:00:00.000Z", plan: "default_claude_team_premium" }],
    "UTC",
  );
  assert.equal(built.rows[0]?.values.plan, null);
  assert.equal(built.rows[1]?.values.plan, "default_claude_team_premium");
});
