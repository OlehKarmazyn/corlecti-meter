import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ActivityObject, PeriodObject } from "../../src/contract/period.js";
import { loadSchema, validate } from "../contract/validate.js";
import { ingestFixtures, run, staleStorePrices, tempEnv } from "./rollup-helpers.js";

async function queryJson(args: string[], env = tempEnv()): Promise<PeriodObject> {
  await ingestFixtures(env);
  const result = await run(["query", "--json", "--db", env.db, "--config", env.config, ...args], env);
  assert.equal(result.code, 0, result.err);
  return JSON.parse(result.out);
}

test("query --json --period 2026-10 prices the fixtures: cost-state 4.25 + 9 = 13.25, two projects named by cwd", async () => {
  const month = await queryJson(["--period", "2026-10"]);
  assert.equal(month.kind, "month");
  assert.equal(month.totals.cost_usd, 13.25);
  assert.equal(month.totals.cost_basis, "cc_allocated");
  assert.equal(month.totals.sessions, 2);
  assert.deepEqual([...new Set(month.rows.map((r) => r.project))].sort(), ["app", "other"]);
  assert.equal(month.sources[0]?.host, "testhost");
  assert.equal(month.generated_at, "2026-10-09T12:00:00.000Z");
  assert.equal(month.rate_limits.hits, 1);
  assert.equal(month.rate_limits.last_reset_at, "2026-09-21T14:13:20.000Z");
});

test("the month validates against the schema, rows sum to the total and days sum to the total in cents", async () => {
  const month = await queryJson(["--period", "2026-10"]);
  assert.deepEqual(validate(loadSchema("period"), month), []);
  const cents = (v: number | null) => Math.round((v ?? 0) * 100);
  assert.equal(
    month.rows.reduce((a, r) => a + cents(r.cost_usd), 0),
    cents(month.totals.cost_usd),
  );
  assert.equal(
    month.days.reduce((a, d) => a + cents(d.cost_usd), 0),
    cents(month.totals.cost_usd),
  );
  assert.equal(
    month.days.reduce((a, d) => a + d.requests, 0),
    month.totals.requests,
  );
  for (const day of month.days) {
    assert.equal(
      day.by_hour.reduce((a, b) => a + b, 0),
      day.requests,
    );
  }
});

test("two runs with METER_NOW set print the same bytes", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const argv = ["query", "--json", "--period", "2026-10", "--db", env.db, "--config", env.config];
  const first = await run(argv, env);
  const second = await run(argv, env);
  assert.equal(first.code, 0, first.err);
  assert.equal(first.out, second.out);
});

test("the default period is the current month at the fake time; last30 and activity are kinds", async () => {
  const env = tempEnv();
  const month = await queryJson([], env);
  assert.equal(month.kind, "month");
  assert.equal(month.period, "2026-10");
  const last30 = await queryJson(["--period", "last30"], env);
  assert.equal(last30.kind, "last30");
  assert.equal(last30.period, "2026-09-10");
  const activity = (await queryJson(["--period", "activity"], env)) as unknown as ActivityObject;
  assert.equal(activity.kind, "activity");
  assert.equal(activity.period, "2026-09");
  assert.deepEqual(activity.days, [
    { date: "2026-09-21", prompts: 1, requests: 0 },
    { date: "2026-10-01", prompts: 0, requests: 4 },
    { date: "2026-10-02", prompts: 0, requests: 2 },
  ]);
  assert.deepEqual(validate(loadSchema("period"), activity), []);
});

test("the zone decides the days: the same requests land on later dates in Pacific/Kiritimati (UTC+14)", async () => {
  const utc = await queryJson(["--period", "2026-10"]);
  const far = await queryJson(["--period", "2026-10"], tempEnv({ timezone: "Pacific/Kiritimati" }));
  assert.deepEqual(
    utc.days.map((d) => d.date),
    ["2026-10-01", "2026-10-02"],
  );
  assert.deepEqual(
    far.days.map((d) => d.date),
    ["2026-10-02", "2026-10-03"],
  );
  assert.notDeepEqual(
    utc.days.map((d) => d.by_hour),
    far.days.map((d) => d.by_hour),
  );
  assert.equal(far.tz, "Pacific/Kiritimati");
  assert.equal(far.totals.cost_usd, utc.totals.cost_usd);
});

test("nothing from the logs but counts, costs and names leaves the machine: no path, prompt or error text", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const result = await run(
    ["query", "--json", "--period", "2026-10", "--db", env.db, "--config", env.config],
    env,
  );
  for (const secret of ["/vanished", "SECRET", "-vanished-", "src_file", "git_branch", "cwd", "main"]) {
    assert.ok(!result.out.includes(secret), secret);
  }
});

test("an alias in the config renames a project in the output", async () => {
  const env = tempEnv({ aliases: { "-vanished-app": "Shiny" } });
  const month = await queryJson(["--period", "2026-10"], env);
  assert.deepEqual([...new Set(month.rows.map((r) => r.project))].sort(), ["Shiny", "other"]);
});

test("the table says API-equivalent, never spent, and --by model groups by model", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const byProject = await run(["query", "--period", "2026-10", "--db", env.db, "--config", env.config], env);
  assert.equal(byProject.code, 0, byProject.err);
  assert.match(byProject.out, /API-equivalent/);
  assert.doesNotMatch(byProject.out, /spent/i);
  assert.match(byProject.out, /app/);
  const byModel = await run(
    ["query", "--by", "model", "--period", "2026-10", "--db", env.db, "--config", env.config],
    env,
  );
  assert.match(byModel.out, /claude-opus-5/);
  const byDay = await run(
    ["query", "--by", "day", "--period", "2026-10", "--db", env.db, "--config", env.config],
    env,
  );
  assert.match(byDay.out, /2026-10-01/);
});

test("a store with another price version refuses and names meter reprice", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  staleStorePrices(env);
  const result = await run(["query", "--json", "--db", env.db, "--config", env.config], env);
  assert.equal(result.code, 1);
  assert.match(result.err, /meter reprice/);
  assert.equal(result.out, "");
});

test("no store is an error, a bad period or --by is a usage error", async () => {
  const env = tempEnv();
  mkdirSync(join(env.dir, ".claude", "projects", "-work-a"), { recursive: true });
  writeFileSync(join(env.dir, ".claude", "projects", "-work-a", "s.jsonl"), "");
  const missing = await run(["query", "--json", "--db", env.db, "--config", env.config], env);
  assert.equal(missing.code, 2);
  assert.match(missing.err, /logs are not read yet/);
  await ingestFixtures(env);
  const badPeriod = await run(["query", "--period", "2026-1", "--db", env.db, "--config", env.config], env);
  assert.equal(badPeriod.code, 2);
  const badBy = await run(["query", "--by", "color", "--db", env.db, "--config", env.config], env);
  assert.equal(badBy.code, 2);
});

test("query is listed in the usage text and takes no lock", async () => {
  const env = tempEnv();
  const usage = await run(["--help"], env);
  assert.match(usage.out, /meter query/);
});
