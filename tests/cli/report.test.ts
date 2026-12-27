import assert from "node:assert/strict";
import { test } from "node:test";
import { ingestFixtures, run, staleStorePrices, tempEnv } from "./rollup-helpers.js";

test("report prints a Markdown month: heading, totals line, a table of days and the projects", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const result = await run(["report", "--period", "2026-10", "--db", env.db, "--config", env.config], env);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^# Corlecti Meter — 2026-10 \(month, UTC\)/);
  assert.match(result.out, /API-equivalent/);
  assert.doesNotMatch(result.out, /spent/i);
  assert.match(result.out, /\| Day \| Cost \| Requests \| Prompts \|/);
  assert.match(result.out, /\| 2026-10-01 \| \$/);
  assert.match(result.out, /\| Project \| Cost \| Requests \|/);
  assert.match(result.out, /\| app \|/);
  assert.match(result.out, /\$13\.25/);
});

test("report defaults to the current month and is byte-stable under METER_NOW", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const argv = ["report", "--db", env.db, "--config", env.config];
  const first = await run(argv, env);
  const second = await run(argv, env);
  assert.match(first.out, /2026-10 \(month/);
  assert.equal(first.out, second.out);
});

test("report refuses a stale price version and a bad period", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const bad = await run(["report", "--period", "x", "--db", env.db, "--config", env.config], env);
  assert.equal(bad.code, 2);
  staleStorePrices(env);
  const stale = await run(["report", "--db", env.db, "--config", env.config], env);
  assert.equal(stale.code, 1);
  assert.match(stale.err, /meter reprice/);
});

test("report is listed in the usage text", async () => {
  const usage = await run(["--help"], tempEnv());
  assert.match(usage.out, /meter report/);
});

test("the heading of the last 30 days names both dates", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const result = await run(["query", "--period", "last30", "--db", env.db, "--config", env.config], env);
  assert.match(result.out, /^2026-09-10 to 2026-10-09 \(last 30 days, UTC\)/);
});
