import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStore } from "../../src/store/index.js";
import {
  lastLimitsFetchAt,
  readLimitBreakdown,
  readLimitPlan,
  readLimitPlanShown,
  readLimits,
  recordLimitsProblem,
  writeLimitReadings,
  writeLimitSnapshot,
} from "../../src/store/limits.js";
import { migrate } from "../../src/store/migrate.js";
import {
  TABLES_V1,
  TABLES_V2,
  TABLES_V3,
  TABLES_V4,
  TABLES_V5,
  TABLES_V6,
  TABLES_V7,
  TABLES_V8,
  TABLES_V9,
} from "../../src/store/schema.js";

// The source chain of the plan limits: every row carries its source and the
// plan with its origin; "now" is the newest reading per window of any source; the split and the throttle are the oauth
// fetch's alone.

function tempPath(): string {
  return join(mkdtempSync(join(tmpdir(), "meter-limits-chain-")), "m.db");
}

const NO_PLAN = { tier: null, name: null, origin: null };

test("chain: a v9 store migrates to v10, keeps its rows, and an old row reads as oauth", () => {
  const db = new DatabaseSync(":memory:");
  for (const statement of [
    ...TABLES_V1,
    ...TABLES_V2,
    ...TABLES_V3,
    ...TABLES_V4,
    ...TABLES_V5,
    ...TABLES_V6,
    ...TABLES_V7,
    ...TABLES_V8,
    ...TABLES_V9,
  ]) {
    db.exec(statement);
  }
  db.exec("INSERT INTO meta (key, value) VALUES ('schema_version', '9')");
  db.exec(
    `INSERT INTO limit_snapshots (fetched_at, window, utilization, resets_at, plan, plan_name)
     VALUES ('2026-12-01T10:00:00.000Z', 'seven_day', 40, '2026-12-05T09:00:00.000Z', 'default_claude_max_20x', 'Ultra')`,
  );
  migrate(db);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value, "11");
  const columns = db
    .prepare("PRAGMA table_info(limit_snapshots)")
    .all()
    .map((c) => `${c.name} ${c.type} ${c.notnull === 1 ? "not null" : "null"}`);
  assert.deepEqual(columns.slice(-2), ["source TEXT null", "plan_origin TEXT null"]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM limit_snapshots").get()?.n, 1);
  assert.deepEqual(readLimits({ db }, { now: "2026-12-01T12:00:00.000Z", oauthUsage: true }).windows, [
    { window: "seven_day", utilization: 40, resetsAt: "2026-12-05T09:00:00.000Z", source: "oauth" },
  ]);
  assert.deepEqual(readLimitPlanShown({ db }), { plan: "Ultra", origin: "claude_code" });
  db.close();
});

test("chain: a read-only reader of an unmigrated v9 store reads its rows as oauth", () => {
  const db = new DatabaseSync(":memory:");
  for (const statement of [
    ...TABLES_V1,
    ...TABLES_V2,
    ...TABLES_V3,
    ...TABLES_V4,
    ...TABLES_V5,
    ...TABLES_V6,
    ...TABLES_V7,
    ...TABLES_V8,
    ...TABLES_V9,
  ]) {
    db.exec(statement);
  }
  db.exec(
    `INSERT INTO limit_snapshots (fetched_at, window, utilization, resets_at, plan, plan_name)
     VALUES ('2026-12-01T10:00:00.000Z', 'seven_day', 40, '2026-12-05T09:00:00.000Z', NULL, 'Max')`,
  );
  assert.equal(lastLimitsFetchAt({ db }), "2026-12-01T10:00:00.000Z");
  assert.equal(
    readLimits({ db }, { now: "2026-12-01T12:00:00.000Z", oauthUsage: true }).windows[0]?.source,
    "oauth",
  );
  assert.deepEqual(readLimitPlanShown({ db }), { plan: "Max", origin: "claude_code" });
  db.close();
});

test("chain: every write stamps its source; readings are inserted or ignored on the same time and window", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(store, "2026-12-01T10:00:00.000Z", [
    { window: "seven_day", utilization: 40, resetsAt: "2026-12-05T09:00:00.000Z" },
  ]);
  const first = writeLimitReadings(
    store,
    [
      {
        at: "2026-12-01T11:00:00.000Z",
        window: "seven_day",
        utilization: 42,
        resetsAt: "2026-12-05T09:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-12-01T11:30:00.000Z",
        window: "five_hour",
        utilization: 10,
        resetsAt: "2026-12-01T15:00:00.000Z",
        source: "manual",
      },
    ],
    NO_PLAN,
  );
  assert.equal(first, 2);
  const again = writeLimitReadings(
    store,
    [
      {
        at: "2026-12-01T11:00:00.000Z",
        window: "seven_day",
        utilization: 99,
        resetsAt: "2026-12-05T09:00:00.000Z",
        source: "statusline",
      },
    ],
    NO_PLAN,
  );
  assert.equal(again, 0);
  const rows = store.db
    .prepare("SELECT fetched_at, window, utilization, source FROM limit_snapshots ORDER BY fetched_at")
    .all()
    .map((r) => [r.fetched_at, r.window, r.utilization, r.source]);
  assert.deepEqual(rows, [
    ["2026-12-01T10:00:00.000Z", "seven_day", 40, "oauth"],
    ["2026-12-01T11:00:00.000Z", "seven_day", 42, "statusline"],
    ["2026-12-01T11:30:00.000Z", "five_hour", 10, "manual"],
  ]);
  store.close();
});

test("chain: now is the newest reading per window from any source, the highest of the readings with its reset", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(store, "2026-12-01T10:00:00.000Z", [
    { window: "five_hour", utilization: 30, resetsAt: "2026-12-01T13:00:00.000Z" },
    { window: "seven_day", utilization: 45, resetsAt: "2026-12-05T08:59:59.600Z" },
  ]);
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-01T11:00:00.000Z",
        window: "seven_day",
        utilization: 44,
        resetsAt: "2026-12-05T09:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-12-01T11:10:00.000Z",
        window: "five_hour",
        utilization: 5,
        resetsAt: "2026-12-01T16:00:00.000Z",
        source: "statusline",
      },
    ],
    NO_PLAN,
  );
  const state = readLimits(store, { now: "2026-12-01T12:00:00.000Z", oauthUsage: false });
  assert.deepEqual(state.windows, [
    { window: "five_hour", utilization: 5, resetsAt: "2026-12-01T16:00:00.000Z", source: "statusline" },
    { window: "seven_day", utilization: 45, resetsAt: "2026-12-05T09:00:00.000Z", source: "statusline" },
  ]);
  assert.equal(state.fetchedAt, "2026-12-01T11:10:00.000Z");
  store.close();
});

test("chain: a window whose newest reset has passed is not shown", () => {
  const store = openStore(tempPath());
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-01T10:00:00.000Z",
        window: "five_hour",
        utilization: 80,
        resetsAt: "2026-12-01T11:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-12-01T10:00:00.000Z",
        window: "seven_day",
        utilization: 40,
        resetsAt: "2026-12-05T09:00:00.000Z",
        source: "statusline",
      },
    ],
    NO_PLAN,
  );
  const state = readLimits(store, { now: "2026-12-01T12:00:00.000Z", oauthUsage: false });
  assert.deepEqual(
    state.windows.map((w) => w.window),
    ["seven_day"],
  );
  store.close();
});

test("chain: the split and the throttle time are the newest oauth fetch's, even with a newer status-line row", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(
    store,
    "2026-12-01T10:00:00.000Z",
    [{ window: "seven_day", utilization: 40, resetsAt: "2026-12-05T09:00:00.000Z" }],
    {
      windowStartedAt: "2026-11-28T09:00:00.000Z",
      asOf: "2026-12-01T10:00:00.000Z",
      rows: [{ key: "claude_code", displayName: "Claude Code", percent: 100, percentOfLimit: 40 }],
    },
  );
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-01T11:00:00.000Z",
        window: "seven_day",
        utilization: 41,
        resetsAt: "2026-12-05T09:00:00.000Z",
        source: "statusline",
      },
    ],
    NO_PLAN,
  );
  assert.equal(lastLimitsFetchAt(store), "2026-12-01T10:00:00.000Z");
  assert.deepEqual(readLimitBreakdown(store), {
    windowStartedAt: "2026-11-28T09:00:00.000Z",
    asOf: "2026-12-01T10:00:00.000Z",
    rows: [{ key: "claude_code", displayName: "Claude Code", percent: 100, percentOfLimit: 40 }],
  });
  store.close();
});

test("chain: a typed plan is stored as the name with origin user; Claude Code's profile as claude_code", () => {
  const store = openStore(tempPath());
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-01T10:00:00.000Z",
        window: "seven_day",
        utilization: 40,
        resetsAt: "2026-12-05T09:00:00.000Z",
        source: "manual",
      },
    ],
    { tier: null, name: "Max 5x", origin: "user" },
  );
  assert.deepEqual(readLimitPlanShown(store), { plan: "Max 5x", origin: "user" });
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-01T11:00:00.000Z",
        window: "seven_day",
        utilization: 41,
        resetsAt: "2026-12-05T09:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: "default_claude_max_20x", name: "Ultra", origin: "claude_code" },
  );
  assert.deepEqual(readLimitPlanShown(store), { plan: "Ultra", origin: "claude_code" });
  assert.equal(readLimitPlan(store), "Ultra");
  const rows = store.db
    .prepare("SELECT plan, plan_name, plan_origin FROM limit_snapshots ORDER BY fetched_at")
    .all()
    .map((r) => [r.plan, r.plan_name, r.plan_origin]);
  assert.deepEqual(rows, [
    [null, "Max 5x", "user"],
    ["default_claude_max_20x", "Ultra", "claude_code"],
  ]);
  store.close();
});

test("chain: an oauth snapshot with a profile plan is stamped claude_code", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(
    store,
    "2026-12-01T10:00:00.000Z",
    [{ window: "seven_day", utilization: 40, resetsAt: "2026-12-05T09:00:00.000Z" }],
    null,
    { tier: "default_claude_pro", name: null },
  );
  assert.deepEqual(readLimitPlanShown(store), { plan: "default_claude_pro", origin: "claude_code" });
  assert.equal(store.db.prepare("SELECT plan_origin AS o FROM limit_snapshots").get()?.o, "claude_code");
  store.close();
});

test("chain: now is the newest reading among those whose reset is still ahead: an idle session's passed window cannot hide it", () => {
  const store = openStore(tempPath());
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-09T11:59:00.000Z",
        window: "five_hour",
        utilization: 5,
        resetsAt: "2026-12-16T09:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-12-09T11:59:30.000Z",
        window: "five_hour",
        utilization: 97,
        resetsAt: "2026-12-09T11:00:00.000Z",
        source: "statusline",
      },
    ],
    NO_PLAN,
  );
  const state = readLimits(store, { now: "2026-12-09T12:00:00.000Z", oauthUsage: false });
  assert.deepEqual(state.windows, [
    { window: "five_hour", utilization: 5, resetsAt: "2026-12-16T09:00:00.000Z", source: "statusline" },
  ]);
  assert.equal(state.fetchedAt, "2026-12-09T11:59:00.000Z");
  store.close();
});

test("chain: readings whose resets differ by under a minute are one reset, across the :30 rounding boundary", () => {
  const store = openStore(tempPath());
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-09T10:00:00.000Z",
        window: "seven_day",
        utilization: 45,
        resetsAt: "2026-12-12T09:00:29.600Z",
        source: "statusline",
      },
      {
        at: "2026-12-09T11:00:00.000Z",
        window: "seven_day",
        utilization: 40,
        resetsAt: "2026-12-12T09:00:30.200Z",
        source: "statusline",
      },
    ],
    NO_PLAN,
  );
  const state = readLimits(store, { now: "2026-12-09T12:00:00.000Z", oauthUsage: false });
  assert.equal(state.windows[0]?.utilization, 45);
  store.close();
});

test("chain: with the endpoint on, a newer status-line reading does not hide the endpoint's recorded failure; a newer oauth row does", () => {
  const store = openStore(tempPath());
  recordLimitsProblem(store, "HTTP 401", "2026-12-09T10:00:00.000Z");
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-09T11:00:00.000Z",
        window: "seven_day",
        utilization: 42,
        resetsAt: "2026-12-12T09:00:00.000Z",
        source: "statusline",
      },
    ],
    NO_PLAN,
  );
  const now = { now: "2026-12-09T12:00:00.000Z", oauthUsage: true };
  assert.deepEqual(readLimits(store, now).problem, { reason: "HTTP 401", since: "2026-12-09T10:00:00.000Z" });
  // an oauth row of an older build (no problem cleared by it) newer than the failure
  store.db.exec(
    `INSERT INTO limit_snapshots (fetched_at, window, utilization, resets_at)
     VALUES ('2026-12-09T11:30:00.000Z', 'five_hour', 3, '2026-12-09T15:00:00.000Z')`,
  );
  assert.equal(readLimits(store, now).problem, null);
  store.close();
});

test("chain: with the endpoint off, its last reading goes stale after a day like any other", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(
    store,
    "2026-12-01T10:00:00.000Z",
    [{ window: "seven_day", utilization: 51, resetsAt: "2026-12-05T09:00:00.000Z" }],
    null,
    NO_PLAN,
  );
  const state = readLimits(store, { now: "2026-12-02T11:00:00.000Z", oauthUsage: false });
  assert.deepEqual(state.problem, { reason: "stale", since: "2026-12-01T10:00:00.000Z" });
  store.close();
});

test("chain: with the endpoint off, its day-old reading of a window only it reports is not shown", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(
    store,
    "2026-12-01T10:00:00.000Z",
    [{ window: "seven_day_opus", utilization: 80, resetsAt: "2026-12-05T09:00:00.000Z" }],
    null,
    NO_PLAN,
  );
  const state = readLimits(store, { now: "2026-12-02T11:00:00.000Z", oauthUsage: false });
  assert.deepEqual(state.windows, []);
  store.close();
});
