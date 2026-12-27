import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { openStore } from "../../src/store/index.js";
import { writeLimitSnapshot } from "../../src/store/limits.js";
import { validate } from "../contract/validate.js";

// status.json after a grant: the window's figure is the level, the grant is listed under `limits.grants`, and the pace
// warning runs on consumption. The week resets 12 Dec 12:00 UTC (started 5 Dec 12:00); the clock is 9 Dec 12:00.

const RESET = "2026-12-12T12:00:00.000Z";

async function grantStatus(readings: [string, number][]): Promise<Record<string, unknown>> {
  const dir = mkdtempSync(join(tmpdir(), "meter-status-grants-"));
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ timezone: "UTC" }));
  const store = openStore(join(dir, "m.db"));
  ensurePricingVersion(store);
  for (const [at, pct] of readings) {
    writeLimitSnapshot(store, at, [{ window: "seven_day", utilization: pct, resetsAt: RESET }]);
  }
  store.close();
  let err = "";
  const out = join(dir, "s.json");
  const code = await main(["status", "--out", out, "--db", join(dir, "m.db"), "--config", config], {
    out: () => {},
    err: (text) => {
      err += text;
    },
    env: { HOME: dir, METER_LOCK_DIR: dir, METER_NOW: "2026-12-09T12:00:00Z" },
  });
  assert.equal(code, 0, err);
  return JSON.parse(readFileSync(out, "utf8")) as Record<string, unknown>;
}

test("grants: status.json shows the level and lists the grant; the file validates", async () => {
  const file = await grantStatus([
    ["2026-12-06T12:00:00.000Z", 10],
    ["2026-12-09T09:00:00.000Z", 70],
    ["2026-12-09T10:00:00.000Z", 20],
    ["2026-12-09T11:00:00.000Z", 22],
  ]);
  const limits = file.limits as Record<string, unknown>;
  assert.deepEqual(limits.windows, [
    { window: "seven_day", utilization: 22, resetsAt: RESET, source: "oauth" },
  ]);
  assert.deepEqual(limits.grants, [
    { window: "seven_day", at: "2026-12-09T10:00:00.000Z", beforePct: 70, afterPct: 20 },
  ]);
  const schema = JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8"));
  assert.deepEqual(validate(schema, file), []);
  assert.ok(JSON.stringify(schema).includes('"grants"'), "the schema describes grants");
});

test("grants: the pace warning runs on consumption: 70 used, 50 given back, 22 now (72 over 95 h) does not warn by 168 h", async () => {
  // consumption 72 at hour 95 (last reading 11:00): pace 72 / 95; 95 + 78 * 95 / 72 = 197.9 h, after the reset
  const file = await grantStatus([
    ["2026-12-06T12:00:00.000Z", 10],
    ["2026-12-09T09:00:00.000Z", 70],
    ["2026-12-09T10:00:00.000Z", 20],
    ["2026-12-09T11:00:00.000Z", 22],
  ]);
  assert.notEqual((file.limits as { forecast?: { verdict: string } }).forecast?.verdict, "short");
});

test("grants: status.json has no grants key without a grant", async () => {
  const file = await grantStatus([
    ["2026-12-06T12:00:00.000Z", 10],
    ["2026-12-09T11:00:00.000Z", 30],
  ]);
  assert.equal("grants" in (file.limits as object), false);
});
