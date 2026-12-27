import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { PeriodObject } from "../../src/contract/period.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { periodObject } from "../../src/rollup/read.js";
import { openStore, upsertRequests, upsertSession } from "../../src/store/index.js";
import { openReader } from "../../src/store/sources.js";
import { collectTables } from "../../src/tables/table-collect.js";
import { run, seedProject, tempEnv } from "../cli/rollup-helpers.js";
import { wholeDocument } from "../sinks/page-input.js";

const NOW = "2026-10-09T12:00:00.000Z";
const CONFIG = { timezone: "UTC", hostLabel: "laptop", aliases: {}, groups: {} };

/** One request of `/work/alpha` on 2026-10-05 written as the pulled remote `workstation`: 2 000 000 input tokens, $8.00. */
function seedRemote(db: string): void {
  const store = openStore(db);
  ensurePricingVersion(store);
  upsertRequests(
    store,
    [
      {
        tsUtc: "2026-10-05T11:00:00.000Z",
        tool: "claude_code",
        sessionId: "remote-session-1",
        model: "claude-opus-5-5",
        messageId: "msg_remote_1",
        requestKey: "req_remote_1",
        input: 2_000_000,
        output: 0,
        projectRoot: "/work/alpha",
        cwd: "/work/alpha",
      },
    ],
    "remote:workstation",
  );
  store.close();
}

function day(db: string): PeriodObject {
  const reader = openReader(db);
  assert.ok(reader);
  try {
    return periodObject(reader, CONFIG, "2026-10-05", { now: NOW, home: "/home/x" }) as PeriodObject;
  } finally {
    reader.close();
  }
}

test("one project and model on one day from two hosts gives one row per host", () => {
  const env = tempEnv();
  seedProject(env, "alpha", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  seedRemote(env.db);
  const object = day(env.db);
  assert.deepEqual(
    object.rows.map((r) => ({
      host: r.host,
      project: r.project,
      model: r.model,
      requests: r.requests,
      cost: r.cost_usd,
    })),
    [
      { host: "workstation", project: "alpha", model: "claude-opus-5-5", requests: 1, cost: 8 },
      { host: "laptop", project: "alpha", model: "claude-opus-5-5", requests: 1, cost: 4 },
    ],
  );
  assert.equal(object.totals.cost_usd, 12);
  assert.equal(object.totals.requests, 2);
});

test("the sources of a period list this computer first, then each remote with rows in it", () => {
  const env = tempEnv();
  seedProject(env, "alpha", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  seedRemote(env.db);
  assert.deepEqual(day(env.db).sources, [
    { host: "laptop", tool: "claude_code", coverage: "full" },
    { host: "workstation", tool: "claude_code", coverage: "full" },
  ]);
});

test("a period without remote rows lists this computer alone", () => {
  const env = tempEnv();
  seedProject(env, "alpha", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  assert.deepEqual(day(env.db).sources, [{ host: "laptop", tool: "claude_code", coverage: "full" }]);
});

test("the usage table carries a row per host for the same day, project and model", () => {
  const env = tempEnv();
  seedProject(env, "alpha", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  seedRemote(env.db);
  const reader = openReader(env.db);
  assert.ok(reader);
  const tables = collectTables(reader, CONFIG, { projects: "all" }, { now: NOW, home: "/home/x" });
  reader.close();
  assert.deepEqual(
    tables.usage.rows.map((r) => [r.values.date, r.values.host, r.values.project, r.values.requests]),
    [
      ["2026-10-05", "laptop", "alpha", 1],
      ["2026-10-05", "workstation", "alpha", 1],
    ],
  );
  assert.deepEqual(tables.hosts, ["laptop", "workstation"]);
});

test("a store without remote rows gives table rows of this computer only and no host list", () => {
  const env = tempEnv();
  seedProject(env, "alpha", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  const reader = openReader(env.db);
  assert.ok(reader);
  const tables = collectTables(reader, CONFIG, { projects: "all" }, { now: NOW, home: "/home/x" });
  reader.close();
  assert.deepEqual(
    tables.usage.rows.map((r) => r.values.host),
    ["laptop"],
  );
  assert.equal(tables.hosts, undefined);
});

test("the dashboard shows a Hosts section when the store holds two hosts", async () => {
  const env = tempEnv({ hostLabel: "laptop" });
  seedProject(env, "alpha", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  seedRemote(env.db);
  const out = join(env.dir, "d.html");
  const result = await run(["dashboard", "--out", out, "--db", env.db, "--config", env.config], env);
  assert.equal(result.code, 0);
  const page = wholeDocument(readFileSync(out, "utf8"));
  assert.ok(page.includes('<section data-panel="hosts" id="hosts">'));
  assert.ok(page.includes("<td>workstation</td>"));
  assert.ok(page.includes("<td>laptop</td>"));
});

test("the dashboard has no Hosts section when the store holds one host", async () => {
  const env = tempEnv({ hostLabel: "laptop" });
  seedProject(env, "alpha", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  const out = join(env.dir, "d.html");
  const result = await run(["dashboard", "--out", out, "--db", env.db, "--config", env.config], env);
  assert.equal(result.code, 0);
  assert.ok(!wholeDocument(readFileSync(out, "utf8")).includes('id="hosts"'));
});

test("the cost figure of a remote session without requests is placed under the remote's host", () => {
  const env = tempEnv();
  seedProject(env, "alpha", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  const store = openStore(env.db);
  upsertSession(
    store,
    {
      sessionId: "remote-session-cost-only",
      tool: "claude_code",
      projectRoot: "/work/alpha",
      firstTs: "2026-10-05T12:00:00.000Z",
      lastTs: "2026-10-05T12:00:00.000Z",
      ccCostUsd: 3,
      ccModelUsage: JSON.stringify({ "claude-opus-5-5": { costUSD: 3 } }),
    },
    "remote:workstation",
  );
  store.close();
  assert.deepEqual(
    day(env.db).rows.map((r) => ({ host: r.host, model: r.model, cost: r.cost_usd })),
    [
      { host: "laptop", model: "claude-opus-5-5", cost: 4 },
      { host: "workstation", model: "unplaced", cost: 3 },
    ],
  );
});
