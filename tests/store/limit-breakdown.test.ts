import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStore } from "../../src/store/index.js";
import { readLimitBreakdown, readLimits, writeLimitSnapshot } from "../../src/store/limits.js";
import { migrate } from "../../src/store/migrate.js";
import { TABLES_V1, TABLES_V2, TABLES_V3, TABLES_V4, TABLES_V5 } from "../../src/store/schema.js";

function tempPath(): string {
  return join(mkdtempSync(join(tmpdir(), "meter-breakdown-store-")), "m.db");
}

test("a v5 store migrates to v6, gains an empty limit_breakdown and keeps its snapshots", () => {
  const db = new DatabaseSync(":memory:");
  for (const statement of [...TABLES_V1, ...TABLES_V2, ...TABLES_V3, ...TABLES_V4, ...TABLES_V5]) {
    db.exec(statement);
  }
  db.exec("INSERT INTO meta (key, value) VALUES ('schema_version', '5')");
  db.exec("INSERT INTO limit_snapshots VALUES ('2026-12-01T12:00:00.000Z', 'seven_day', 70, NULL)");
  migrate(db);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value, "11");
  assert.equal(db.prepare("SELECT count(*) AS n FROM limit_snapshots").get()?.n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM limit_breakdown").get()?.n, 0);
  const columns = db
    .prepare("PRAGMA table_info(limit_breakdown)")
    .all()
    .map((c) => `${c.name} ${c.type} ${c.notnull === 1 ? "not null" : "null"}`);
  assert.deepEqual(columns, [
    "fetched_at TEXT not null",
    "key TEXT not null",
    "display_name TEXT not null",
    "percent REAL not null",
    "percent_of_limit REAL not null",
    "window_started_at TEXT not null",
    "as_of TEXT not null",
  ]);
});

test("a snapshot with a breakdown stores one row per product beside the windows, read back in order", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(
    store,
    "2026-12-01T15:40:00.000Z",
    [{ window: "seven_day", utilization: 70, resetsAt: null }],
    {
      windowStartedAt: "2026-11-25T20:00:00.222Z",
      asOf: "2026-12-01T15:37:34.236Z",
      rows: [
        { key: "claude_code", displayName: "Claude Code", percent: 77, percentOfLimit: 54 },
        { key: "cowork", displayName: "Cowork", percent: 23, percentOfLimit: 16 },
      ],
    },
  );
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM limit_breakdown").get()?.n, 2);
  assert.deepEqual(readLimitBreakdown(store), {
    windowStartedAt: "2026-11-25T20:00:00.222Z",
    asOf: "2026-12-01T15:37:34.236Z",
    rows: [
      { key: "claude_code", displayName: "Claude Code", percent: 77, percentOfLimit: 54 },
      { key: "cowork", displayName: "Cowork", percent: 23, percentOfLimit: 16 },
    ],
  });
  store.close();
});

test("the newest fetch without a breakdown reads as none: an older fetch's split is not shown as current", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(
    store,
    "2026-12-01T10:00:00.000Z",
    [{ window: "seven_day", utilization: 60, resetsAt: null }],
    {
      windowStartedAt: "2026-11-25T20:00:00.000Z",
      asOf: "2026-12-01T09:59:00.000Z",
      rows: [{ key: "claude_code", displayName: "Claude Code", percent: 100, percentOfLimit: 60 }],
    },
  );
  writeLimitSnapshot(store, "2026-12-01T11:00:00.000Z", [
    { window: "seven_day", utilization: 63, resetsAt: null },
  ]);
  assert.equal(readLimitBreakdown(store), null);
  store.close();
});

test("a breakdown leaves the limits read as it was: no breakdown key in readLimits", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(
    store,
    "2026-12-01T12:00:00.000Z",
    [{ window: "seven_day", utilization: 70, resetsAt: null }],
    {
      windowStartedAt: "2026-11-25T20:00:00.000Z",
      asOf: "2026-12-01T11:59:00.000Z",
      rows: [{ key: "claude_code", displayName: "Claude Code", percent: 100, percentOfLimit: 70 }],
    },
  );
  assert.deepEqual(readLimits(store), {
    fetchedAt: "2026-12-01T12:00:00.000Z",
    windows: [{ window: "seven_day", utilization: 70, resetsAt: null, source: "oauth" }],
    problem: null,
  });
  store.close();
});

test("a store of schema 5 opened without migration reads as no breakdown", () => {
  const db = new DatabaseSync(":memory:");
  for (const statement of [...TABLES_V1, ...TABLES_V2, ...TABLES_V3, ...TABLES_V4, ...TABLES_V5]) {
    db.exec(statement);
  }
  db.exec("INSERT INTO limit_snapshots VALUES ('2026-12-01T12:00:00.000Z', 'seven_day', 70, NULL)");
  assert.equal(readLimitBreakdown({ db }), null);
});
