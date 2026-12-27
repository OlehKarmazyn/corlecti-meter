import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStore } from "../../src/store/index.js";
import {
  lastLimitsFetchAt,
  readLimits,
  recordLimitsProblem,
  writeLimitSnapshot,
} from "../../src/store/limits.js";
import { migrate } from "../../src/store/migrate.js";
import { TABLES_V1, TABLES_V2, TABLES_V3, TABLES_V4 } from "../../src/store/schema.js";

function tempPath(): string {
  return join(mkdtempSync(join(tmpdir(), "meter-limits-store-")), "m.db");
}

test("a v4 store migrates to v7, gains an empty limit_snapshots and keeps its rows", () => {
  const db = new DatabaseSync(":memory:");
  for (const statement of [...TABLES_V1, ...TABLES_V2, ...TABLES_V3, ...TABLES_V4]) db.exec(statement);
  db.exec("INSERT INTO meta (key, value) VALUES ('schema_version', '4'), ('marker', 'kept')");
  migrate(db);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value, "11");
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'marker'").get()?.value, "kept");
  assert.equal(db.prepare("SELECT count(*) AS n FROM limit_snapshots").get()?.n, 0);
  const columns = db
    .prepare("PRAGMA table_info(limit_snapshots)")
    .all()
    .map((c) => `${c.name} ${c.type} ${c.notnull === 1 ? "not null" : "null"}`);
  assert.deepEqual(columns, [
    "fetched_at TEXT not null",
    "window TEXT not null",
    "utilization REAL not null",
    "resets_at TEXT null",
    "plan TEXT null",
    "plan_name TEXT null",
    "source TEXT null",
    "plan_origin TEXT null",
  ]);
});

test("a fresh store has no limits: no fetch, no windows, no problem", () => {
  const store = openStore(tempPath());
  assert.equal(lastLimitsFetchAt(store), null);
  assert.deepEqual(readLimits(store), { fetchedAt: null, windows: [], problem: null });
  store.close();
});

test("a snapshot is one row per window; the newest fetch is what is read", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(store, "2026-12-01T10:00:00.000Z", [
    { window: "five_hour", utilization: 40, resetsAt: "2026-12-01T13:00:00.000Z" },
  ]);
  writeLimitSnapshot(store, "2026-12-01T11:00:00.000Z", [
    { window: "five_hour", utilization: 12.5, resetsAt: "2026-12-01T15:00:00.000Z" },
    { window: "seven_day", utilization: 63, resetsAt: null },
  ]);
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM limit_snapshots").get()?.n, 3);
  assert.equal(lastLimitsFetchAt(store), "2026-12-01T11:00:00.000Z");
  assert.deepEqual(readLimits(store), {
    fetchedAt: "2026-12-01T11:00:00.000Z",
    windows: [
      { window: "five_hour", utilization: 12.5, resetsAt: "2026-12-01T15:00:00.000Z", source: "oauth" },
      { window: "seven_day", utilization: 63, resetsAt: null, source: "oauth" },
    ],
    problem: null,
  });
  store.close();
});

test("the same problem again keeps the time of its first run; the last good figures stay", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(store, "2026-12-01T10:00:00.000Z", [
    { window: "seven_day", utilization: 63, resetsAt: null },
  ]);
  recordLimitsProblem(store, "HTTP 500", "2026-12-01T11:00:00.000Z");
  recordLimitsProblem(store, "HTTP 500", "2026-12-01T12:00:00.000Z");
  assert.deepEqual(readLimits(store), {
    fetchedAt: "2026-12-01T10:00:00.000Z",
    windows: [{ window: "seven_day", utilization: 63, resetsAt: null, source: "oauth" }],
    problem: { reason: "HTTP 500", since: "2026-12-01T11:00:00.000Z" },
  });
  store.close();
});

test("another reason starts its own since: the time is never older than the reason shown", () => {
  const store = openStore(tempPath());
  recordLimitsProblem(store, "HTTP 500", "2026-12-01T11:00:00.000Z");
  recordLimitsProblem(store, "HTTP 429", "2026-12-01T12:00:00.000Z");
  assert.deepEqual(readLimits(store).problem, { reason: "HTTP 429", since: "2026-12-01T12:00:00.000Z" });
  store.close();
});

test("a snapshot clears the problem", () => {
  const store = openStore(tempPath());
  recordLimitsProblem(store, "HTTP 401", "2026-12-01T11:00:00.000Z");
  writeLimitSnapshot(store, "2026-12-01T12:00:00.000Z", [
    { window: "five_hour", utilization: 1, resetsAt: null },
  ]);
  assert.equal(readLimits(store).problem, null);
  store.close();
});

test("a store of schema 4 opened without migration reads as never fetched", () => {
  const db = new DatabaseSync(":memory:");
  for (const statement of [...TABLES_V1, ...TABLES_V2, ...TABLES_V3, ...TABLES_V4]) db.exec(statement);
  assert.equal(lastLimitsFetchAt({ db }), null);
  assert.deepEqual(readLimits({ db }), { fetchedAt: null, windows: [], problem: null });
});
