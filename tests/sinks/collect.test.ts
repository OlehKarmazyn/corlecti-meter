import assert from "node:assert/strict";
import { test } from "node:test";
import { PricingVersionMismatchError } from "../../src/pricing/version.js";
import { collectPeriods } from "../../src/sinks/corlecti-map/collect.js";
import { openReader } from "../../src/store/sources.js";
import { ingestFixtures, seedProject, staleStorePrices, tempEnv } from "../cli/rollup-helpers.js";

const NOW = "2026-10-09T12:00:00.000Z";
const config = { timezone: "UTC", hostLabel: "testhost", aliases: {}, groups: {} };

async function reader() {
  const env = tempEnv();
  await ingestFixtures(env);
  const opened = openReader(env.db);
  assert.ok(opened);
  return { env, reader: opened };
}

test("collect: the periods are Today, 7 days, 30 days, the months with usage of the current and previous month, and Activity", async () => {
  const { reader: r } = await reader();
  const periods = collectPeriods(r, config, { now: NOW, home: "/home/x" });
  r.close();
  assert.deepEqual(
    periods.map((p) => p.key),
    ["today", "last7", "last30", "month:2026-09", "month:2026-10", "activity"],
  );
  assert.deepEqual(
    periods.map((p) => p.object.kind),
    ["today", "last7", "last30", "month", "month", "activity"],
  );
  const last30 = periods.find((p) => p.key === "last30")?.object;
  assert.ok(last30 && last30.kind !== "activity");
  assert.equal(last30.totals.cost_usd, 13.25);
});

test("collect: a month older than the previous one is never collected, and an empty previous month is skipped", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  seedProject(env, "august", { tsUtc: "2026-08-20T10:00:00.000Z", input: 1_000 });
  const r = openReader(env.db);
  assert.ok(r);
  const october = collectPeriods(r, config, { now: NOW, home: "/home/x" });
  const march = collectPeriods(r, config, { now: "2027-03-09T12:00:00.000Z", home: "/home/x" });
  r.close();
  assert.deepEqual(
    october.filter((p) => p.key.startsWith("month:")).map((p) => p.key),
    ["month:2026-09", "month:2026-10"],
  );
  assert.deepEqual(
    march.map((p) => p.key),
    ["today", "last7", "last30", "activity"],
  );
});

test("collect: the same day costs the same in last7 and in last30", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  seedProject(env, "recent", { tsUtc: "2026-10-08T10:00:00.000Z", input: 1_000_000 });
  const r = openReader(env.db);
  assert.ok(r);
  const periods = collectPeriods(r, config, { now: NOW, home: "/home/x" });
  r.close();
  const last7 = periods.find((p) => p.key === "last7")?.object;
  const last30 = periods.find((p) => p.key === "last30")?.object;
  assert.ok(last7 && last30 && last7.kind !== "activity" && last30.kind !== "activity");
  assert.ok(last7.days.length > 0);
  for (const d of last7.days) {
    assert.equal(last30.days.find((x) => x.date === d.date)?.cost_usd, d.cost_usd, d.date);
  }
});

test("collect: a stale price version refuses (PricingVersionMismatchError) instead of publishing old costs", async () => {
  const { env, reader: r } = await reader();
  r.close();
  staleStorePrices(env);
  const stale = openReader(env.db);
  assert.ok(stale);
  assert.throws(
    () => collectPeriods(stale, config, { now: NOW, home: "/home/x" }),
    PricingVersionMismatchError,
  );
  stale.close();
});
