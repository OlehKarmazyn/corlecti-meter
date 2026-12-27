import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createClient } from "../../src/sinks/corlecti-map/client.js";
import { createDatasetsClient } from "../../src/sinks/corlecti-map/datasets.js";
import { sinkIdFor } from "../../src/sinks/corlecti-map/publish.js";
import { runTables } from "../../src/sinks/corlecti-map/table-publish.js";
import { openStore } from "../../src/store/index.js";
import { readSyncRows } from "../../src/store/sync-state.js";
import type { TableCollection } from "../../src/tables/table-collect.js";
import type { TableRow } from "../../src/tables/tables.js";
import { FakeMap } from "./fake-map.js";
import { TableServer } from "./table-server.js";

// D: Meter sets the chart view of each of its tables ONCE per (board, table, VIEWS_VERSION), and never overwrites a view the
// owner picked in Map afterwards.

const NOW = "2026-12-04T19:00:00.000Z";

function collection(withLimits: boolean, prompts = 3): TableCollection {
  const usage: TableRow = {
    key: "2026-12-01|testhost|claude_code|alpha|opus",
    values: {
      date: "2026-12-01",
      host: "testhost",
      tool: "claude_code",
      project: "alpha",
      model: "opus",
      requests: 5,
      input: 50,
      output: 100,
      cache_read: 0,
      cache_write: 0,
      unpriced_tokens: 0,
      cost_usd: 500,
      cost_logged_usd: null,
      cost_basis: "logged",
    },
  };
  const activity: TableRow = {
    key: "2026-12-01|testhost",
    values: { date: "2026-12-01", host: "testhost", prompts, requests: 5 },
  };
  const week: TableRow = {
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
      plan: null,
    },
  };
  return {
    host: "testhost",
    usage: { rows: [usage], refused: [] },
    activity: { rows: [activity], refused: [] },
    coveredUsage: new Set(["2026-12-01"]),
    coveredActivity: new Set(["2026-12-01"]),
    firstRequestDay: "2026-12-01",
    ...(withLimits
      ? { limits: { rows: [week], refused: [], unknownProducts: 0, covered: new Set(["2026-12-02"]) } }
      : {}),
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
  const store = openStore(join(mkdtempSync(join(tmpdir(), "meter-table-views-")), "m.db"));
  const sinkId = sinkIdFor(board);
  const run = (withLimits: boolean, dryRun = false, prompts = 3) =>
    runTables({
      client,
      boardId: board,
      sinkId,
      timezone: "UTC",
      collection: collection(withLimits, prompts),
      reader: store,
      store: dryRun ? null : store,
      allowShrink: false,
      now: NOW,
    });
  return { fake, board, server, store, sinkId, run };
}

test("views: the first run sets each table's chart view, exactly these objects", async () => {
  const h = setup();
  const report = await h.run(true);
  assert.equal(report.failure, null);
  assert.deepEqual(
    report.slots.map((s) => [s.slot, s.view]),
    [
      ["usage", "set"],
      ["activity", "set"],
      ["limits", "set"],
    ],
  );
  assert.deepEqual(h.server.byTitle("Usage by day").view, {
    kind: "line",
    x: { col: "date", bucket: "day" },
    series: [{ fn: "sum", col: "cost_usd" }],
  });
  assert.deepEqual(h.server.byTitle("Activity by day").view, {
    kind: "line",
    x: { col: "date", bucket: "day" },
    series: [{ fn: "sum", col: "prompts" }],
  });
  // a line orders by date (the newest 60 weeks); a bar would order the weeks by % used
  assert.deepEqual(h.server.byTitle("Plan limits by week").view, {
    kind: "line",
    x: { col: "week_end", bucket: "day" },
    series: [{ fn: "sum", col: "used_pct" }],
  });
});

test("views: the second run sends no update_dataset and reports no view", async () => {
  const h = setup();
  await h.run(true);
  const before = h.fake.calls("update_dataset").length;
  const second = await h.run(true);
  assert.equal(h.fake.calls("update_dataset").length, before);
  assert.deepEqual(
    second.slots.map((s) => s.view),
    [null, null, null],
  );
});

test("views: a view the owner changed in Map afterwards is never overwritten", async () => {
  const h = setup();
  await h.run(false);
  h.server.byTitle("Usage by day").view = { kind: "table" };
  await h.run(false);
  await h.run(false);
  assert.deepEqual(h.server.byTitle("Usage by day").view, { kind: "table" });
});

test("views: a record of an older views version sets the view once more", async () => {
  const h = setup();
  await h.run(false);
  h.server.byTitle("Usage by day").view = { kind: "table" };
  h.store.db.prepare("UPDATE sync_state SET payload_hash = '0' WHERE period_key = 'table:usage:view'").run();
  const report = await h.run(false);
  assert.deepEqual(
    report.slots.map((s) => s.view),
    ["set", null],
  );
  assert.equal(h.server.byTitle("Usage by day").view.kind, "line");
});

test("views: the record names the table and the version", async () => {
  const h = setup();
  await h.run(false);
  const row = readSyncRows(h.store, h.sinkId).get("table:usage:view");
  assert.equal(row?.remoteId, h.server.byTitle("Usage by day").id);
  assert.equal(row?.payloadHash, "1");
});

test("views: a table made anew (the old one is gone) gets its view again", async () => {
  const h = setup();
  await h.run(false);
  const old = h.server.byTitle("Activity by day");
  h.server.tables.delete(old.id);
  h.server.expireIdempotency(); // past Map's 5-minute create window: a create makes a new table
  // a new prompt makes a row to send, and the send finds the table gone
  const report = await h.run(false, false, 4);
  assert.equal(report.failure, null);
  assert.equal(report.slots.find((s) => s.slot === "activity")?.view, "set");
  assert.notEqual(h.server.byTitle("Activity by day").id, old.id);
  assert.equal(h.server.byTitle("Activity by day").view.kind, "line");
});

test("views: a dry run says it would set them and sends nothing", async () => {
  const h = setup();
  const report = await h.run(true, true);
  assert.deepEqual(
    report.slots.map((s) => s.view),
    ["would set", "would set", "would set"],
  );
  assert.equal(h.fake.calls("update_dataset").length, 0);
  assert.equal(h.fake.calls("create_dataset").length, 0);
});

test("views: a refused view is one warning, the publish does not fail, and the next run tries again", async () => {
  const h = setup();
  h.server.rejectViews.add("Activity by day");
  const first = await h.run(false);
  assert.equal(first.failure, null);
  const activity = first.slots.find((s) => s.slot === "activity");
  assert.equal(activity?.view, null);
  assert.equal(activity?.refusals.length, 0);
  assert.deepEqual(activity?.warnings, [
    'the chart view of "Activity by day" was not set (That view cannot be drawn for this table.); the next run tries again',
  ]);
  assert.equal(h.server.byTitle("Activity by day").rows.size, 1, "the rows are still written");
  h.server.rejectViews.clear();
  const second = await h.run(false);
  assert.equal(second.slots.find((s) => s.slot === "activity")?.view, "set");
});
