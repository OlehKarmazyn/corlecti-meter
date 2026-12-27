import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { PeriodObject } from "../../src/contract/period.js";
import type { StatusObject } from "../../src/contract/status.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { openStore, upsertRequests, upsertSession } from "../../src/store/index.js";
import { run, tempEnv } from "../cli/rollup-helpers.js";

// Three sessions on claude-opus-5-5 (1M input tokens = $4.00 logged):
//   B (2026-10-05) cost-state $4  -> factor 1.00
//   A (2026-10-20) cost-state $10 -> factor 2.50
//   C (2026-10-08) no cost-state  -> priced at the factor of the 30 days ending 2026-10-08, which holds only B
function seed(dbPath: string): void {
  const store = openStore(dbPath);
  ensurePricingVersion(store);
  const usage = (usd: number) => JSON.stringify({ "claude-opus-5-5": { costUSD: usd } });
  const request = (sessionId: string, tsUtc: string) => ({
    tsUtc,
    tool: "claude_code",
    sessionId,
    model: "claude-opus-5-5",
    messageId: `msg_${sessionId}`,
    requestKey: `req_${sessionId}`,
    input: 1_000_000,
    projectRoot: "/work/app",
    cwd: "/work/app",
  });
  upsertRequests(store, [
    request("B", "2026-10-05T10:00:00.000Z"),
    request("A", "2026-10-20T10:00:00.000Z"),
    request("C", "2026-10-08T10:00:00.000Z"),
  ]);
  upsertSession(store, {
    sessionId: "B",
    tool: "claude_code",
    projectRoot: "/work/app",
    firstTs: "2026-10-05T10:00:00.000Z",
    lastTs: "2026-10-05T10:00:00.000Z",
    ccCostUsd: 4,
    ccModelUsage: usage(4),
  });
  upsertSession(store, {
    sessionId: "A",
    tool: "claude_code",
    projectRoot: "/work/app",
    firstTs: "2026-10-20T10:00:00.000Z",
    lastTs: "2026-10-20T10:00:00.000Z",
    ccCostUsd: 10,
    ccModelUsage: usage(10),
  });
  upsertSession(store, {
    sessionId: "C",
    tool: "claude_code",
    projectRoot: "/work/app",
    firstTs: "2026-10-08T10:00:00.000Z",
    lastTs: "2026-10-08T10:00:00.000Z",
  });
  store.close();
}

async function query(env: ReturnType<typeof tempEnv>, period: string): Promise<PeriodObject> {
  const result = await run(
    ["query", "--json", "--period", period, "--db", env.db, "--config", env.config],
    env,
  );
  assert.equal(result.code, 0, result.err);
  return JSON.parse(result.out);
}

function costOf(period: PeriodObject, date: string): number | null | undefined {
  return period.days.find((d) => d.date === date)?.cost_usd;
}

test("one day costs the same in the month, last7, last30 and today objects", async () => {
  const env = tempEnv();
  seed(env.db);
  const month = await query(env, "2026-10");
  const last7 = await query(env, "last7");
  const last30 = await query(env, "last30");
  assert.equal(costOf(month, "2026-10-08"), 4);
  assert.equal(costOf(last7, "2026-10-08"), 4);
  assert.equal(costOf(last30, "2026-10-08"), 4);
  const today = await run(
    ["query", "--json", "--period", "2026-10-08", "--db", env.db, "--config", env.config],
    env,
  );
  assert.equal(JSON.parse(today.out).totals.cost_usd, 4);
});

test("the published calibration block still describes the 30 days ending at the period's end", async () => {
  const env = tempEnv();
  seed(env.db);
  const month = await query(env, "2026-10");
  const last7 = await query(env, "last7");
  assert.equal(month.calibration.factor, 1.75);
  assert.equal(last7.calibration.factor, 1);
  assert.equal(month.calibration.window.to, "2026-11-01T00:00:00.000Z");
});

test("status.json last30 equals the last30 object even for sessions outside today and yesterday", async () => {
  const env = tempEnv();
  seed(env.db);
  // D: a session without cost-state on 2026-09-20, far from today's window but inside the last 30 days
  const store = openStore(env.db);
  upsertRequests(store, [
    {
      tsUtc: "2026-09-20T10:00:00.000Z",
      tool: "claude_code",
      sessionId: "D",
      model: "claude-opus-5-5",
      messageId: "msg_D",
      requestKey: "req_D",
      input: 1_000_000,
      projectRoot: "/work/app",
    },
  ]);
  upsertSession(store, {
    sessionId: "D",
    tool: "claude_code",
    projectRoot: "/work/app",
    firstTs: "2026-09-20T10:00:00.000Z",
    lastTs: "2026-09-20T10:00:00.000Z",
  });
  store.close();
  const last30 = await query(env, "last30");
  const out = join(env.dir, "status.json");
  const result = await run(["status", "--db", env.db, "--config", env.config, "--out", out], env);
  assert.equal(result.code, 0, result.err);
  const status: StatusObject = JSON.parse(readFileSync(out, "utf8"));
  assert.equal(last30.totals.cost_usd, 12);
  assert.equal(status.last30.cost_usd, last30.totals.cost_usd);
  assert.equal(status.last7.cost_usd, 8);
});
