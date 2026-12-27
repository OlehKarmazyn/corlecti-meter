import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { type LimitsDeps, limitsCommand } from "../../src/cli/limits.js";
import { status } from "../../src/cli/status.js";
import { syncCommand } from "../../src/cli/sync.js";
import type { ClaudeCodeToken } from "../../src/secrets/index.js";
import { openStore } from "../../src/store/index.js";
import { validate } from "../contract/validate.js";

// `meter sync` and `meter limits` with the limits module, end to end on a temp store. The usage endpoint and the Keychain
// are injected; the token is a fake (`cc_test_fake_token`) and must never reach stdout, stderr, status.json or the store.

const LOCAL = resolve("tests/fixtures/claude-code");
const TOKEN = "cc_test_fake_token";

interface Env {
  dir: string;
  db: string;
  config: string;
  status: string;
}

function tempEnv(limits: unknown): Env {
  const dir = mkdtempSync(join(tmpdir(), "meter-plan-cli-"));
  const config = join(dir, "config.json");
  writeFileSync(
    config,
    JSON.stringify(limits === undefined ? { timezone: "UTC" } : { timezone: "UTC", limits }),
  );
  return { dir, db: join(dir, "store", "m.db"), config, status: join(dir, "status.json") };
}

interface Seen {
  fetches: number;
  reads: number;
}

function fakes(answer: () => Response, token: ClaudeCodeToken = { state: "ok", token: TOKEN }) {
  const seen: Seen = { fetches: 0, reads: 0 };
  const deps: LimitsDeps = {
    limitsFetch: async () => {
      seen.fetches++;
      return answer();
    },
    readClaudeToken: async () => {
      seen.reads++;
      return token;
    },
  };
  return { seen, deps };
}

const OK = (): Response =>
  new Response(
    JSON.stringify({
      five_hour: { utilization: 12, resets_at: "2026-12-01T15:00:00+00:00" },
      seven_day: { utilization: 63, resets_at: "2026-12-05T09:00:00+00:00" },
      seven_day_opus: null,
      iguana_necktie: null,
    }),
    { status: 200 },
  );

async function run(
  argv: string[],
  env: Env,
  deps: LimitsDeps,
  now = "2026-12-01T12:00:00Z",
): Promise<{ code: number; out: string; err: string }> {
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
    [syncCommand(deps), limitsCommand(deps), status],
  );
  return { code, out, err };
}

function snapshots(env: Env): { fetched_at: string; window: string; utilization: number }[] {
  const store = openStore(env.db);
  const rows = store.db
    .prepare("SELECT fetched_at, window, utilization FROM limit_snapshots ORDER BY fetched_at, rowid")
    .all()
    .map((r) => ({
      fetched_at: String(r.fetched_at),
      window: String(r.window),
      utilization: Number(r.utilization),
    }));
  store.close();
  return rows;
}

function everyFileHolds(dir: string, needle: string): string[] {
  const hits: string[] = [];
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (readFileSync(path).includes(needle)) hits.push(path);
    }
  };
  walk(dir);
  return hits;
}

test("no limits key: sync never reads the Keychain nor fetches, and prints no limits line", async () => {
  const env = tempEnv(undefined);
  const { seen, deps } = fakes(OK);
  const result = await run(["sync", "--root", LOCAL], env, deps);
  assert.equal(result.code, 0);
  assert.deepEqual(seen, { fetches: 0, reads: 0 });
  assert.ok(!/^limits:/m.test(result.out + result.err), result.out + result.err);
  assert.equal(snapshots(env).length, 0);
});

test("limits.enabled false: the same as no key", async () => {
  const env = tempEnv({ enabled: false });
  const { seen, deps } = fakes(OK);
  const result = await run(["sync", "--root", LOCAL], env, deps);
  assert.equal(result.code, 0);
  assert.deepEqual(seen, { fetches: 0, reads: 0 });
  assert.ok(!/limits/i.test(result.out + result.err));
});

test("limits on: sync fetches once, stores one row per known window and prints one line", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  const { seen, deps } = fakes(OK);
  const result = await run(["sync", "--root", LOCAL], env, deps);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(seen, { fetches: 1, reads: 1 });
  assert.ok(result.out.includes("limits: 7d 63% · 5h 12%\n"), result.out);
  assert.deepEqual(snapshots(env), [
    { fetched_at: "2026-12-01T12:00:00.000Z", window: "five_hour", utilization: 12 },
    { fetched_at: "2026-12-01T12:00:00.000Z", window: "seven_day", utilization: 63 },
  ]);
});

test("throttle: a sync within 10 minutes of the last success does not fetch; one at 10 minutes does", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  const { seen, deps } = fakes(OK);
  await run(["sync", "--root", LOCAL], env, deps, "2026-12-01T12:00:00Z");
  const soon = await run(["sync", "--root", LOCAL], env, deps, "2026-12-01T12:09:29Z");
  assert.equal(soon.code, 0);
  assert.deepEqual(seen, { fetches: 1, reads: 1 });
  assert.ok(soon.out.includes("limits: fetched 9 min ago, not asked again\n"), soon.out);
  // half a minute early counts: the job's tick ten minutes on starts a little before the reading's own time
  await run(["sync", "--root", LOCAL], env, deps, "2026-12-01T12:09:30Z");
  assert.deepEqual(seen, { fetches: 2, reads: 2 });
});

for (const httpStatus of [401, 429, 500]) {
  test(`HTTP ${httpStatus}: sync goes on, exits 1 with one line, keeps the last good figures`, async () => {
    const env = tempEnv({ enabled: true, oauthUsage: true });
    await run(["sync", "--root", LOCAL], env, fakes(OK).deps, "2026-12-01T11:00:00Z");
    const failing = fakes(() => new Response("no", { status: httpStatus }));
    const result = await run(["sync", "--root", LOCAL], env, failing.deps, "2026-12-01T12:00:00Z");
    assert.equal(result.code, 1);
    assert.equal(result.err, `limits: HTTP ${httpStatus}; the last figures are kept\n`);
    assert.ok(existsSync(env.status), "the status stage still ran");
    assert.equal(snapshots(env).length, 2);
  });
}

test("a failure is retried by the next run (only a success throttles)", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  const failing = fakes(() => new Response("no", { status: 500 }));
  await run(["sync", "--root", LOCAL], env, failing.deps, "2026-12-01T12:00:00Z");
  await run(["sync", "--root", LOCAL], env, failing.deps, "2026-12-01T12:01:00Z");
  assert.equal(failing.seen.fetches, 2);
});

test("an expired token: no fetch, exit 0, one line naming the state", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  const { seen, deps } = fakes(OK, { state: "expired" });
  const result = await run(["sync", "--root", LOCAL], env, deps);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(seen, { fetches: 0, reads: 1 });
  assert.ok(result.out.includes("limits: skipped: token expired — open Claude Code\n"), result.out);
});

test("sync --dry-run with limits on reads no Keychain, fetches nothing and says what a real run would do", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  const { seen, deps } = fakes(OK);
  const result = await run(["sync", "--dry-run", "--root", LOCAL], env, deps);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(seen, { fetches: 0, reads: 0 });
  assert.ok(result.out.includes("limits: would ask the usage endpoint\n"), result.out);
});

test("meter limits --dry-run prints the parsed windows and stores nothing", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  const { seen, deps } = fakes(OK);
  const result = await run(["limits", "--dry-run"], env, deps);
  assert.equal(result.code, 0, result.err);
  assert.equal(seen.fetches, 1);
  assert.equal(
    result.out,
    "5-hour 12% resets 2026-12-01T15:00:00.000Z\nweek 63% resets 2026-12-05T09:00:00.000Z\n1 unknown key ignored\nlimits: dry run, nothing stored\n",
  );
  assert.equal(existsSync(env.db), false);
});

test("meter limits stores a snapshot like the sync stage", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  const { deps } = fakes(OK);
  const result = await run(["limits"], env, deps);
  assert.equal(result.code, 0, result.err);
  assert.ok(result.out.startsWith("limits: 7d 63% · 5h 12%\n"), result.out);
  assert.equal(snapshots(env).length, 2);
});

test("meter limits with the module off refuses (exit 2) and reads nothing", async () => {
  const env = tempEnv({ enabled: false });
  const { seen, deps } = fakes(OK);
  const result = await run(["limits", "--dry-run"], env, deps);
  assert.equal(result.code, 2);
  assert.equal(result.err, 'limits: off; set "limits": {"enabled": true} in the config to use it\n');
  assert.deepEqual(seen, { fetches: 0, reads: 0 });
});

test("the token is in no output, no status.json and no store file, on success and on failure", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  const ok = await run(["sync", "--root", LOCAL], env, fakes(OK).deps, "2026-12-01T11:00:00Z");
  const failed = await run(
    ["sync", "--root", LOCAL],
    env,
    fakes(() => new Response(`{"error":"${TOKEN}"}`, { status: 401 })).deps,
    "2026-12-01T12:00:00Z",
  );
  const dry = await run(["limits", "--dry-run"], env, fakes(OK).deps, "2026-12-01T13:00:00Z");
  for (const result of [ok, failed, dry]) {
    assert.ok(!result.out.includes(TOKEN) && !result.err.includes(TOKEN));
  }
  assert.ok(existsSync(env.status));
  // positive control: the needle search does find what is there
  assert.ok(everyFileHolds(env.dir, "seven_day").length > 0);
  assert.deepEqual(everyFileHolds(env.dir, TOKEN), []);
});

function statusFile(env: Env): Record<string, unknown> {
  return JSON.parse(readFileSync(env.status, "utf8"));
}

test("status.json: the module off has no limits key at all", async () => {
  const env = tempEnv({ enabled: false });
  await run(["sync", "--root", LOCAL], env, fakes(OK).deps);
  assert.equal("limits" in statusFile(env), false);
});

test("status.json: after a success, the windows with their reset times and no problem; valid against the schema", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  await run(["sync", "--root", LOCAL], env, fakes(OK).deps);
  assert.deepEqual(statusFile(env).limits, {
    fetchedAt: "2026-12-01T12:00:00.000Z",
    windows: [
      { window: "five_hour", utilization: 12, resetsAt: "2026-12-01T15:00:00.000Z", source: "oauth" },
      { window: "seven_day", utilization: 63, resetsAt: "2026-12-05T09:00:00.000Z", source: "oauth" },
    ],
    problem: null,
    publish: false,
    notify: { fiveHour: false, week: false, speed: false, back: false },
  });
  const schema = JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8"));
  assert.deepEqual(validate(schema, statusFile(env)), []);
});

test("status.json: a failure keeps the last good figures with their fetch time and names the problem since its first run", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  await run(["sync", "--root", LOCAL], env, fakes(OK).deps, "2026-12-01T10:00:00Z");
  const failing = fakes(() => new Response("no", { status: 429 }));
  await run(["sync", "--root", LOCAL], env, failing.deps, "2026-12-01T11:00:00Z");
  await run(["sync", "--root", LOCAL], env, failing.deps, "2026-12-01T12:00:00Z");
  const limits = statusFile(env).limits as Record<string, unknown>;
  assert.equal(limits.fetchedAt, "2026-12-01T10:00:00.000Z");
  assert.equal((limits.windows as unknown[]).length, 2);
  assert.deepEqual(limits.problem, { reason: "HTTP 429", since: "2026-12-01T11:00:00.000Z" });
  const schema = JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8"));
  assert.deepEqual(validate(schema, statusFile(env)), []);
});

test("status.json: an expired token is a problem named 'token expired — open Claude Code'", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  await run(["sync", "--root", LOCAL], env, fakes(OK, { state: "expired" }).deps);
  assert.deepEqual(statusFile(env).limits, {
    fetchedAt: null,
    windows: [],
    problem: { reason: "token expired — open Claude Code", since: "2026-12-01T12:00:00.000Z" },
    publish: false,
    notify: { fiveHour: false, week: false, speed: false, back: false },
  });
});

test("status.json: the module on and no store yet: no figures, no problem", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  const result = await run(["status"], env, fakes(OK).deps);
  assert.equal(result.code, 0);
  assert.deepEqual(statusFile(env).limits, {
    fetchedAt: null,
    windows: [],
    problem: null,
    publish: false,
    notify: { fiveHour: false, week: false, speed: false, back: false },
  });
});

test("a throw inside the limits stage is one line, exit 1, and a recorded problem the menu shows", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  const { deps } = fakes(
    () =>
      ({
        get status(): number {
          throw new Error("boom");
        },
      }) as unknown as Response,
  );
  const result = await run(["sync", "--root", LOCAL], env, deps);
  assert.equal(result.code, 1);
  assert.equal(result.err, "limits: boom\n");
  assert.deepEqual((statusFile(env).limits as Record<string, unknown>).problem, {
    reason: "stage failed",
    since: "2026-12-01T12:00:00.000Z",
  });
});

test("sync: an endpoint that gives no answer is one line with the error's code, exit 1", async () => {
  const env = tempEnv({ oauthUsage: true });
  const { deps, seen } = fakes(() => {
    throw new TypeError("fetch failed", { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) });
  });
  const result = await run(["limits"], env, { ...deps, limitsPause: async () => {} });
  assert.equal(result.code, 1);
  assert.equal(result.err, "limits: endpoint unreachable (ECONNRESET); the last figures are kept\n");
  assert.equal(seen.fetches, 2);
});
