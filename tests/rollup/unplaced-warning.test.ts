import assert from "node:assert/strict";
import { test } from "node:test";
import type { PeriodObject } from "../../src/contract/period.js";
import type { StatusObject } from "../../src/contract/status.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { openStore, upsertRequests, upsertSession } from "../../src/store/index.js";
import { run, tempEnv } from "../cli/rollup-helpers.js";

// One placed session (2026-10-05, cost-state $4.00) and two sessions that have a cost-state but no request and no
// timestamp: their $3.33 and $1.00 cannot be put on any day.
function seed(dbPath: string): void {
  const store = openStore(dbPath);
  ensurePricingVersion(store);
  upsertRequests(store, [
    {
      tsUtc: "2026-10-05T10:00:00.000Z",
      tool: "claude_code",
      sessionId: "placed",
      model: "claude-opus-5-5",
      messageId: "msg_placed",
      requestKey: "req_placed",
      input: 1_000_000,
      projectRoot: "/work/app",
      cwd: "/work/app",
    },
  ]);
  upsertSession(store, {
    sessionId: "placed",
    tool: "claude_code",
    projectRoot: "/work/app",
    firstTs: "2026-10-05T10:00:00.000Z",
    lastTs: "2026-10-05T10:00:00.000Z",
    ccCostUsd: 4,
    ccModelUsage: JSON.stringify({ "claude-opus-5-5": { costUSD: 4 } }),
  });
  upsertSession(store, { sessionId: "orphan-1", tool: "claude_code", ccCostUsd: 3.33 });
  upsertSession(store, { sessionId: "orphan-2", tool: "claude_code", ccCostUsd: 1 });
  store.close();
}

async function query(period: string): Promise<PeriodObject> {
  const env = tempEnv();
  seed(env.db);
  const result = await run(
    ["query", "--json", "--period", period, "--db", env.db, "--config", env.config],
    env,
  );
  assert.equal(result.code, 0, result.err);
  return JSON.parse(result.out);
}

test("a cost-state that cannot be placed is named in the warnings of a month, with count and dollars, and no session id", async () => {
  const month = await query("2026-10");
  const warnings = month.warnings ?? [];
  assert.ok(
    warnings.some((w) => /2 sessions/.test(w) && /\$4\.33/.test(w) && /not placed/.test(w)),
    warnings.join(" | "),
  );
  assert.ok(!warnings.some((w) => /orphan/.test(w)), "a session id is never published");
  assert.equal(month.totals.cost_usd, 4, "the unplaced dollars are not guessed into a day");
});

test("every usage period carries the unplaced warning, including a day without usage", async () => {
  for (const period of ["2026-09", "last7", "2026-10-05"]) {
    const result = await query(period);
    assert.ok(
      (result.warnings ?? []).some((w) => /not placed/.test(w)),
      `${period}: ${result.warnings}`,
    );
  }
});

test("status.json carries the unplaced warning", async () => {
  const env = tempEnv();
  seed(env.db);
  const result = await run(["status", "--dry-run", "--db", env.db, "--config", env.config], env);
  assert.equal(result.code, 0, result.err);
  const status: StatusObject = JSON.parse(result.out);
  assert.ok(
    status.warnings.some((w) => /2 sessions/.test(w) && /not placed/.test(w)),
    status.warnings.join(" | "),
  );
});
