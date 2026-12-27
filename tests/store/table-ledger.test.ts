import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStore } from "../../src/store/index.js";
import { migrate, SchemaTooNewError } from "../../src/store/migrate.js";
import { TABLES_V1, TABLES_V2, TABLES_V3 } from "../../src/store/schema.js";
import { openReader } from "../../src/store/sources.js";
import { putSyncRow, readSyncRows } from "../../src/store/sync-state.js";
import {
  absorbLedgerKeys,
  clearLedger,
  dropLedgerKeys,
  forgetTable,
  type LedgerRow,
  putLedger,
  readLedger,
} from "../../src/store/table-ledger.js";

const SINK = "corlecti-map:board-1";
const AT = "2026-10-23T09:00:00.000Z";

function tempPath(): string {
  return join(mkdtempSync(join(tmpdir(), "meter-ledger-")), "m.db");
}

const none = { requests: null, input: null, output: null, cacheRead: null, cacheWrite: null, prompts: null };

function usage(key: string, day: string, hash: string, requests: number): LedgerRow {
  return {
    key,
    day,
    hash,
    counts: { requests, input: 10, output: 20, cacheRead: 30, cacheWrite: 40, prompts: null },
  };
}

test("a fresh store is at schema 6 and holds an empty table_ledger", () => {
  const store = openStore(tempPath());
  assert.equal(store.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value, "11");
  assert.equal(readLedger(store, SINK, "usage").size, 0);
  store.close();
});

test("a v3 store migrates to v9 (through v4 to v8) and keeps its rows", () => {
  const db = new DatabaseSync(":memory:");
  for (const statement of [...TABLES_V1, ...TABLES_V2, ...TABLES_V3]) db.exec(statement);
  db.exec("INSERT INTO meta (key, value) VALUES ('schema_version', '3'), ('marker', 'kept')");
  db.exec("INSERT INTO sync_state (sink, period_key, remote_id) VALUES ('s', 'month:2026-10', 'blk-1')");
  migrate(db);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value, "11");
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'marker'").get()?.value, "kept");
  assert.equal(db.prepare("SELECT remote_id FROM sync_state WHERE sink = 's'").get()?.remote_id, "blk-1");
  assert.equal(db.prepare("SELECT count(*) AS n FROM table_ledger").get()?.n, 0);
});

test("a store newer than this build is refused (SchemaTooNewError)", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("UPDATE meta SET value = '12' WHERE key = 'schema_version'").run();
  assert.throws(() => migrate(db), SchemaTooNewError);
});

test("a put is read back per sink and slot, with its counts and day", () => {
  const store = openStore(tempPath());
  putLedger(store, SINK, "usage", [usage("a", "2026-10-01", "h1", 5)], AT);
  putLedger(
    store,
    SINK,
    "activity",
    [{ key: "b", day: "2026-10-02", hash: "h2", counts: { ...none, prompts: 3 } }],
    AT,
  );
  putLedger(store, "corlecti-map:other", "usage", [usage("c", "2026-10-03", "h3", 7)], AT);
  assert.deepEqual(
    [...readLedger(store, SINK, "usage")],
    [["a", { day: "2026-10-01", hash: "h1", counts: usage("a", "", "", 5).counts }]],
  );
  assert.deepEqual([...readLedger(store, SINK, "activity").keys()], ["b"]);
  assert.equal(readLedger(store, SINK, "activity").get("b")?.counts.prompts, 3);
  assert.equal(readLedger(store, SINK, "activity").get("b")?.counts.requests, null);
  store.close();
});

test("a second put of a key replaces its hash and counts", () => {
  const store = openStore(tempPath());
  putLedger(store, SINK, "usage", [usage("a", "2026-10-01", "h1", 5)], AT);
  putLedger(store, SINK, "usage", [usage("a", "2026-10-01", "h2", 9)], AT);
  const found = readLedger(store, SINK, "usage").get("a");
  assert.equal(found?.hash, "h2");
  assert.equal(found?.counts.requests, 9);
  store.close();
});

test("a put is atomic: one bad row writes none of the batch", () => {
  const store = openStore(tempPath());
  const bad = { ...usage("b", "2026-10-01", "h", 1), day: null as unknown as string };
  assert.throws(() => putLedger(store, SINK, "usage", [usage("a", "2026-10-01", "h", 1), bad], AT));
  assert.equal(readLedger(store, SINK, "usage").size, 0);
  store.close();
});

test("dropLedgerKeys removes only the named keys of that sink and slot", () => {
  const store = openStore(tempPath());
  putLedger(store, SINK, "usage", [usage("a", "2026-10-01", "h", 1), usage("b", "2026-10-01", "h", 1)], AT);
  putLedger(store, SINK, "activity", [usage("a", "2026-10-01", "h", 1)], AT);
  dropLedgerKeys(store, SINK, "usage", ["a", "missing"]);
  assert.deepEqual([...readLedger(store, SINK, "usage").keys()], ["b"]);
  assert.deepEqual([...readLedger(store, SINK, "activity").keys()], ["a"]);
  store.close();
});

test("clearLedger empties one slot of one sink and leaves the rest", () => {
  const store = openStore(tempPath());
  putLedger(store, SINK, "usage", [usage("a", "2026-10-01", "h", 1)], AT);
  putLedger(store, SINK, "activity", [usage("a", "2026-10-01", "h", 1)], AT);
  clearLedger(store, SINK, "usage");
  assert.equal(readLedger(store, SINK, "usage").size, 0);
  assert.equal(readLedger(store, SINK, "activity").size, 1);
  store.close();
});

test("forgetTable drops the slot's table id, rebuilt marker and ledger, and nothing else", () => {
  const store = openStore(tempPath());
  putSyncRow(store, SINK, "table:usage", { remoteId: "ds-1", payloadHash: null }, AT);
  putSyncRow(store, SINK, "table:usage:rebuilt", { remoteId: null, payloadHash: null }, AT);
  putSyncRow(store, SINK, "table:activity", { remoteId: "ds-2", payloadHash: null }, AT);
  putSyncRow(store, SINK, "month:2026-10", { remoteId: "blk", payloadHash: "h" }, AT);
  putLedger(store, SINK, "usage", [usage("a", "2026-10-01", "h", 1)], AT);
  forgetTable(store, SINK, "usage");
  assert.deepEqual([...readSyncRows(store, SINK).keys()].sort(), ["month:2026-10", "table:activity"]);
  assert.equal(readLedger(store, SINK, "usage").size, 0);
  store.close();
});

test("a reader on a v3 store (no table_ledger, no migration) reads an empty ledger", () => {
  const path = tempPath();
  const db = new DatabaseSync(path);
  for (const statement of [...TABLES_V1, ...TABLES_V2, ...TABLES_V3]) db.exec(statement);
  db.exec("INSERT INTO meta (key, value) VALUES ('schema_version', '3')");
  db.close();
  const reader = openReader(path);
  assert.notEqual(reader, null);
  assert.equal(readLedger(reader as NonNullable<typeof reader>, SINK, "usage").size, 0);
  reader?.close();
  const after = new DatabaseSync(path, { readOnly: true });
  assert.equal(after.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value, "3");
  after.close();
});

test("absorbLedgerKeys keeps the keys, blanks their counts and marks their hash unsure", () => {
  const store = openStore(tempPath());
  putLedger(store, SINK, "usage", [usage("a", "2026-10-01", "h", 5), usage("b", "2026-10-01", "h", 5)], AT);
  absorbLedgerKeys(store, SINK, "usage", ["a"]);
  const ledger = readLedger(store, SINK, "usage");
  assert.deepEqual(ledger.get("a")?.counts, none);
  assert.equal(ledger.get("a")?.hash, "unsure");
  assert.equal(ledger.get("a")?.day, "2026-10-01");
  assert.equal(ledger.get("b")?.counts.requests, 5);
  store.close();
});
