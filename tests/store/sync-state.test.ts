import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore, setMeta } from "../../src/store/index.js";
import { readLastPublishAt } from "../../src/store/rollup.js";
import {
  clearRepublishPending,
  dropSyncRow,
  putSyncRow,
  readRepublishPending,
  readSyncRows,
} from "../../src/store/sync-state.js";

function tempStore() {
  return openStore(join(mkdtempSync(join(tmpdir(), "meter-sync-state-")), "m.db"));
}

test("sync state: a row is stored per sink and period key and read back", () => {
  const store = tempStore();
  putSyncRow(
    store,
    "corlecti-map:A",
    "month:2026-10",
    { remoteId: "blk-1", payloadHash: "h1" },
    "2026-10-09T12:00:00.000Z",
  );
  const rows = readSyncRows(store, "corlecti-map:A");
  assert.deepEqual(
    { ...rows.get("month:2026-10") },
    {
      remoteId: "blk-1",
      payloadHash: "h1",
      syncedAt: "2026-10-09T12:00:00.000Z",
    },
  );
  store.close();
});

test("sync state: putting the same key again replaces the row", () => {
  const store = tempStore();
  putSyncRow(
    store,
    "corlecti-map:A",
    "today",
    { remoteId: "blk-1", payloadHash: "h1" },
    "2026-10-09T12:00:00.000Z",
  );
  putSyncRow(
    store,
    "corlecti-map:A",
    "today",
    { remoteId: "blk-1", payloadHash: "h2" },
    "2026-10-09T13:00:00.000Z",
  );
  const rows = readSyncRows(store, "corlecti-map:A");
  assert.equal(rows.size, 1);
  assert.equal(rows.get("today")?.payloadHash, "h2");
  assert.equal(rows.get("today")?.syncedAt, "2026-10-09T13:00:00.000Z");
  store.close();
});

test("sync state: another board's rows are invisible and never reused", () => {
  const store = tempStore();
  putSyncRow(
    store,
    "corlecti-map:A",
    "month:2026-10",
    { remoteId: "blk-on-A", payloadHash: "h1" },
    "2026-10-09T12:00:00.000Z",
  );
  assert.equal(readSyncRows(store, "corlecti-map:B").size, 0);
  putSyncRow(
    store,
    "corlecti-map:B",
    "month:2026-10",
    { remoteId: "blk-on-B", payloadHash: "h9" },
    "2026-10-09T12:00:00.000Z",
  );
  assert.equal(readSyncRows(store, "corlecti-map:A").get("month:2026-10")?.remoteId, "blk-on-A");
  assert.equal(readSyncRows(store, "corlecti-map:B").get("month:2026-10")?.remoteId, "blk-on-B");
  store.close();
});

test("sync state: dropping a row touches only that sink and key", () => {
  const store = tempStore();
  putSyncRow(
    store,
    "corlecti-map:A",
    "today",
    { remoteId: "a", payloadHash: "h" },
    "2026-10-09T12:00:00.000Z",
  );
  putSyncRow(
    store,
    "corlecti-map:A",
    "last7",
    { remoteId: "b", payloadHash: "h" },
    "2026-10-09T12:00:00.000Z",
  );
  putSyncRow(
    store,
    "corlecti-map:B",
    "today",
    { remoteId: "c", payloadHash: "h" },
    "2026-10-09T12:00:00.000Z",
  );
  dropSyncRow(store, "corlecti-map:A", "today");
  assert.deepEqual([...readSyncRows(store, "corlecti-map:A").keys()], ["last7"]);
  assert.deepEqual([...readSyncRows(store, "corlecti-map:B").keys()], ["today"]);
  store.close();
});

test("sync state: the newest synced_at of the sink is what status.json reports as the last publish", () => {
  const store = tempStore();
  putSyncRow(
    store,
    "corlecti-map:A",
    "today",
    { remoteId: "a", payloadHash: "h" },
    "2026-10-09T12:00:00.000Z",
  );
  putSyncRow(
    store,
    "corlecti-map:A",
    "last7",
    { remoteId: "b", payloadHash: "h" },
    "2026-10-09T13:00:00.000Z",
  );
  assert.equal(readLastPublishAt(store, "corlecti-map:A"), "2026-10-09T13:00:00.000Z");
  store.close();
});

test("sync state: republish_pending is read and cleared; clearing an unset flag is a no-op", () => {
  const store = tempStore();
  assert.equal(readRepublishPending(store), null);
  setMeta(store, "republish_pending", "2026-10-08");
  assert.equal(readRepublishPending(store), "2026-10-08");
  clearRepublishPending(store);
  assert.equal(readRepublishPending(store), null);
  clearRepublishPending(store);
  assert.equal(readRepublishPending(store), null);
  store.close();
});
