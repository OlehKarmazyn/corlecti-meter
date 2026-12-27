import assert from "node:assert/strict";
import { test } from "node:test";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { insertPrompts, openStore } from "../../src/store/index.js";
import { writeLimitSnapshot } from "../../src/store/limits.js";
import { openReader } from "../../src/store/sources.js";
import { collectTables } from "../../src/tables/table-collect.js";
import { seedProject, tempEnv } from "../cli/rollup-helpers.js";

const NOW = "2026-10-09T12:00:00.000Z";
const WARSAW = { timezone: "Europe/Warsaw", hostLabel: "testhost", aliases: {}, groups: {} };

function prompt(env: { db: string }, tsUtc: string): void {
  const store = openStore(env.db);
  ensurePricingVersion(store);
  insertPrompts(store, [
    {
      tsUtc,
      tool: "claude_code",
      sessionId: "p1",
      projectRoot: "/work/alpha",
      chars: 12,
      isSlashCommand: false,
    },
  ]);
  store.close();
}

function seeded() {
  const env = tempEnv();
  seedProject(env, "alpha", { tsUtc: "2026-10-01T22:30:00.000Z", input: 1000 }); // 2026-10-02 in Warsaw
  seedProject(env, "beta", { tsUtc: "2026-10-05T10:00:00.000Z", input: 2000 });
  prompt(env, "2026-10-01T10:00:00.000Z"); // 2026-10-01 in Warsaw, before the first request
  return env;
}

function collected(env: { db: string }) {
  const reader = openReader(env.db);
  assert.ok(reader);
  try {
    return collectTables(reader, WARSAW, { projects: "all" }, { now: NOW, home: "/home/x" });
  } finally {
    reader.close();
  }
}

test("firstRequestDay is the earliest local day with a request in the store snapshot, in the config zone", () => {
  const found = collected(seeded());
  assert.equal(found.firstRequestDay, "2026-10-02");
});

test("a store with requests never blanks the requests column: only days before its first request are null", () => {
  const { activity } = collected(seeded());
  const byDate = new Map(activity.rows.map((r) => [r.values.date, r.values.requests]));
  assert.equal(byDate.get("2026-10-01"), null, "the prompt day before any request: unrecorded");
  assert.equal(byDate.get("2026-10-02"), 1);
  assert.equal(byDate.get("2026-10-05"), 1);
  assert.deepEqual(
    activity.rows.filter((r) => String(r.values.date) >= "2026-10-02" && r.values.requests === null),
    [],
  );
});

test("a store with no request has firstRequestDay null and every requests cell null", () => {
  const env = tempEnv();
  prompt(env, "2026-10-01T10:00:00.000Z");
  const found = collected(env);
  assert.equal(found.firstRequestDay, null);
  assert.deepEqual(
    found.activity.rows.map((r) => r.values.requests),
    [null],
  );
  assert.equal(found.usage.rows.length, 0);
});

test("usage rows come from one rolled day object per date, host from the config", () => {
  const { usage, host } = collected(seeded());
  assert.equal(host, "testhost");
  assert.deepEqual(
    usage.rows.map((r) => r.key),
    [
      "2026-10-02|testhost|claude_code|alpha|claude-opus-5-5",
      "2026-10-05|testhost|claude_code|beta|claude-opus-5-5",
    ],
  );
  assert.equal(usage.rows[0]?.values.requests, 1);
  assert.equal(usage.rows[0]?.values.input, 1000);
});

test("covered dates: usage = days with a request; activity = days with a request or a prompt", () => {
  const found = collected(seeded());
  assert.deepEqual([...found.coveredUsage].sort(), ["2026-10-02", "2026-10-05"]);
  assert.deepEqual([...found.coveredActivity].sort(), ["2026-10-01", "2026-10-02", "2026-10-05"]);
});

const LIMITS_ON = {
  ...WARSAW,
  limits: {
    enabled: true,
    publish: true,
    oauthUsage: true,
    plan: null,
    notify: { fiveHour: false, week: false, speed: false, speedPoints: 15, back: false },
  },
};

function seededWithLimits() {
  const env = seeded();
  const store = openStore(env.db);
  writeLimitSnapshot(store, "2026-10-09T10:00:00.000Z", [
    { window: "seven_day", utilization: 41, resetsAt: "2026-10-14T19:59:59.815Z" },
  ]);
  store.close();
  return env;
}

function collectedWith(
  env: { db: string },
  config: typeof LIMITS_ON | typeof WARSAW,
  target: Parameters<typeof collectTables>[2],
) {
  const reader = openReader(env.db);
  assert.ok(reader);
  try {
    return collectTables(reader, config, target, { now: NOW, home: "/home/x" });
  } finally {
    reader.close();
  }
}

test("an all-projects target without switches builds every new part", () => {
  const found = collectedWith(seededWithLimits(), LIMITS_ON, { projects: "all" });
  assert.deepEqual(
    found.prompts?.rows.map((r) => r.key),
    ["2026-10-01|testhost|model|", "2026-10-01|testhost|project|alpha"],
  );
  assert.deepEqual(
    found.hours?.rows.map((r) => [r.key, r.values.h00, r.values.h12]),
    [
      ["2026-10-02|testhost", 1, 0],
      ["2026-10-05|testhost", 0, 1],
    ],
  );
  assert.deepEqual(
    found.activity.rows.map((r) => [r.values.date, r.values.sessions]),
    [
      ["2026-10-01", 0],
      ["2026-10-02", 1],
      ["2026-10-05", 1],
    ],
  );
  assert.deepEqual(
    found.limitsNow?.rows.map((r) => r.key),
    ["seven_day"],
  );
  assert.deepEqual([...(found.limitsNow?.covered ?? [])], ["current"]);
});

test("prompts and hours carry covered dates: their own rows plus the activity dates", () => {
  const found = collectedWith(seeded(), WARSAW, { projects: "all" });
  assert.deepEqual([...(found.prompts?.covered ?? [])].sort(), ["2026-10-01", "2026-10-02", "2026-10-05"]);
  assert.deepEqual([...(found.hours?.covered ?? [])].sort(), ["2026-10-01", "2026-10-02", "2026-10-05"]);
});

test("a list target has no hours, limits or limitsNow and every sessions cell null; its prompts are folded", () => {
  const found = collectedWith(seededWithLimits(), LIMITS_ON, { projects: ["beta"] });
  assert.equal(found.hours, undefined);
  assert.equal(found.limits, undefined);
  assert.equal(found.limitsNow, undefined);
  assert.ok(found.activity.rows.every((r) => r.values.sessions === null));
  assert.deepEqual(
    found.prompts?.rows.map((r) => r.key),
    ["2026-10-01|testhost|model|", "2026-10-01|testhost|project|other"],
  );
});

test("a list target keeps the switches' meaning: hours stay out whatever tables says", () => {
  const found = collectedWith(seeded(), WARSAW, {
    projects: ["beta"],
    tables: { prompts: true, hours: true, limits: true, limitsNow: true, limitCurve: true },
  });
  assert.equal(found.hours, undefined);
});

test("tables.prompts false: no prompts part", () => {
  const found = collectedWith(seeded(), WARSAW, {
    projects: "all",
    tables: { prompts: false, hours: true, limits: true, limitsNow: true, limitCurve: true },
  });
  assert.equal(found.prompts, undefined);
  assert.ok(found.hours !== undefined);
});

test("byHour false: no hours part, and tables.hours false does the same", () => {
  assert.equal(collectedWith(seeded(), WARSAW, { projects: "all", byHour: false }).hours, undefined);
  const off = collectedWith(seeded(), WARSAW, {
    projects: "all",
    tables: { prompts: true, hours: false, limits: true, limitsNow: true, limitCurve: true },
  });
  assert.equal(off.hours, undefined);
});

test("tables.limits and tables.limitsNow switch their parts off independently", () => {
  const env = seededWithLimits();
  const noWeeks = collectedWith(env, LIMITS_ON, {
    projects: "all",
    tables: { prompts: true, hours: true, limits: false, limitsNow: true, limitCurve: true },
  });
  assert.equal(noWeeks.limits, undefined);
  assert.ok(noWeeks.limitsNow !== undefined);
  const noNow = collectedWith(env, LIMITS_ON, {
    projects: "all",
    tables: { prompts: true, hours: true, limits: true, limitsNow: false, limitCurve: true },
  });
  assert.ok(noNow.limits !== undefined);
  assert.equal(noNow.limitsNow, undefined);
});

test("limits off in the config: no limitsNow, and with no fetch yet none either", () => {
  assert.equal(collectedWith(seededWithLimits(), WARSAW, { projects: "all" }).limitsNow, undefined);
  assert.equal(collectedWith(seeded(), LIMITS_ON, { projects: "all" }).limitsNow, undefined);
});
