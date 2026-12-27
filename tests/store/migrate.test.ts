import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStore } from "../../src/store/index.js";
import { migrate, SchemaTooNewError } from "../../src/store/migrate.js";
import { oldStore } from "./old-store.js";

function dump(db: DatabaseSync): string {
  return JSON.stringify(db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all());
}

function tempDb(): string {
  return join(mkdtempSync(join(tmpdir(), "meter-store-")), "m.db");
}

test("migrate creates every table on an empty DB", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const names = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => row.name);
  assert.deepEqual(names, [
    "events",
    "files",
    "limit_breakdown",
    "limit_snapshots",
    "meta",
    "pricing",
    "prompts",
    "request_rows",
    "resolved_folders",
    "sessions",
    "sync_state",
    "table_ledger",
    "texts",
    "usage_quarters",
  ]);
  const views = db.prepare("SELECT name FROM sqlite_master WHERE type = 'view'").all();
  assert.deepEqual(
    views.map((row) => row.name),
    ["requests"],
  );
});

test("migrate twice is a no-op: identical sqlite_master and meta", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const schemaBefore = dump(db);
  const metaBefore = JSON.stringify(db.prepare("SELECT key, value FROM meta ORDER BY key").all());
  migrate(db);
  assert.equal(dump(db), schemaBefore);
  assert.equal(JSON.stringify(db.prepare("SELECT key, value FROM meta ORDER BY key").all()), metaBefore);
});

test("migrate records schema_version 7 and an empty pricing_version", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const meta = Object.fromEntries(
    db
      .prepare("SELECT key, value FROM meta")
      .all()
      .map((r) => [r.key, r.value]),
  );
  assert.equal(meta.schema_version, "11");
  assert.equal(meta.pricing_version, "");
});

test("a version-1 store gains resolved_folders and keeps its rows", () => {
  const db = new DatabaseSync(":memory:");
  oldStore(db, 1);
  db.exec("INSERT INTO meta (key, value) VALUES ('marker', 'kept')");
  migrate(db);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value, "11");
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'marker'").get()?.value, "kept");
  assert.equal(db.prepare("SELECT count(*) AS n FROM resolved_folders").get()?.n, 0);
  assert.equal(db.prepare("SELECT session_id FROM requests").get()?.session_id, "s1");
});

test("migrate refuses a DB whose schema_version is higher than the code", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("UPDATE meta SET value = '99' WHERE key = 'schema_version'").run();
  assert.throws(() => migrate(db), SchemaTooNewError);
});

test("journal_mode is wal", () => {
  const store = openStore(tempDb());
  const row = store.db.prepare("PRAGMA journal_mode").get();
  assert.equal(row?.journal_mode, "wal");
  store.close();
});

test("the requests have their indexes: the key of a request, its time, and its session with the time", () => {
  const store = openStore(tempDb());
  const columns = store.db
    .prepare("PRAGMA index_list(request_rows)")
    .all()
    .map((row) => String(row.name))
    .sort()
    .map((name) => [
      name,
      store.db
        .prepare(`PRAGMA index_info(${name})`)
        .all()
        .map((row) => row.name),
    ]);
  assert.deepEqual(columns, [
    ["request_rows_key", ["message_id", "request_key"]],
    ["request_rows_session_ts", ["session_text", "ts_utc"]],
    ["request_rows_ts", ["ts_utc"]],
  ]);
  store.close();
});

test("host_id is a UUID, stable across reopen", () => {
  const path = tempDb();
  const first = openStore(path);
  const hostId = first.hostId;
  first.close();
  const second = openStore(path);
  assert.match(hostId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(second.hostId, hostId);
  second.close();
});

test("a store of each older format is brought to the newest one and keeps its request", () => {
  for (let version = 1; version <= 10; version++) {
    const db = new DatabaseSync(":memory:");
    oldStore(db, version);
    migrate(db);
    assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value, "11");
    assert.deepEqual(
      { ...db.prepare("SELECT session_id, model, input, project_root FROM requests").get() },
      { session_id: "s1", model: "claude-opus-5-5", input: 7, project_root: "/work/alpha" },
      `format ${version}`,
    );
    assert.equal(db.prepare("SELECT requests, input FROM usage_quarters").get()?.input, 7);
    db.close();
  }
});
