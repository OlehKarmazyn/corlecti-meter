import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { StatusObject } from "../../src/contract/status.js";
import { loadSchema, validate } from "../contract/validate.js";
import { ingestFixtures, run, seedProject, staleStorePrices, tempEnv } from "./rollup-helpers.js";

function statusArgs(env: ReturnType<typeof tempEnv>, out: string, extra: string[] = []): string[] {
  return ["status", "--db", env.db, "--config", env.config, "--out", out, ...extra];
}

test("status writes a file that validates against status.v1.schema.json", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const out = join(env.dir, "status.json");
  const result = await run(statusArgs(env, out), env);
  assert.equal(result.code, 0, result.err);
  const status: StatusObject = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual(validate(loadSchema("status"), status), []);
  assert.equal(status.generatedAt, "2026-10-09T12:00:00.000Z");
  assert.equal(status.last30.cost_usd, 13.25);
  assert.equal(status.last7.cost_usd, 0);
  assert.equal(status.today.cost_usd, 0);
  assert.equal(status.lastIngestAt, "2026-10-09T11:00:00.000Z");
  assert.equal(status.lastPublishAt, null);
  assert.equal(status.mapUrl, null);
  assert.equal(status.valueMultiple, null);
  assert.equal(status.rateLimit, null);
  assert.deepEqual(
    readdirSync(env.dir).filter((f) => f.includes(".tmp")),
    [],
  );
});

test("status --dry-run prints the same valid JSON, writes nothing and creates no directory", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const out = join(env.dir, "not-yet", "status.json");
  const dry = await run(statusArgs(env, out, ["--dry-run"]), env);
  assert.equal(dry.code, 0, dry.err);
  const printed = JSON.parse(dry.out);
  assert.deepEqual(validate(loadSchema("status"), printed), []);
  assert.equal(existsSync(join(env.dir, "not-yet")), false);
  const real = await run(statusArgs(env, join(env.dir, "status.json")), env);
  assert.equal(real.code, 0, real.err);
  assert.deepEqual(JSON.parse(readFileSync(join(env.dir, "status.json"), "utf8")), printed);
});

test("status creates the directory of --out and replaces an existing file whole", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const dir = join(env.dir, "nested");
  mkdirSync(dir);
  const out = join(dir, "status.json");
  await run(statusArgs(env, out), env, "2026-10-09T12:00:00Z");
  await run(statusArgs(env, out), env, "2026-10-09T13:00:00Z");
  assert.equal(JSON.parse(readFileSync(out, "utf8")).generatedAt, "2026-10-09T13:00:00.000Z");
});

test("a recent 429 shows as rateLimit, the plan price gives valueMultiple, a board gives mapUrl", async () => {
  const env = tempEnv({ planPriceUsd: 26.5, publish: { boardId: "brd_1" } });
  await ingestFixtures(env);
  const out = join(env.dir, "status.json");
  const result = await run(statusArgs(env, out), env, "2026-10-05T12:00:00Z");
  assert.equal(result.code, 0, result.err);
  const status: StatusObject = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual(status.rateLimit, {
    hits: 1,
    lastAt: "2026-10-01T10:10:00.000Z",
    resetsAt: "2026-09-21T14:13:20.000Z",
  });
  assert.equal(status.valueMultiple, 0.5);
  assert.equal(status.mapUrl, "https://map.corlecti.com/board/brd_1");
});

test("without a store status still writes zeros and the warning no store, so the menu bar does not go blank", async () => {
  const env = tempEnv();
  const out = join(env.dir, "status.json");
  const result = await run(statusArgs(env, out), env);
  assert.equal(result.code, 0, result.err);
  const status: StatusObject = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual(validate(loadSchema("status"), status), []);
  assert.deepEqual(status.today, {
    cost_usd: 0,
    requests: 0,
    prompts: 0,
    tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
    sessions: 0,
    unpriced_tokens: 0,
    top_projects: [],
    top_models: [],
  });
  assert.equal(status.lastIngestAt, null);
  assert.deepEqual(status.warnings, ["no store"]);
});

test("a stale price version refuses (exit 1, names meter reprice) and leaves the old file alone", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const out = join(env.dir, "status.json");
  await run(statusArgs(env, out), env);
  const before = readFileSync(out, "utf8");
  staleStorePrices(env);
  const result = await run(statusArgs(env, out), env, "2026-10-09T15:00:00Z");
  assert.equal(result.code, 1);
  assert.match(result.err, /meter reprice/);
  assert.equal(readFileSync(out, "utf8"), before);
});

test("--out must be an absolute path", async () => {
  const env = tempEnv();
  const result = await run(statusArgs(env, "status.json"), env);
  assert.equal(result.code, 2);
});

test("status is listed in the usage text", async () => {
  const usage = await run(["--help"], tempEnv());
  assert.match(usage.out, /meter status/);
});

test("a history shorter than the window before: status.json gives no percentage and keeps what that window cost", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  // the store starts on 1 October; on the 9th the window before the last 7 days is 26 September to 2 October
  const dry = await run(statusArgs(env, join(env.dir, "s.json"), ["--dry-run"]), env, "2026-10-09T12:00:00Z");
  const status: StatusObject = JSON.parse(dry.out);
  assert.deepEqual(status.last7.trend, { previous_cost_usd: 13.25, cost_change_pct: null });
});

test("status --dry-run on the fixture store prints the real values of every window", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const dry = await run(statusArgs(env, join(env.dir, "s.json"), ["--dry-run"]), env, "2026-10-02T18:00:00Z");
  assert.equal(dry.code, 0, dry.err);
  const status: StatusObject = JSON.parse(dry.out);
  assert.equal(dry.out.split('"top_models"').length - 1, 3);
  assert.deepEqual(validate(loadSchema("status"), status), []);
  assert.equal(status.today.sessions, 1);
  assert.deepEqual(status.today.top_models, [{ name: "claude-opus-5", cost_usd: 9, requests: 2 }]);
  assert.deepEqual(
    status.today.by_hour,
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  );
  assert.equal("trend" in status.today, false);
  assert.equal(status.last7.sessions, 2);
  assert.equal(status.last7.unpriced_tokens, 390);
  assert.deepEqual(status.last7.top_models, [
    { name: "claude-opus-5", cost_usd: 13.25, requests: 5 },
    { name: "claude-mystery-9", cost_usd: null, requests: 1 },
  ]);
  assert.deepEqual(status.last7.daily, [
    { date: "2026-10-01", cost_usd: 4.25 },
    { date: "2026-10-02", cost_usd: 9 },
  ]);
  assert.equal("by_hour" in status.last7, false);
  // the fixture's prompt of 21 September is before the first day with usage: a rolling window does not count it
  assert.deepEqual(status.last30.daily, [
    { date: "2026-10-01", cost_usd: 4.25 },
    { date: "2026-10-02", cost_usd: 9 },
  ]);
  assert.equal(status.last30.prompts, 0);
  assert.equal(status.last7.prompts, 0);
});

test("status lists at most 5 top projects per window, most expensive first", async () => {
  const env = tempEnv();
  for (const [i, name] of ["p1", "p2", "p3", "p4", "p5", "p6", "p7"].entries()) {
    seedProject(env, name, { tsUtc: "2026-10-02T10:00:00.000Z", input: (i + 1) * 1_000_000 });
  }
  const dry = await run(statusArgs(env, join(env.dir, "s.json"), ["--dry-run"]), env, "2026-10-02T18:00:00Z");
  const status: StatusObject = JSON.parse(dry.out);
  assert.deepEqual(status.last7.top_projects, [
    { name: "p7", cost_usd: 28, requests: 1 },
    { name: "p6", cost_usd: 24, requests: 1 },
    { name: "p5", cost_usd: 20, requests: 1 },
    { name: "p4", cost_usd: 16, requests: 1 },
    { name: "p3", cost_usd: 12, requests: 1 },
  ]);
});
