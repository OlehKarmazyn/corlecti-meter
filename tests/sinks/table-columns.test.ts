import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { printTables } from "../../src/cli/publish.js";
import { createClient } from "../../src/sinks/corlecti-map/client.js";
import { createDatasetsClient } from "../../src/sinks/corlecti-map/datasets.js";
import { sinkIdFor } from "../../src/sinks/corlecti-map/publish.js";
import { columnsHash, runTables } from "../../src/sinks/corlecti-map/table-publish.js";
import { openStore } from "../../src/store/index.js";
import { putSyncRow, readSyncRows } from "../../src/store/sync-state.js";
import { rebuiltKey, tableIdKey } from "../../src/store/table-ledger.js";
import type { TableCollection } from "../../src/tables/table-collect.js";
import { type ColumnSpec, sourceLabel, type TableRow } from "../../src/tables/tables.js";
import { FakeMap } from "./fake-map.js";
import { type ServedColumn, TableServer } from "./table-server.js";

// A live table that predates a trailing column is grown by the publisher (`addColumn`, the board owner's key). Every test
// here writes its own column lists inline: the real specs change in later cards and these tests must not move with them.

const NOW = "2026-12-04T19:00:00.000Z";

const USAGE_SPEC: ColumnSpec[] = [
  { id: "date", name: "Date", type: "date" },
  { id: "host", name: "Host", type: "text" },
  { id: "requests", name: "Requests", type: "integer" },
];
const ACTIVITY_SPEC: ColumnSpec[] = [
  { id: "date", name: "Date", type: "date" },
  { id: "host", name: "Host", type: "text" },
  { id: "prompts", name: "Prompts", type: "integer" },
  { id: "requests", name: "Requests", type: "integer" },
];
const SPECS = {
  usage: { title: "Usage by day", columns: USAGE_SPEC },
  activity: { title: "Activity by day", columns: ACTIVITY_SPEC },
};

const first = (columns: ServedColumn[], n: number): ServedColumn[] =>
  columns.slice(0, n).map((c) => ({ ...c }));

function collection(): TableCollection {
  const usage: TableRow = {
    key: "2026-12-01|testhost",
    values: { date: "2026-12-01", host: "testhost", requests: 5 },
  };
  const activity = (date: string): TableRow => ({
    key: `${date}|testhost`,
    values: { date, host: "testhost", prompts: 3, requests: 5 },
  });
  return {
    host: "testhost",
    usage: { rows: [usage], refused: [] },
    activity: { rows: [activity("2026-12-01"), activity("2026-12-02")], refused: [] },
    coveredUsage: new Set(["2026-12-01"]),
    coveredActivity: new Set(["2026-12-01", "2026-12-02"]),
    firstRequestDay: "2026-12-01",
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
  const store = openStore(join(mkdtempSync(join(tmpdir(), "meter-table-columns-")), "m.db"));
  const sinkId = sinkIdFor(board);
  const run = (dryRun = false) =>
    runTables({
      client,
      boardId: board,
      sinkId,
      timezone: "UTC",
      collection: collection(),
      reader: store,
      store: dryRun ? null : store,
      allowShrink: false,
      specs: SPECS,
      now: NOW,
    });
  /** the live "Activity by day" with the first three of its four columns and the two rows already in it */
  const seedActivity = (columns: ServedColumn[] = first(ACTIVITY_SPEC as ServedColumn[], 3)) =>
    server.seed(board, {
      title: "Activity by day",
      columns,
      source: sourceLabel("activity"),
      rows: new Map([
        ["2026-12-01|testhost", { date: "2026-12-01", host: "testhost", prompts: "3" }],
        ["2026-12-02|testhost", { date: "2026-12-02", host: "testhost", prompts: "3" }],
      ]),
    });
  const addColumnCalls = () => fake.calls("update_dataset").filter((c) => c.args.addColumn !== undefined);
  return { fake, board, server, store, sinkId, run, seedActivity, addColumnCalls };
}

function printed(report: Awaited<ReturnType<typeof runTables>>, dryRun: boolean): string {
  let out = "";
  printTables({ out: (t) => (out += t), err: () => {}, env: {} }, report, dryRun);
  return out;
}

test("a labelled table with the first 3 of 4 columns is grown by one addColumn, then its rows are written", async () => {
  const h = setup();
  const table = h.seedActivity();
  const report = await h.run();
  assert.equal(report.failure, null);
  assert.equal(h.addColumnCalls().length, 1);
  assert.deepEqual(h.addColumnCalls()[0]?.args.addColumn, {
    id: "requests",
    name: "Requests",
    type: "integer",
  });
  assert.deepEqual(
    table.columns.map((c) => c.id),
    ["date", "host", "prompts", "requests"],
  );
  assert.equal(table.rows.size, 2);
  assert.equal(table.rows.get("2026-12-01|testhost")?.requests, "5");
  assert.match(printed(report, false), /^added column requests to Activity by day$/m);
});

test("a known table id without a columns record is listed once and grown; the next run sends no list and no addColumn", async () => {
  const h = setup();
  const table = h.seedActivity();
  putSyncRow(h.store, h.sinkId, tableIdKey("activity"), { remoteId: table.id, payloadHash: null }, NOW);
  putSyncRow(h.store, h.sinkId, rebuiltKey("activity"), { remoteId: null, payloadHash: null }, NOW);
  await h.run();
  assert.equal(h.fake.calls("list_datasets").length, 1);
  assert.equal(h.addColumnCalls().length, 1);
  assert.equal(readSyncRows(h.store, h.sinkId).get("table:activity:columns")?.remoteId, table.id);
  await h.run();
  assert.equal(h.fake.calls("list_datasets").length, 1);
  assert.equal(h.addColumnCalls().length, 1);
});

test("--dry-run on a prefix table writes nothing, says it would add the column and counts every row as changed", async () => {
  const h = setup();
  const table = h.seedActivity();
  const report = await h.run(true);
  for (const tool of ["create_dataset", "upsert_rows", "delete_rows"]) {
    assert.equal(h.fake.calls(tool).length, 0, tool);
  }
  assert.equal(h.fake.calls("update_dataset").length, 0);
  assert.equal(table.columns.length, 3);
  const out = printed(report, true);
  assert.match(out, /^would add column requests to Activity by day$/m);
  assert.match(
    out,
    /^Activity by day \(dry run\): rows added 0, changed 2, unchanged 0, deleted 0, refused 0$/m,
  );
});

test("a table whose columns are not a prefix (one retyped) gets no addColumn; the other table is still published", async () => {
  const h = setup();
  const columns = first(ACTIVITY_SPEC as ServedColumn[], 3);
  (columns[2] as ServedColumn).type = "text";
  const table = h.seedActivity(columns);
  const report = await h.run();
  assert.equal(h.addColumnCalls().length, 0);
  assert.equal(table.rows.size, 2);
  const slot = report.slots.find((s) => s.slot === "activity");
  assert.equal(slot?.stopped, true);
  assert.match(slot?.refusals[0]?.reason ?? "", /left alone/);
  assert.equal(h.server.byTitle("Usage by day").rows.size, 1);
});

test("an editor's key (forbidden_role) leaves the table alone with a line naming the board owner; nothing is upserted to it", async () => {
  const h = setup();
  const table = h.seedActivity();
  h.server.forbidAddColumn = true;
  const report = await h.run();
  const slot = report.slots.find((s) => s.slot === "activity");
  assert.equal(slot?.stopped, true);
  assert.match(
    slot?.refusals[0]?.reason ?? "",
    /the table lacks the column\(s\) requests; adding a column is the board owner's key's; it is left alone/,
  );
  assert.equal(h.fake.calls("upsert_rows").filter((c) => c.args.datasetId === table.id).length, 0);
  assert.equal(table.columns.length, 3);
});

test("a lost addColumn reply costs one list_datasets, the run continues and the column is not added twice", async () => {
  const h = setup();
  const table = h.seedActivity();
  h.server.dropAddReply = true;
  const report = await h.run();
  assert.equal(report.failure, null);
  assert.equal(h.fake.calls("list_datasets").length, 2);
  assert.equal(h.addColumnCalls().length, 1);
  assert.equal(table.columns.length, 4);
  assert.equal(table.rows.size, 2);
  assert.equal(report.slots.find((s) => s.slot === "activity")?.stopped, false);
});

test("a table created by this run is recorded: the next run does not list the board", async () => {
  const h = setup();
  await h.run();
  assert.equal(h.fake.calls("list_datasets").length, 1);
  await h.run();
  assert.equal(h.fake.calls("list_datasets").length, 1);
  assert.equal(h.fake.calls("create_dataset").length, 2);
});

test("columnsHash is the first 12 hex chars of sha256 of the [id, type] pairs", () => {
  const columns: ColumnSpec[] = [
    { id: "date", name: "Date", type: "date" },
    { id: "host", name: "Host", type: "text" },
  ];
  assert.equal(columnsHash(columns), "79bf4a334213");
});
