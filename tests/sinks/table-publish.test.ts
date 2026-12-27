import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createClient } from "../../src/sinks/corlecti-map/client.js";
import { createDatasetsClient } from "../../src/sinks/corlecti-map/datasets.js";
import { sinkIdFor } from "../../src/sinks/corlecti-map/publish.js";
import { runTables } from "../../src/sinks/corlecti-map/table-publish.js";
import type { TablesReport } from "../../src/sinks/types.js";
import { openStore } from "../../src/store/index.js";
import { TABLES_V1, TABLES_V2, TABLES_V3 } from "../../src/store/schema.js";
import { openReader, type Reader } from "../../src/store/sources.js";
import { readSyncRows } from "../../src/store/sync-state.js";
import { readLedger } from "../../src/store/table-ledger.js";
import type { TableCollection } from "../../src/tables/table-collect.js";
import { type Cell, type TableRow, USAGE_COLUMNS } from "../../src/tables/tables.js";
import { FakeMap } from "./fake-map.js";
import { type ServedColumn, TableServer } from "./table-server.js";

const NOW = "2026-10-23T09:00:00.000Z";
const NO_TABLE = "No such data table on this map.";
const D1 = "2026-10-01";

function usage(date: string, project: string, requests: number, over: Record<string, Cell> = {}): TableRow {
  return {
    key: `${date}|testhost|claude_code|${project}|opus`,
    values: {
      date,
      host: "testhost",
      tool: "claude_code",
      project,
      model: "opus",
      requests,
      input: requests * 10,
      output: requests * 20,
      cache_read: 0,
      cache_write: 0,
      unpriced_tokens: 0,
      cost_usd: requests * 100,
      cost_logged_usd: null,
      cost_basis: "logged",
      ...over,
    },
  };
}

function activity(date: string, prompts: number, requests: number | null): TableRow {
  return { key: `${date}|testhost`, values: { date, host: "testhost", prompts, requests } };
}

function collection(
  usageRows: TableRow[],
  activityRows: TableRow[] = [],
  refusedUsage: { date: string; reason: string }[] = [],
): TableCollection {
  const days = new Set([D1, "2026-10-02", "2026-10-03"]);
  return {
    host: "testhost",
    usage: {
      rows: usageRows,
      refused: refusedUsage.map((r) => ({ ...r, project: "", model: "" })),
    },
    activity: { rows: activityRows, refused: [] },
    coveredUsage: days,
    coveredActivity: days,
    firstRequestDay: D1,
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
  const dir = mkdtempSync(join(tmpdir(), "meter-tables-"));
  const store = openStore(join(dir, "m.db"));
  const sinkId = sinkIdFor(board);
  const run = (
    c: TableCollection,
    o: { dryRun?: boolean; allowShrink?: boolean; reader?: Reader } = {},
  ): Promise<TablesReport> =>
    runTables({
      client,
      boardId: board,
      sinkId,
      timezone: "UTC",
      collection: c,
      reader: o.reader ?? store,
      store: o.dryRun === true ? null : store,
      allowShrink: o.allowShrink === true,
      now: NOW,
    });
  const ledger = (slot: "usage" | "activity") => readLedger(store, sinkId, slot);
  const syncKeys = () => [...readSyncRows(store, sinkId).keys()].sort();
  return { fake, board, server, store, sinkId, run, ledger, syncKeys, dir };
}

/** the table-side calls that are not `upsert_rows` (the call budget counts them) */
function counted(fake: FakeMap): number {
  return [
    "create_dataset",
    "list_datasets",
    "describe_dataset",
    "query_dataset",
    "delete_rows",
    "update_dataset",
  ]
    .map((tool) => fake.calls(tool).length)
    .reduce((a, b) => a + b, 0);
}

const usageSpec = (): ServedColumn[] => USAGE_COLUMNS.map((c) => ({ ...c }));
const stored = (row: TableRow): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(row.values).map(([id, v]) => [id, typeof v === "number" ? String(v) : v]),
  );

// ---------------------------------------------------------------- create, adoption

test("an absent table is created once per slot with the pinned key, positions, source and zone, then filled", async () => {
  const h = setup();
  const report = await h.run(collection([usage(D1, "alpha", 5)], [activity(D1, 3, 5)]));
  assert.equal(report.failure, null);
  const creates = h.fake.calls("create_dataset");
  assert.equal(creates.length, 2);
  const [first, second] = creates;
  const key = (slot: string) => createHash("sha256").update(`${h.board}${slot}1`).digest("hex");
  assert.equal(first?.idempotencyKey, key("usage"));
  assert.equal(second?.idempotencyKey, key("activity"));
  assert.deepEqual(
    [
      first?.args.title,
      first?.args.source,
      first?.args.timezone,
      first?.args.positionX,
      first?.args.positionY,
    ],
    ["Usage by day", "corlecti-meter:usage@1", "UTC", 0, 1200],
  );
  assert.deepEqual(
    [second?.args.title, second?.args.source, second?.args.positionX, second?.args.positionY],
    ["Activity by day", "corlecti-meter:activity@1", 800, 1200],
  );
  assert.deepEqual(first?.args.columns, USAGE_COLUMNS);
  assert.equal(h.fake.calls("query_dataset").length, 0, "a table created in this run is not read back");
  assert.equal(h.server.byTitle("Usage by day").rows.size, 1);
  assert.deepEqual(
    report.slots.map((s) => [s.added, s.changed, s.unchanged, s.deleted]),
    [
      [1, 0, 0, 0],
      [1, 0, 0, 0],
    ],
  );
  assert.equal(
    h.syncKeys().filter((k) => k.startsWith("table:")).length,
    8,
    "two ids, two rebuilt markers, two set views and two column records",
  );
  assert.equal(
    readSyncRows(h.store, h.sinkId).get("table:usage")?.remoteId,
    h.server.byTitle("Usage by day").id,
  );
  assert.deepEqual([...h.ledger("usage").keys()], [usage(D1, "alpha", 5).key]);
});

test("a table with the label and the columns is adopted: no create for that slot, the key is not on the wire", async () => {
  const h = setup();
  const seeded = h.server.seed(h.board, {
    title: "Whatever",
    columns: usageSpec(),
    source: "corlecti-meter:usage@1",
  });
  const report = await h.run(collection([usage(D1, "alpha", 5)], [activity(D1, 3, 5)]));
  assert.equal(report.failure, null);
  assert.deepEqual(
    h.fake.calls("create_dataset").map((c) => c.args.title),
    ["Activity by day"],
  );
  assert.equal(seeded.rows.size, 1);
  assert.equal(readSyncRows(h.store, h.sinkId).get("table:usage")?.remoteId, seeded.id);
  assert.ok(h.fake.wire.every((c) => !c.bodyText.includes(h.fake.key)));
});

test("two matching tables: the attached one is taken and a warning names both ids", async () => {
  const h = setup();
  const detached = h.server.seed(h.board, {
    title: "Usage by day",
    columns: usageSpec(),
    source: "corlecti-meter:usage@1",
    attached: false,
  });
  const attached = h.server.seed(h.board, {
    title: "Usage by day (2)",
    columns: usageSpec(),
    source: "corlecti-meter:usage@1",
  });
  const report = await h.run(collection([usage(D1, "alpha", 5)]));
  assert.equal(readSyncRows(h.store, h.sinkId).get("table:usage")?.remoteId, attached.id);
  const warnings = report.slots[0]?.warnings.join("\n") ?? "";
  assert.ok(warnings.includes(detached.id) && warnings.includes(attached.id));
});

test("two attached matches: the first listed", async () => {
  const h = setup();
  const one = h.server.seed(h.board, { title: "A", columns: usageSpec(), source: "corlecti-meter:usage@1" });
  h.server.seed(h.board, { title: "B", columns: usageSpec(), source: "corlecti-meter:usage@1" });
  await h.run(collection([usage(D1, "alpha", 5)]));
  assert.equal(readSyncRows(h.store, h.sinkId).get("table:usage")?.remoteId, one.id);
});

test("a table that is detached warns, naming the table and the Data tables menu", async () => {
  const h = setup();
  const lone = h.server.seed(h.board, {
    title: "Usage by day",
    columns: usageSpec(),
    source: "corlecti-meter:usage@1",
    attached: false,
  });
  const report = await h.run(collection([usage(D1, "alpha", 5)]));
  const warning = report.slots[0]?.warnings.join("\n") ?? "";
  assert.ok(warning.includes(lone.id) && warning.includes("Data tables"));
});

test("a label match with other columns is neither adopted nor replaced: that slot stops with a refusal, the other runs", async () => {
  const h = setup();
  const odd = h.server.seed(h.board, {
    title: "Usage by day",
    columns: [{ id: "date", name: "Date", type: "text" }],
    source: "corlecti-meter:usage@1",
  });
  const report = await h.run(collection([usage(D1, "alpha", 5)], [activity(D1, 3, 5)]));
  assert.equal(report.slots[0]?.stopped, true);
  assert.ok((report.slots[0]?.refusals.length ?? 0) > 0);
  assert.deepEqual(
    h.fake.calls("create_dataset").map((c) => c.args.title),
    ["Activity by day"],
  );
  assert.equal(odd.rows.size, 0);
  assert.equal(report.slots[1]?.added, 1);
});

test("with the ids known locally a later run asks the board nothing", async () => {
  const h = setup();
  await h.run(collection([usage(D1, "alpha", 5)], [activity(D1, 3, 5)]));
  const before = h.fake.wire.length;
  await h.run(collection([usage(D1, "alpha", 5)], [activity(D1, 3, 5)]));
  assert.equal(h.fake.wire.length, before);
});

// ---------------------------------------------------------------- crash convergence

test("a lost upsert reply: the ledger stays empty and the identical batch is sent again and changes nothing", async () => {
  const h = setup();
  for (let i = 0; i < 5; i++) h.fake.loseResponse("upsert_rows");
  const first = await h.run(collection([usage(D1, "alpha", 5)]));
  assert.equal(first.failure?.exit, 1);
  assert.equal(first.failure?.outcome, "failed");
  assert.match(first.failure?.text ?? "", /^tables Usage by day: /);
  assert.equal(h.ledger("usage").size, 0);
  assert.equal(h.server.byTitle("Usage by day").rows.size, 1, "the write did land");
  const sent = h.fake.calls("upsert_rows").map((c) => JSON.stringify(c.args));
  const second = await h.run(collection([usage(D1, "alpha", 5)]));
  assert.equal(second.failure, null);
  const resent = h.fake.calls("upsert_rows").map((c) => JSON.stringify(c.args));
  assert.equal(
    resent[5],
    sent[0],
    "the same rows are sent again (the 6th upsert is the first of the second run)",
  );
  assert.equal(h.ledger("usage").size, 1);
  assert.equal(h.server.byTitle("Usage by day").rows.size, 1);
});

test("a lost delete reply: the upsert is ledgered at once, the next run deletes the old key", async () => {
  const h = setup();
  await h.run(collection([usage(D1, "alpha", 5)]));
  for (let i = 0; i < 5; i++) h.fake.loseResponse("delete_rows");
  const renamed = collection([usage(D1, "renamed", 5)]);
  const crashed = await h.run(renamed);
  assert.equal(crashed.failure?.exit, 1);
  assert.deepEqual(
    [...h.ledger("usage").keys()].sort(),
    [usage(D1, "alpha", 5).key, usage(D1, "renamed", 5).key].sort(),
    "the new key is in the ledger, the old one still waits for its delete",
  );
  const again = await h.run(renamed);
  assert.equal(again.failure, null);
  assert.deepEqual([...h.ledger("usage").keys()], [usage(D1, "renamed", 5).key]);
  assert.deepEqual([...h.server.byTitle("Usage by day").rows.keys()], [usage(D1, "renamed", 5).key]);
});

test("alpha -> bravo with the delete lost -> charlie converges to exactly charlie's rows", async () => {
  const h = setup();
  await h.run(collection([usage(D1, "alpha", 5)]));
  for (let i = 0; i < 5; i++) h.fake.loseResponse("delete_rows");
  await h.run(collection([usage(D1, "bravo", 5)]));
  const third = await h.run(collection([usage(D1, "charlie", 5)]));
  assert.equal(third.failure, null);
  assert.deepEqual(third.slots[0]?.refusals, []);
  assert.deepEqual([...h.server.byTitle("Usage by day").rows.keys()], [usage(D1, "charlie", 5).key]);
  assert.deepEqual([...h.ledger("usage").keys()], [usage(D1, "charlie", 5).key]);
});

test("alpha -> bravo with the delete lost -> alpha again leaves no orphan bravo", async () => {
  const h = setup();
  await h.run(collection([usage(D1, "alpha", 5)]));
  for (let i = 0; i < 5; i++) h.fake.loseResponse("delete_rows");
  await h.run(collection([usage(D1, "bravo", 5)]));
  const back = await h.run(collection([usage(D1, "alpha", 5)]));
  assert.equal(back.failure, null);
  assert.deepEqual([...h.server.byTitle("Usage by day").rows.keys()], [usage(D1, "alpha", 5).key]);
});

test("a zone change without the flag sends nothing: the table total stays, with the flag it is re-keyed", async () => {
  const h = setup();
  await h.run(collection([usage(D1, "alpha", 10)]));
  const total = () =>
    [...h.server.byTitle("Usage by day").rows.values()].reduce((a, r) => a + Number(r.requests), 0);
  const moved = collection([usage(D1, "alpha", 6), usage("2026-10-02", "alpha", 4)]);
  const refused = await h.run(moved);
  assert.ok((refused.slots[0]?.refusals.length ?? 0) > 0);
  assert.ok(refused.slots[0]?.refusals[0]?.reason.includes("meter publish --allow-shrink"));
  assert.equal(total(), 10);
  const allowed = await h.run(moved, { allowShrink: true });
  assert.equal(allowed.failure, null);
  assert.equal(total(), 10);
  assert.equal(h.server.byTitle("Usage by day").rows.size, 2);
});

test("a fresh store that knows less keeps the old keys: conservation still bites after the ledger rework", async () => {
  const h = setup();
  const table = h.server.seed(h.board, {
    title: "Usage by day",
    columns: usageSpec(),
    source: "corlecti-meter:usage@1",
  });
  table.rows.set(usage(D1, "alpha", 10).key, stored(usage(D1, "alpha", 10)));
  await h.run(collection([usage(D1, "alpha", 10)])); // rebuild: the ledger now holds alpha
  const lower = await h.run(collection([usage(D1, "renamed", 4)]));
  assert.ok((lower.slots[0]?.refusals.length ?? 0) > 0);
  assert.equal(table.rows.has(usage(D1, "alpha", 10).key), true);
  assert.equal(table.rows.has(usage(D1, "renamed", 4).key), false);
});

test("a table deleted inside Map's 5-minute create window: the step fails with exit 1, the next run after the window recreates", async () => {
  const h = setup();
  await h.run(collection([usage(D1, "alpha", 5)]));
  h.server.tables.clear(); // the owner deleted it; the create key is still remembered by the server
  const inside = await h.run(collection([usage(D1, "alpha", 6)]));
  assert.equal(inside.failure?.exit, 1);
  assert.match(inside.failure?.text ?? "", /No such data table/);
  h.server.expireIdempotency();
  const after = await h.run(collection([usage(D1, "alpha", 6)]));
  assert.equal(after.failure, null);
  assert.equal(h.server.byTitle("Usage by day").rows.size, 1);
});

test("a lost create reply: the next run adopts the table that was made, there is never a second", async () => {
  const h = setup();
  for (let i = 0; i < 5; i++) h.fake.loseResponse("create_dataset");
  const first = await h.run(collection([usage(D1, "alpha", 5)]));
  assert.equal(first.failure?.exit, 1);
  assert.equal(h.server.tables.size, 1);
  const second = await h.run(collection([usage(D1, "alpha", 5)]));
  assert.equal(second.failure, null);
  assert.equal([...h.server.tables.values()].filter((t) => t.title === "Usage by day").length, 1);
  assert.equal(
    readSyncRows(h.store, h.sinkId).get("table:usage")?.remoteId,
    h.server.byTitle("Usage by day").id,
  );
});

test("a failure in the second chunk of a batch writes no ledger row; the next run sends all again", async () => {
  const h = setup();
  const rows = Array.from({ length: 501 }, (_, i) => usage(D1, `p${String(i).padStart(3, "0")}`, 1));
  h.fake.loseResponse("upsert_rows", 1);
  for (let i = 0; i < 4; i++) h.fake.loseResponse("upsert_rows");
  const first = await h.run(collection(rows));
  assert.equal(first.failure?.exit, 1);
  assert.equal(h.ledger("usage").size, 0);
  const second = await h.run(collection(rows));
  assert.equal(second.failure, null);
  assert.equal(h.ledger("usage").size, 501);
  assert.equal(h.server.byTitle("Usage by day").rows.size, 501);
});

// ---------------------------------------------------------------- rebuild and host safety

test("a fresh store rebuilds from the table: host filter, pages until the cursor is null, other hosts never ledgered", async () => {
  const h = setup();
  h.server.pageSize = 2;
  const mine = ["a", "b", "c", "d", "e"].map((p) => usage(D1, p, 5));
  const theirs = usage(D1, "z", 9, { host: "other-mac" });
  const table = h.server.seed(h.board, {
    title: "Usage by day",
    columns: usageSpec(),
    source: "corlecti-meter:usage@1",
  });
  for (const row of [...mine, theirs]) table.rows.set(row.key, stored(row));
  const report = await h.run(collection([...mine, usage(D1, "f", 5)]));
  assert.equal(report.failure, null);
  const queries = h.fake.calls("query_dataset");
  assert.equal(queries.length, 3);
  const queryOf = (n: number) =>
    (queries[n] as NonNullable<(typeof queries)[number]>).args.query as {
      where?: unknown;
      cursor?: string;
    };
  assert.deepEqual(queryOf(0).where, { col: "host", op: "eq", value: "testhost" });
  assert.equal(queryOf(1).cursor, "2");
  assert.equal(h.fake.calls("delete_rows").length, 0);
  assert.equal(table.rows.has(theirs.key), true, "another host's row is untouched");
  assert.equal(h.ledger("usage").has(theirs.key), false);
  assert.equal(h.ledger("usage").size, 6);
  assert.equal(report.slots[0]?.added, 1, "only the new row was sent");
  assert.equal(report.slots[0]?.unchanged, 5);
});

test("the rebuilding run deletes nothing and sends nothing for a date with a stale key; the next run does both", async () => {
  const h = setup();
  const table = h.server.seed(h.board, {
    title: "Usage by day",
    columns: usageSpec(),
    source: "corlecti-meter:usage@1",
  });
  table.rows.set(usage(D1, "old", 5).key, stored(usage(D1, "old", 5)));
  const renamed = collection([usage(D1, "new", 5)]);
  const rebuilding = await h.run(renamed);
  assert.equal(rebuilding.failure, null);
  assert.equal(h.fake.calls("delete_rows").length, 0);
  assert.equal(h.fake.calls("upsert_rows").length, 0, "nothing sent for the deferred date");
  assert.deepEqual([...table.rows.keys()], [usage(D1, "old", 5).key]);
  const next = await h.run(renamed);
  assert.equal(next.failure, null);
  assert.deepEqual([...table.rows.keys()], [usage(D1, "new", 5).key]);
  assert.deepEqual([...h.ledger("usage").keys()], [usage(D1, "new", 5).key]);
});

test("a fresh store that knows fewer requests than the table refuses to lower the row", async () => {
  const h = setup();
  const table = h.server.seed(h.board, {
    title: "Usage by day",
    columns: usageSpec(),
    source: "corlecti-meter:usage@1",
  });
  table.rows.set(usage(D1, "alpha", 10).key, stored(usage(D1, "alpha", 10)));
  const report = await h.run(collection([usage(D1, "alpha", 4)]));
  assert.equal(report.slots[0]?.refusals.length, 1);
  assert.equal(report.slots[0]?.refusals[0]?.date, D1);
  assert.ok(report.slots[0]?.refusals[0]?.reason.includes("meter publish --allow-shrink"));
  assert.equal(table.rows.get(usage(D1, "alpha", 4).key)?.requests, "10");
  assert.equal(h.fake.calls("upsert_rows").length, 0);
});

test("a rebuilt table of zero rows is not rebuilt again", async () => {
  const h = setup();
  h.server.seed(h.board, { title: "Usage by day", columns: usageSpec(), source: "corlecti-meter:usage@1" });
  await h.run(collection([]));
  assert.equal(h.fake.calls("query_dataset").length, 1);
  const before = counted(h.fake);
  await h.run(collection([]));
  assert.equal(counted(h.fake), before);
});

test("replay of the cells_truncated vector: a cut row is never sent, never becomes a key, and is re-sent as built", async () => {
  const h = setup();
  const vector = JSON.parse(
    readFileSync("tests/fixtures/map-datasets/v1/query_dataset.cells_truncated.json", "utf8"),
  ) as { expect: { json: { rows: unknown[][]; cellsTruncated: number } } };
  const longText = String(vector.expect.json.rows[0]?.[1]);
  assert.equal([...longText].length, 200);
  const cutKey = usage(D1, "cut", 5).key;
  h.server.seed(h.board, { title: "Usage by day", columns: usageSpec(), source: "corlecti-meter:usage@1" });
  h.fake.answer("query_dataset", {
    json: {
      contract: "map-datasets@1",
      columns: ["key", ...USAGE_COLUMNS.map((c) => c.id)],
      rows: [
        [
          cutKey,
          D1,
          "testhost",
          "claude_code",
          longText,
          "opus",
          "5",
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
      truncated: false,
      cursor: null,
      schemaVersion: "v1",
      cellsTruncated: vector.expect.json.cellsTruncated,
    },
  });
  const report = await h.run(collection([usage(D1, "cut", 5)]));
  assert.equal(report.failure, null);
  assert.deepEqual(report.slots[0]?.added, 0);
  assert.equal(report.slots[0]?.changed, 1, "the cut row's hash cannot match: the produced row goes out");
  const bodies = h.fake.calls("upsert_rows").map((c) => c.bodyText);
  assert.ok(
    bodies.every((b) => !b.includes(longText)),
    "nothing read back is written back",
  );
  assert.deepEqual([...h.ledger("usage").keys()], [cutKey]);
});

test("a rebuild reply whose columns are not the spec's stops that slot with a refusal and writes nothing", async () => {
  const h = setup();
  const table = h.server.seed(h.board, {
    title: "Usage by day",
    columns: usageSpec(),
    source: "corlecti-meter:usage@1",
  });
  h.fake.answer("query_dataset", {
    json: {
      contract: "map-datasets@1",
      columns: ["key", "project"],
      rows: [],
      truncated: false,
      cursor: null,
      schemaVersion: "v1",
    },
  });
  const report = await h.run(collection([usage(D1, "alpha", 5)], [activity(D1, 3, 5)]));
  assert.equal(report.slots[0]?.stopped, true);
  assert.ok((report.slots[0]?.refusals.length ?? 0) > 0);
  assert.equal(table.rows.size, 0);
  assert.equal(h.ledger("usage").size, 0);
  assert.equal(report.slots[1]?.added, 1, "the other slot still runs");
});

// ---------------------------------------------------------------- dry run

test("a dry run on a board without tables creates, writes and records nothing, and says it would create", async () => {
  const h = setup();
  const report = await h.run(collection([usage(D1, "alpha", 5)], [activity(D1, 3, 5)]), { dryRun: true });
  for (const tool of ["create_dataset", "upsert_rows", "delete_rows", "update_dataset"]) {
    assert.equal(h.fake.calls(tool).length, 0, tool);
  }
  assert.equal(report.slots[0]?.wouldCreate, true);
  assert.deepEqual(report.slots[0]?.keys?.add, [usage(D1, "alpha", 5).key]);
  assert.equal(h.ledger("usage").size, 0);
  assert.deepEqual(h.syncKeys(), []);
  assert.equal(h.server.tables.size, 0);
});

test("a dry run against existing tables lists the keys of each verb and leaves ledger, marker and ids as they were", async () => {
  const h = setup();
  await h.run(collection([usage(D1, "alpha", 5), usage(D1, "beta", 5)]));
  const ledgerBefore = JSON.stringify([...h.ledger("usage")]);
  const syncBefore = JSON.stringify([...readSyncRows(h.store, h.sinkId)]);
  const writesBefore = ["upsert_rows", "delete_rows"].map((t) => h.fake.calls(t).length);
  const report = await h.run(collection([usage(D1, "alpha", 9), usage(D1, "gamma", 1)]), { dryRun: true });
  assert.deepEqual(report.slots[0]?.keys, {
    add: [usage(D1, "gamma", 1).key],
    change: [usage(D1, "alpha", 9).key],
    delete: [usage(D1, "beta", 5).key],
  });
  assert.deepEqual(
    ["upsert_rows", "delete_rows"].map((t) => h.fake.calls(t).length),
    writesBefore,
  );
  assert.equal(JSON.stringify([...h.ledger("usage")]), ledgerBefore);
  assert.equal(JSON.stringify([...readSyncRows(h.store, h.sinkId)]), syncBefore);
});

test("a dry run that must rebuild reads the table but records no ledger, no marker, no id", async () => {
  const h = setup();
  const table = h.server.seed(h.board, {
    title: "Usage by day",
    columns: usageSpec(),
    source: "corlecti-meter:usage@1",
  });
  table.rows.set(usage(D1, "alpha", 5).key, stored(usage(D1, "alpha", 5)));
  const report = await h.run(collection([usage(D1, "alpha", 5)]), { dryRun: true });
  assert.equal(h.fake.calls("query_dataset").length, 1);
  assert.equal(report.slots[0]?.unchanged, 1);
  assert.equal(h.ledger("usage").size, 0);
  assert.deepEqual(h.syncKeys(), []);
});

test("a dry run on a v3 store (no ledger table, read-only, no migration) reads an empty ledger", async () => {
  const h = setup();
  const path = join(h.dir, "v3.db");
  const db = new DatabaseSync(path);
  for (const statement of [...TABLES_V1, ...TABLES_V2, ...TABLES_V3]) db.exec(statement);
  db.exec("INSERT INTO meta (key, value) VALUES ('schema_version', '3')");
  db.close();
  const reader = openReader(path);
  assert.ok(reader);
  const report = await h.run(collection([usage(D1, "alpha", 5)]), { dryRun: true, reader });
  reader.close();
  assert.equal(report.failure, null);
  assert.equal(report.slots[0]?.wouldCreate, true);
  const after = new DatabaseSync(path, { readOnly: true });
  assert.equal(after.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value, "3");
  after.close();
});

// ---------------------------------------------------------------- the error map

test("a row the table rejects is a refusal naming its date, the run goes on, the row is not ledgered", async () => {
  const h = setup();
  h.server.rejectKeys.add(usage(D1, "bad", 1).key);
  const report = await h.run(collection([usage(D1, "good", 1), usage(D1, "bad", 1)]));
  assert.equal(report.failure, null);
  assert.equal(report.slots[0]?.refusals.length, 1);
  assert.equal(report.slots[0]?.refusals[0]?.date, D1);
  assert.deepEqual([...h.ledger("usage").keys()], [usage(D1, "good", 1).key]);
});

test("a rejected replacement keeps the old row: nothing is deleted on that date", async () => {
  const h = setup();
  await h.run(collection([usage(D1, "alpha", 5)]));
  h.server.rejectKeys.add(usage(D1, "renamed", 5).key);
  await h.run(collection([usage(D1, "renamed", 5)]));
  assert.equal(h.server.byTitle("Usage by day").rows.has(usage(D1, "alpha", 5).key), true);
  assert.equal(h.fake.calls("delete_rows").length, 0);
  assert.equal(h.ledger("usage").has(usage(D1, "alpha", 5).key), true);
});

test("rows the build refused (03) are lines too, and the table still gets the good rows", async () => {
  const h = setup();
  const report = await h.run(
    collection(
      [usage(D1, "good", 1)],
      [],
      [{ date: "2026-10-02", reason: "host holds a control character; set hostLabel" }],
    ),
  );
  assert.deepEqual(report.slots[0]?.refusals, [
    { date: "2026-10-02", reason: "host holds a control character; set hostLabel" },
  ]);
  assert.equal(report.slots[0]?.added, 1);
});

test("401 and 402 stop this target's table step with exit 2 (refused); the text is the client's", async () => {
  for (const status of [401, 402]) {
    const h = setup();
    h.fake.failWith("create_dataset", status);
    const report = await h.run(collection([usage(D1, "alpha", 5)], [activity(D1, 3, 5)]));
    assert.equal(report.failure?.exit, 2, String(status));
    assert.equal(report.failure?.outcome, "refused");
    assert.match(report.failure?.text ?? "", /^tables: /);
    assert.equal(h.fake.calls("create_dataset").length, 1, "the activity slot is not tried");
  }
});

test("a limit stops the step for both slots with the contract's sentence, exit 1, failed", async () => {
  const h = setup();
  await h.run(collection([usage(D1, "alpha", 5)], [activity(D1, 3, 5)]));
  h.fake.answer("upsert_rows", {
    isError: true,
    text: "This table is full: it holds 10000 of 10000 rows. Delete rows to make room.",
  });
  const report = await h.run(collection([usage(D1, "alpha", 6)], [activity(D1, 3, 6)]));
  assert.equal(report.failure?.exit, 1);
  assert.equal(report.failure?.outcome, "failed");
  assert.match(report.failure?.text ?? "", /^tables Usage by day: This table is full: /);
  assert.equal(report.slots.length, 1, "the activity slot is not tried");
});

test("not_found for the table: the id, marker and ledger go, the board is searched once and the table made again", async () => {
  const h = setup();
  await h.run(collection([usage(D1, "alpha", 5)]));
  const oldId = h.server.byTitle("Usage by day").id;
  h.server.tables.clear();
  h.server.expireIdempotency(); // the same create key inside the window would replay the dead table's reply
  const report = await h.run(collection([usage(D1, "alpha", 6)]));
  assert.equal(report.failure, null);
  const fresh = h.server.byTitle("Usage by day");
  assert.notEqual(fresh.id, oldId);
  assert.equal(readSyncRows(h.store, h.sinkId).get("table:usage")?.remoteId, fresh.id);
  assert.equal(fresh.rows.size, 1);
  assert.equal(h.ledger("usage").get(usage(D1, "alpha", 6).key)?.counts.requests, 6);
});

test("not_found twice in one step stops it", async () => {
  const h = setup();
  await h.run(collection([usage(D1, "alpha", 5)]));
  h.fake.answer("upsert_rows", { isError: true, text: NO_TABLE });
  h.fake.answer("upsert_rows", { isError: true, text: NO_TABLE });
  const report = await h.run(collection([usage(D1, "alpha", 6)]));
  assert.equal(report.failure?.exit, 1);
  assert.match(report.failure?.text ?? "", /^tables Usage by day: No such data table on this map\./);
});

test("a board that is not found stops the step and keeps the id and the ledger", async () => {
  const h = setup();
  await h.run(collection([usage(D1, "alpha", 5)]));
  const id = readSyncRows(h.store, h.sinkId).get("table:usage")?.remoteId;
  h.fake.answer("upsert_rows", { isError: true, text: `Board "${h.board}" not found` });
  const report = await h.run(collection([usage(D1, "alpha", 6)]));
  assert.equal(report.failure?.exit, 1);
  assert.equal(readSyncRows(h.store, h.sinkId).get("table:usage")?.remoteId, id);
  assert.equal(h.ledger("usage").size, 1);
});

// ---------------------------------------------------------------- the table side

test("a steady hour, an active hour with changed rows, 100 stale keys, each cost the counted calls", async () => {
  const h = setup();
  await h.run(collection([usage(D1, "alpha", 5)], [activity(D1, 3, 5)]));

  let before = counted(h.fake);
  await h.run(collection([usage(D1, "alpha", 5)], [activity(D1, 3, 5)]));
  assert.equal(counted(h.fake) - before, 0, "steady hour");

  before = counted(h.fake);
  const uploads = h.fake.calls("upsert_rows").length;
  await h.run(collection([usage(D1, "alpha", 7)], [activity(D1, 4, 7)]));
  assert.equal(counted(h.fake) - before, 0, "changed rows are upserts only");
  assert.equal(h.fake.calls("upsert_rows").length - uploads, 2);

  const hundred = (p: string) => [
    usage(D1, "alpha", 7),
    ...Array.from({ length: 100 }, (_, i) => usage("2026-10-02", `${p}${i}`, 1)),
  ];
  const act = [activity(D1, 4, 7)];
  await h.run(collection(hundred("p"), act));
  before = counted(h.fake);
  await h.run(collection(hundred("q"), act));
  assert.equal(counted(h.fake) - before, 1, "100 stale keys are one delete_rows");
  assert.equal(h.fake.calls("delete_rows").length, 1);
});

// ---------------------------------------------------------------- the guard on hours and sessions

function hoursRow(date: string, h09: number): TableRow {
  const values: Record<string, Cell> = { date, host: "testhost" };
  for (let h = 0; h < 24; h++) values[`h${String(h).padStart(2, "0")}`] = h === 9 ? h09 : 0;
  return { key: `${date}|testhost`, values };
}

test("an hours row never lowers a count: h09 5 then 2 is refused and the table keeps 5", async () => {
  const h = setup();
  const withHours = (n: number): TableCollection => ({
    ...collection([usage(D1, "alpha", 5)], [activity(D1, 3, 5)]),
    hours: { rows: [hoursRow(D1, n)], refused: [], covered: new Set([D1]) },
  });
  const first = await h.run(withHours(5));
  assert.equal(first.failure, null);
  const second = await h.run(withHours(2));
  const slot = second.slots.find((s) => s.slot === "hours");
  assert.equal(slot?.changed, 0);
  assert.equal(slot?.refusals.length, 1);
  assert.match(slot?.refusals[0]?.reason ?? "", /h09/);
  assert.equal(h.server.byTitle("Requests by hour").rows.get(`${D1}|testhost`)?.h09, "5");
});

test("a sessions count never lowers: 3 then 1 is refused and the table keeps 3", async () => {
  const h = setup();
  const withSessions = (n: number): TableCollection =>
    collection(
      [usage(D1, "alpha", 5)],
      [{ ...activity(D1, 3, 5), values: { ...activity(D1, 3, 5).values, sessions: n } }],
    );
  const first = await h.run(withSessions(3));
  assert.equal(first.failure, null);
  const second = await h.run(withSessions(1));
  const slot = second.slots.find((s) => s.slot === "activity");
  assert.equal(slot?.changed, 0);
  assert.equal(slot?.refusals.length, 1);
  assert.match(slot?.refusals[0]?.reason ?? "", /sessions/);
  assert.equal(h.server.byTitle("Activity by day").rows.get(`${D1}|testhost`)?.sessions, "3");
});

test("a sessions cell held as null is raised to 0 without a refusal", async () => {
  const h = setup();
  const withSessions = (n: number | null): TableCollection =>
    collection(
      [usage(D1, "alpha", 5)],
      [{ ...activity(D1, 3, 5), values: { ...activity(D1, 3, 5).values, sessions: n } }],
    );
  const first = await h.run(withSessions(null));
  assert.equal(first.failure, null);
  const second = await h.run(withSessions(0));
  const slot = second.slots.find((s) => s.slot === "activity");
  assert.equal(slot?.refusals.length, 0);
  assert.equal(h.server.byTitle("Activity by day").rows.get(`${D1}|testhost`)?.sessions, "0");
});
