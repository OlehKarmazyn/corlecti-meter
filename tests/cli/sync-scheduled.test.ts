import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { type LimitsDeps, limitsCommand } from "../../src/cli/limits.js";
import { status } from "../../src/cli/status.js";
import { syncCommand } from "../../src/cli/sync.js";
import { openStore } from "../../src/store/index.js";

// `meter sync --scheduled`, the launchd job that wakes every few minutes: the full sync once per `service.intervalSeconds`
// (default 15 minutes), the limits only in between, and nothing at all (not a line in the log) when nothing is due. In the last
// quarter hour before the weekly reset the usage endpoint is asked every 4 minutes instead of every 10, so the week's final
// figure is caught. The endpoint and the Keychain are fakes.

const LOCAL = resolve("tests/fixtures/claude-code");

interface Env {
  dir: string;
  db: string;
  config: string;
  status: string;
}

function tempEnv(config: Record<string, unknown>): Env {
  const dir = mkdtempSync(join(tmpdir(), "meter-scheduled-"));
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify({ timezone: "UTC", claudeDir: LOCAL, ...config }));
  return { dir, db: join(dir, "store", "m.db"), config: path, status: join(dir, "status.json") };
}

interface Endpoint {
  /** the clock of each fetch, as `run` set it */
  fetches: string[];
  now: string;
  /** seconds since boot the job sees; a day unless a test sets it */
  uptime: number;
  deps: LimitsDeps;
}

function endpoint(): Endpoint {
  const fake: Endpoint = { fetches: [], now: "", uptime: 86400, deps: {} };
  fake.deps = {
    limitsFetch: async () => {
      fake.fetches.push(fake.now);
      return new Response(
        JSON.stringify({
          five_hour: { utilization: 12, resets_at: "2026-12-16T22:00:00+00:00" },
          seven_day: { utilization: 93, resets_at: "2026-12-16T20:00:00+00:00" },
        }),
        { status: 200 },
      );
    },
    readClaudeToken: async () => ({ state: "ok", token: "cc_test_fake_token" }),
  };
  return fake;
}

async function run(
  argv: string[],
  env: Env,
  fake: Endpoint,
  now: string,
): Promise<{ code: number; out: string; err: string }> {
  fake.now = now;
  let out = "";
  let err = "";
  const code = await main(
    [...argv, "--db", env.db, "--config", env.config],
    {
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
      env: { HOME: env.dir, METER_LOCK_DIR: env.dir, METER_STATUS: env.status, METER_NOW: now },
    },
    [syncCommand({ ...fake.deps, uptimeSeconds: () => fake.uptime }), limitsCommand(fake.deps), status],
  );
  return { code, out, err };
}

function lastSyncAt(env: Env): string | null {
  const store = openStore(env.db);
  const row = store.db.prepare("SELECT value FROM meta WHERE key = 'last_sync_at'").get();
  store.close();
  return row === undefined ? null : String(row.value);
}

const LIMITS_ON = { limits: { enabled: true, oauthUsage: true } };

test("the first scheduled run (no store yet) is the full sync and starts the job's clock", async () => {
  const env = tempEnv(LIMITS_ON);
  const fake = endpoint();
  const result = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:00:00Z");
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^ingest: /m);
  assert.match(result.out, /^sync: started 2026-12-16T12:00:00.000Z, took /m);
  assert.equal(lastSyncAt(env), "2026-12-16T12:00:00.000Z");
  assert.deepEqual(fake.fetches, ["2026-12-16T12:00:00Z"]);
});

test("five minutes later nothing is due: no fetch, no line, status.json not rewritten", async () => {
  const env = tempEnv(LIMITS_ON);
  const fake = endpoint();
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:00:00Z");
  const written = statSync(env.status).mtimeMs;
  const result = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:05:00Z");
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "");
  assert.equal(result.err, "");
  assert.deepEqual(fake.fetches, ["2026-12-16T12:00:00Z"]);
  assert.equal(statSync(env.status).mtimeMs, written);
});

test("after an update whose price table changes no figure, the next tick is the full sync, before the hour is over", async () => {
  const env = tempEnv({});
  const fake = endpoint();
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:00:00Z");
  const store = openStore(env.db);
  store.db.exec("DELETE FROM pricing WHERE model = 'claude-opus-5-6'");
  store.db.exec("UPDATE meta SET value = '2026-11-13' WHERE key = 'pricing_version'");
  store.close();
  const result = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:05:00Z");
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^ingest: /m);
  assert.equal(lastSyncAt(env), "2026-12-16T12:05:00.000Z");
});

test("an update with new models makes one full sync, not one per tick, also with the source switched off", async () => {
  const env = tempEnv({});
  const fake = endpoint();
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:00:00Z");
  const store = openStore(env.db);
  store.db.exec("DELETE FROM pricing WHERE model = 'claude-opus-5-6'");
  store.db.exec("UPDATE meta SET value = '2026-11-13' WHERE key = 'pricing_version'");
  store.close();
  writeFileSync(env.config, '{"timezone":"UTC","sources":{"claudeCode":{"enabled":false}}}');
  const first = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:05:00Z");
  assert.match(first.out, /^ingest: source disabled/m);
  const second = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:10:00Z");
  assert.equal(second.out + second.err, "");
});

test("an update with new models makes one full sync, not one per tick, also without Claude Code's folder", async () => {
  const env = tempEnv({});
  const fake = endpoint();
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:00:00Z");
  const store = openStore(env.db);
  store.db.exec("DELETE FROM pricing WHERE model = 'claude-opus-5-6'");
  store.db.exec("UPDATE meta SET value = '2026-11-13' WHERE key = 'pricing_version'");
  store.close();
  writeFileSync(env.config, JSON.stringify({ timezone: "UTC", claudeDir: join(env.dir, "gone") }));
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:05:00Z");
  const second = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:10:00Z");
  assert.equal(second.out + second.err, "");
});

test("ten minutes after the last fetch the job reads the limits only and rewrites status.json, without an ingest", async () => {
  const env = tempEnv(LIMITS_ON);
  const fake = endpoint();
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:00:00Z");
  const result = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:10:00Z");
  assert.equal(result.code, 0, result.err);
  assert.doesNotMatch(result.out, /^ingest: /m);
  assert.match(result.out, /^limits: 7d 93% · 5h 12%$/m);
  assert.match(result.out, /^sync: limits only, started 2026-12-16T12:10:00.000Z, took /m);
  assert.deepEqual(fake.fetches, ["2026-12-16T12:00:00Z", "2026-12-16T12:10:00Z"]);
  const written = JSON.parse(readFileSync(env.status, "utf8")) as { generatedAt: string };
  assert.equal(written.generatedAt, "2026-12-16T12:10:00.000Z");
  assert.equal(lastSyncAt(env), "2026-12-16T12:00:00.000Z", "a limits-only run does not move the clock");
});

test("the full sync comes back once the interval has passed, a minute early at most", async () => {
  const env = tempEnv(LIMITS_ON);
  const fake = endpoint();
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:00:00Z");
  const early = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:13:59Z");
  assert.doesNotMatch(early.out, /^ingest: /m);
  const due = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:14:00Z");
  assert.match(due.out, /^ingest: /m);
  assert.equal(lastSyncAt(env), "2026-12-16T12:14:00.000Z");
});

test("service.intervalSeconds sets how often the full sync runs", async () => {
  const env = tempEnv({ ...LIMITS_ON, service: { intervalSeconds: 1800 } });
  const fake = endpoint();
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:00:00Z");
  const early = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:15:00Z");
  assert.doesNotMatch(early.out, /^ingest: /m);
  const due = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:30:00Z");
  assert.match(due.out, /^ingest: /m);
});

test("a manual sync is always the full one and restarts the job's clock", async () => {
  const env = tempEnv(LIMITS_ON);
  const fake = endpoint();
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:00:00Z");
  const manual = await run(["sync"], env, fake, "2026-12-16T12:05:00Z");
  assert.match(manual.out, /^ingest: /m);
  assert.equal(lastSyncAt(env), "2026-12-16T12:05:00.000Z");
  const scheduled = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:15:00Z");
  assert.doesNotMatch(
    scheduled.out,
    /^ingest: /m,
    "10 minutes after the manual sync the full one is not due",
  );
});

test("in the last quarter hour before the weekly reset the endpoint is asked every 4 minutes, not every 10", async () => {
  const env = tempEnv(LIMITS_ON);
  const fake = endpoint();
  // the week resets at 20:00 UTC (21:00 in Warsaw)
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T19:40:00Z");
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T19:44:00Z"); // 16 min left, 4 min since: the 10-min wait holds
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T19:46:00Z"); // 14 min left, 6 min since: asked
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T19:49:00Z"); // 3 min since: not yet
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T19:51:00Z"); // asked
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T19:56:00Z"); // asked
  assert.deepEqual(fake.fetches, [
    "2026-12-16T19:40:00Z",
    "2026-12-16T19:46:00Z",
    "2026-12-16T19:51:00Z",
    "2026-12-16T19:56:00Z",
  ]);
});

test("the last reading before the reset stays in the week it was read for, whenever it is published", async () => {
  const env = tempEnv(LIMITS_ON);
  const fake = endpoint();
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T19:56:00Z");
  const store = openStore(env.db);
  const row = store.db
    .prepare("SELECT utilization, resets_at FROM limit_snapshots WHERE window = 'seven_day'")
    .get() as { utilization: number; resets_at: string };
  store.close();
  assert.deepEqual({ ...row }, { utilization: 93, resets_at: "2026-12-16T20:00:00.000Z" });
});

test("with the limits module off, a run between two full syncs does nothing at all", async () => {
  const env = tempEnv({ limits: { enabled: false } });
  const fake = endpoint();
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:00:00Z");
  const result = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:10:00Z");
  assert.equal(result.code, 0);
  assert.equal(result.out, "");
  assert.deepEqual(fake.fetches, []);
});

test("a scheduled dry run is the full dry run and writes nothing", async () => {
  const env = tempEnv(LIMITS_ON);
  const fake = endpoint();
  const result = await run(["sync", "--scheduled", "--dry-run"], env, fake, "2026-12-16T12:00:00Z");
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^ingest: dry run: /m);
  assert.deepEqual(fake.fetches, []);
});

test("a failing endpoint is not asked again on every tick: the wait counts from the last ask, whatever came back", async () => {
  const env = tempEnv({ ...LIMITS_ON, service: { intervalSeconds: 3600 } });
  const fake = endpoint();
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:00:00Z");
  fake.deps.limitsFetch = async () => {
    fake.fetches.push(fake.now);
    return new Response("slow down", { status: 429 });
  };
  const failed = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:10:00Z");
  assert.equal(failed.code, 1);
  const tick = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:15:00Z");
  assert.equal(tick.out, "");
  assert.equal(tick.err, "");
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:20:00Z");
  assert.deepEqual(fake.fetches, ["2026-12-16T12:00:00Z", "2026-12-16T12:10:00Z", "2026-12-16T12:20:00Z"]);
});

test("a tick half a minute short of the wait still asks, so a 5-minute job reads every 10 minutes, not every 15", async () => {
  const env = tempEnv(LIMITS_ON);
  const fake = endpoint();
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:00:20Z");
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:10:00Z");
  assert.deepEqual(fake.fetches, ["2026-12-16T12:00:20Z", "2026-12-16T12:10:00Z"]);
});

test("the request Sync now leaves beside the lock makes the next run the full sync, which removes it", async () => {
  const env = tempEnv(LIMITS_ON);
  const fake = endpoint();
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:00:00Z");
  writeFileSync(join(env.dir, "sync-now"), "");
  const asked = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:05:00Z");
  assert.match(asked.out, /^ingest: /m);
  assert.equal(existsSync(join(env.dir, "sync-now")), false);
  const next = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:06:00Z");
  assert.equal(next.out, "");
});

test("in the first three minutes after boot the job leaves the full sync to its next tick", async () => {
  const env = tempEnv(LIMITS_ON);
  const fake = endpoint();
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:00:00Z");
  fake.uptime = 60;
  const atLogin = await run(["sync", "--scheduled"], env, fake, "2026-12-16T13:00:00Z");
  assert.equal(atLogin.code, 0, atLogin.err);
  assert.doesNotMatch(atLogin.out, /^ingest: /m);
  assert.equal(lastSyncAt(env), "2026-12-16T12:00:00.000Z");
  fake.uptime = 360;
  const nextTick = await run(["sync", "--scheduled"], env, fake, "2026-12-16T13:05:00Z");
  assert.match(nextTick.out, /^ingest: /m);
  assert.equal(lastSyncAt(env), "2026-12-16T13:05:00.000Z");
});

test("the first read of all is not held back after boot: setup has just promised it", async () => {
  const env = tempEnv(LIMITS_ON);
  const fake = endpoint();
  fake.uptime = 60;
  const result = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:00:00Z");
  assert.match(result.out, /^ingest: /m);
  assert.equal(lastSyncAt(env), "2026-12-16T12:00:00.000Z");
});

test("a Sync now request is not held back after boot", async () => {
  const env = tempEnv(LIMITS_ON);
  const fake = endpoint();
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:00:00Z");
  writeFileSync(join(env.dir, "sync-now"), "");
  fake.uptime = 30;
  const result = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:10:00Z");
  assert.match(result.out, /^ingest: /m);
  assert.equal(lastSyncAt(env), "2026-12-16T12:10:00.000Z");
});

test("a tick that cannot count because a price changed ends the job log with the command for it", async () => {
  const env = tempEnv(LIMITS_ON);
  const fake = endpoint();
  await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:00:00Z");
  const store = openStore(env.db);
  store.db.exec("UPDATE pricing SET output = output + 1 WHERE model = 'claude-sonnet-5-5'");
  store.db.exec("UPDATE meta SET value = '2026-11-13' WHERE key = 'pricing_version'");
  store.close();
  // due for the limits alone: eleven minutes later the endpoint is asked again
  const result = await run(["sync", "--scheduled"], env, fake, "2026-12-16T12:11:00Z");
  assert.equal(result.code, 1, result.out);
  assert.match(result.out, /^sync: limits only, /m);
  assert.match(
    result.err.trimEnd().split("\n").at(-1) ?? "",
    /^status: store prices are version 2026-11-13 .*run `meter reprice`/,
  );
});
