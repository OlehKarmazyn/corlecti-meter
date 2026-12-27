import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "../../src/sinks/corlecti-map/client.js";
import { runMapInit } from "../../src/sinks/corlecti-map/init.js";
import { slotOf } from "../../src/sinks/corlecti-map/layout.js";
import { createMapSink } from "../../src/sinks/corlecti-map/publish.js";
import type { SinkPeriod, SyncRow, SyncState } from "../../src/sinks/types.js";
import { FakeMap } from "./fake-map.js";
import { period } from "./fixtures.js";

const URL_OK = "https://map.example.test/api/mcp";
const real = { dryRun: false, force: false };

function memoryState(): SyncState {
  const rows = new Map<string, SyncRow>();
  return {
    get: (key) => rows.get(key) ?? null,
    put: (key, value) => {
      rows.set(key, { ...value });
    },
    drop: (key) => {
      rows.delete(key);
    },
  };
}

const today = (requests?: number): SinkPeriod => ({
  key: "today",
  object: period({
    kind: "today",
    period: "2026-10-09",
    ...(requests === undefined ? {} : { totals: { ...period().totals, requests } }),
  }),
});
const last7: SinkPeriod = { key: "last7", object: period({ kind: "last7", period: "2026-10-03" }) };
const last30: SinkPeriod = { key: "last30", object: period({ kind: "last30", period: "2026-09-10" }) };

/** title -> size of every apply_map node the fake saw */
function createdSizes(fake: FakeMap): Record<string, unknown> {
  const sizes: Record<string, unknown> = {};
  for (const call of fake.calls("apply_map")) {
    const nodes = (call.args.document as { nodes: { title: string; size: unknown }[] }).nodes;
    for (const node of nodes) sizes[node.title] = node.size;
  }
  return sizes;
}

test("each slot carries the width the owner gave its block", () => {
  assert.equal(slotOf("root").width, 400);
  assert.equal(slotOf("summary").width, 300);
  assert.equal(slotOf("today").width, 820);
  assert.equal(slotOf("last7").width, 820);
  assert.equal(slotOf("last30").width, 820);
  assert.equal(slotOf("howto").width, 520);
  assert.equal(slotOf("pricing").width, 760);
  assert.equal(slotOf("usage").width, 300);
  assert.equal(slotOf("activity").width, 520);
  assert.equal(slotOf("month:2026-10").width, 820);
});

test("map init creates each of the nine blocks at its slot width", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const client = createClient({ url: URL_OK, key: fake.key, allowedBoards: [boardId], fetch: fake.fetch });
  await runMapInit({ client, boardName: null, parent: null, boardId, dryRun: false });
  assert.deepEqual(createdSizes(fake), {
    "AI Usage — Corlecti Meter": { width: 400, height: 340 },
    Summary: { width: 300, height: 340 },
    Today: { width: 820, height: 340 },
    "Last 7 days": { width: 820, height: 340 },
    "Last 30 days": { width: 820, height: 340 },
    "How agents read this map": { width: 520, height: 340 },
    "Pricing & basis": { width: 760, height: 340 },
    Usage: { width: 300, height: 340 },
    Activity: { width: 520, height: 340 },
  });
});

test("the sink's init on an empty board (publish's create path) creates each of the nine blocks at its slot width", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const client = createClient({ url: URL_OK, key: fake.key, allowedBoards: [boardId], fetch: fake.fetch });
  const sink = createMapSink({ client, boardId, state: memoryState(), projects: "all" });
  await sink.init(real);
  assert.equal(fake.calls("apply_map").length, 9);
  assert.deepEqual(createdSizes(fake), {
    "AI Usage — Corlecti Meter": { width: 400, height: 340 },
    Summary: { width: 300, height: 340 },
    Today: { width: 820, height: 340 },
    "Last 7 days": { width: 820, height: 340 },
    "Last 30 days": { width: 820, height: 340 },
    "How agents read this map": { width: 520, height: 340 },
    "Pricing & basis": { width: 760, height: 340 },
    Usage: { width: 300, height: 340 },
    Activity: { width: 520, height: 340 },
  });
});

test("an update_blocks patch never carries a width, a height or a maxHeight", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const client = createClient({ url: URL_OK, key: fake.key, allowedBoards: [boardId], fetch: fake.fetch });
  const sink = createMapSink({ client, boardId, state: memoryState(), projects: "all" });
  await sink.init(real);
  await sink.publish([today(), last7, last30], real);
  await sink.publish([today(99), last7, last30], real);
  const updates = fake.calls("update_blocks");
  assert.ok(updates.length > 0, "positive control: an update was sent");
  for (const call of updates) {
    for (const item of call.args.items as Record<string, unknown>[]) {
      const patch = (item.patch ?? item) as Record<string, unknown>;
      assert.deepEqual(Object.keys(patch).sort(), ["content", "metaDescription", "title"]);
      for (const key of ["width", "height", "maxHeight"]) assert.equal(key in item, false, key);
    }
  }
});
