import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStore } from "../../src/store/index.js";
import { readLimitPlan, readLimitWeeks, writeLimitSnapshot } from "../../src/store/limits.js";
import { migrate } from "../../src/store/migrate.js";
import {
  TABLES_V1,
  TABLES_V2,
  TABLES_V3,
  TABLES_V4,
  TABLES_V5,
  TABLES_V6,
  TABLES_V7,
} from "../../src/store/schema.js";

function tempPath(): string {
  return join(mkdtempSync(join(tmpdir(), "meter-plan-store-")), "m.db");
}

const SEVEN = (utilization: number, resetsAt: string | null) => [
  { window: "seven_day", utilization, resetsAt },
];

test("a v6 store migrates to v9: limit_snapshots gains a nullable plan and plan_name and keeps its rows", () => {
  const db = new DatabaseSync(":memory:");
  for (const statement of [
    ...TABLES_V1,
    ...TABLES_V2,
    ...TABLES_V3,
    ...TABLES_V4,
    ...TABLES_V5,
    ...TABLES_V6,
  ]) {
    db.exec(statement);
  }
  db.exec("INSERT INTO meta (key, value) VALUES ('schema_version', '6')");
  db.exec("INSERT INTO limit_snapshots VALUES ('2026-12-01T12:00:00.000Z', 'seven_day', 70, NULL)");
  migrate(db);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value, "11");
  const plan = db
    .prepare("PRAGMA table_info(limit_snapshots)")
    .all()
    .find((c) => c.name === "plan");
  assert.equal(plan?.type, "TEXT");
  assert.equal(plan?.notnull, 0);
  assert.equal(db.prepare("SELECT plan FROM limit_snapshots").get()?.plan, null);
  const name = db
    .prepare("PRAGMA table_info(limit_snapshots)")
    .all()
    .find((c) => c.name === "plan_name");
  assert.equal(name?.type, "TEXT");
  assert.equal(name?.notnull, 0);
  assert.equal(db.prepare("SELECT plan_name FROM limit_snapshots").get()?.plan_name, null);
});

test("a v7 store migrates to v9 and keeps its raw tier; its reading shows the tier as it is", () => {
  const db = new DatabaseSync(":memory:");
  for (const statement of [
    ...TABLES_V1,
    ...TABLES_V2,
    ...TABLES_V3,
    ...TABLES_V4,
    ...TABLES_V5,
    ...TABLES_V6,
    ...TABLES_V7,
  ]) {
    db.exec(statement);
  }
  db.exec("INSERT INTO meta (key, value) VALUES ('schema_version', '7')");
  db.exec(
    "INSERT INTO limit_snapshots VALUES ('2026-12-01T12:00:00.000Z', 'seven_day', 70, NULL, 'default_claude_max_20x')",
  );
  migrate(db);
  assert.equal(readLimitPlan({ db }), "default_claude_max_20x");
  db.close();
});

test("a read-only reader on an unmigrated v7 store reads the tier and no name", () => {
  const db = new DatabaseSync(":memory:");
  for (const statement of [
    ...TABLES_V1,
    ...TABLES_V2,
    ...TABLES_V3,
    ...TABLES_V4,
    ...TABLES_V5,
    ...TABLES_V6,
    ...TABLES_V7,
  ]) {
    db.exec(statement);
  }
  db.exec(
    "INSERT INTO limit_snapshots VALUES ('2026-12-01T12:00:00.000Z', 'seven_day', 70, '2026-12-05T09:00:00.000Z', 'default_claude_pro')",
  );
  assert.equal(readLimitPlan({ db }), "default_claude_pro");
  assert.equal(readLimitWeeks({ db })[0]?.plan, "default_claude_pro");
  db.close();
});

test("a snapshot stores the tier and the name; the newest fetch's shown plan is the name, else the tier, else none", () => {
  const store = openStore(tempPath());
  assert.equal(readLimitPlan(store), null);
  writeLimitSnapshot(store, "2026-12-01T12:00:00.000Z", SEVEN(10, null), null, {
    tier: "default_claude_pro",
    name: null,
  });
  assert.equal(readLimitPlan(store), "default_claude_pro", "no name: the raw tier as it is");
  writeLimitSnapshot(store, "2026-12-01T13:00:00.000Z", SEVEN(11, null), null, {
    tier: "default_claude_max_20x",
    name: "Ultra",
  });
  assert.equal(readLimitPlan(store), "Ultra");
  const rows = store.db
    .prepare("SELECT plan, plan_name FROM limit_snapshots WHERE fetched_at LIKE '%13:00%'")
    .all();
  assert.deepEqual(
    rows.map((r) => [r.plan, r.plan_name]),
    [["default_claude_max_20x", "Ultra"]],
  );
  writeLimitSnapshot(store, "2026-12-01T14:00:00.000Z", SEVEN(12, null));
  assert.equal(readLimitPlan(store), null, "the newest fetch had none: nothing is shown as current");
  store.close();
});

test("a week's plan is the name of its latest reading that had one", () => {
  const store = openStore(tempPath());
  const reset = "2026-12-09T20:00:00.000Z";
  writeLimitSnapshot(store, "2026-12-04T10:00:00.000Z", SEVEN(10, reset), null, {
    tier: "default_claude_pro",
    name: "Pro",
  });
  writeLimitSnapshot(store, "2026-12-04T11:00:00.000Z", SEVEN(20, reset), null, {
    tier: "default_claude_max_20x",
    name: "Ultra",
  });
  writeLimitSnapshot(store, "2026-12-04T12:00:00.000Z", SEVEN(30, reset));
  const [week] = readLimitWeeks(store);
  assert.equal(week?.plan, "Ultra");
  assert.equal(week?.planAt, "2026-12-04T11:00:00.000Z");
  store.close();
});

test("a week whose readings have only a tier shows the tier as it is", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(store, "2026-12-04T10:00:00.000Z", SEVEN(10, "2026-12-09T20:00:00.000Z"), null, {
    tier: "default_claude_team_premium",
    name: null,
  });
  const [week] = readLimitWeeks(store);
  assert.equal(week?.plan, "default_claude_team_premium");
  store.close();
});

test("a week with no tier and no name at all has no plan key", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(store, "2026-12-04T10:00:00.000Z", SEVEN(10, "2026-12-09T20:00:00.000Z"));
  const [week] = readLimitWeeks(store);
  assert.equal("plan" in (week ?? {}), false);
  store.close();
});
