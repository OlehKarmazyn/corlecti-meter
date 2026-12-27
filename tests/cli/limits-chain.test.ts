import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { type LimitsDeps, limitsCommand } from "../../src/cli/limits.js";
import { status } from "../../src/cli/status.js";
import { syncCommand } from "../../src/cli/sync.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { openStore, upsertRequests } from "../../src/store/index.js";
import { recordLimitsProblem, writeLimitReadings, writeLimitSnapshot } from "../../src/store/limits.js";
import { validate } from "../contract/validate.js";

// The limits module with the source chain, end to end on a temp store.
// The endpoint and the Keychain are injected fakes that count their calls; the profile file is a temp `.claude.json`.

const LOCAL = resolve("tests/fixtures/claude-code");

interface Env {
  dir: string;
  db: string;
  spool: string;
  config: string;
  status: string;
}

function tempEnv(config: Record<string, unknown>): Env {
  const dir = mkdtempSync(join(tmpdir(), "meter-limits-chain-cli-"));
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify({ timezone: "UTC", ...config }));
  const store = join(dir, "store");
  return {
    dir,
    db: join(store, "m.db"),
    spool: join(store, "spool"),
    config: path,
    status: join(dir, "status.json"),
  };
}

function spool(env: Env, lines: string[]): void {
  mkdirSync(env.spool, { recursive: true });
  writeFileSync(join(env.spool, "limits-2026-12-09.jsonl"), `${lines.join("\n")}\n`);
}

function fakes() {
  const seen = { fetches: 0, reads: 0 };
  const deps: LimitsDeps = {
    limitsFetch: async () => {
      seen.fetches++;
      return new Response(
        JSON.stringify({
          five_hour: { utilization: 12, resets_at: "2026-12-09T15:00:00+00:00" },
          seven_day: { utilization: 63, resets_at: "2026-12-12T09:00:00+00:00" },
        }),
        { status: 200 },
      );
    },
    readClaudeToken: async () => {
      seen.reads++;
      return { state: "ok", token: "cc_test_fake_token" };
    },
    spoolSettle: async () => {},
  };
  return { seen, deps };
}

async function run(argv: string[], env: Env, deps: LimitsDeps, now = "2026-12-09T12:00:00Z") {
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

function sources(env: Env): string[] {
  const store = openStore(env.db);
  const rows = store.db
    .prepare("SELECT window, source FROM limit_snapshots ORDER BY fetched_at, window")
    .all()
    .map((r) => `${r.window} ${r.source}`);
  store.close();
  return rows;
}

function statusLimits(env: Env): Record<string, unknown> {
  const file = JSON.parse(readFileSync(env.status, "utf8"));
  assert.deepEqual(
    validate(JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8")), file),
    [],
  );
  return file.limits;
}

test("chain: the default config: sync ingests the spool, reads no Keychain and fetches nothing", async () => {
  const env = tempEnv({});
  spool(env, ['{"at":"2026-12-09T11:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":1797066000}']);
  const { seen, deps } = fakes();
  const result = await run(["sync", "--root", LOCAL], env, deps);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(seen, { fetches: 0, reads: 0 });
  assert.deepEqual(sources(env), ["seven_day statusline"]);
  assert.ok(result.out.includes("limits: status line: 1 stored\n"), result.out);
  assert.deepEqual(readdirSync(env.spool), []);
  assert.deepEqual(statusLimits(env).windows, [
    { window: "seven_day", utilization: 42, resetsAt: "2026-12-12T09:00:00.000Z", source: "statusline" },
  ]);
});

test("chain: the default config with an empty spool: the limits stage prints nothing", async () => {
  const env = tempEnv({});
  const { deps } = fakes();
  const result = await run(["sync", "--root", LOCAL], env, deps);
  assert.equal(result.code, 0, result.err);
  assert.ok(!/^limits:/m.test(result.out + result.err), result.out + result.err);
});

test("chain: meter limits with the endpoint off ingests the spool and asks nothing", async () => {
  const env = tempEnv({});
  spool(env, ['{"at":"2026-12-09T11:00:00.000Z","window":"five_hour","used_pct":7,"resets_at":null}']);
  const { seen, deps } = fakes();
  const result = await run(["limits"], env, deps);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(seen, { fetches: 0, reads: 0 });
  assert.deepEqual(sources(env), ["five_hour statusline"]);
  assert.ok(result.out.includes("5-hour 7% used, no reset time\nnewest reading: "), result.out);
});

test("limits: with no reading the command says so and how one comes", async () => {
  const result = await run(["limits"], tempEnv({}), fakes().deps);
  assert.equal(result.code, 0, result.err);
  assert.match(
    result.out,
    /^No current reading of your plan limits\. .*meter statusline install.*meter limits record/,
  );
});

test("limits: --json prints the readings as one object and nothing beside it; its dry run stores nothing", async () => {
  const env = tempEnv({});
  spool(env, ['{"at":"2026-12-09T11:00:00.000Z","window":"five_hour","used_pct":7,"resets_at":null}']);
  const { seen, deps } = fakes();
  const dry = await run(["limits", "--json", "--dry-run"], env, deps);
  assert.deepEqual(JSON.parse(dry.out), { fetchedAt: null, windows: [], problem: null });
  assert.equal(readdirSync(env.spool).length, 1, "nothing renamed");
  const real = await run(["limits", "--json"], env, deps);
  assert.equal(real.code, 0, real.err);
  assert.deepEqual(JSON.parse(real.out), {
    fetchedAt: "2026-12-09T11:00:00.000Z",
    windows: [{ window: "five_hour", utilization: 7, resetsAt: null, source: "statusline" }],
    problem: null,
  });
  assert.deepEqual(seen, { fetches: 0, reads: 0 });
});

test("limits: after days without work --json says the same as status.json: the figure stands and is not old", async () => {
  const env = tempEnv({ claudeDir: resolve("tests/fixtures/claude-code") });
  const resets = Date.parse("2026-12-14T12:00:00.000Z") / 1000;
  spool(env, [`{"at":"2026-12-07T15:00:00.000Z","window":"seven_day","used_pct":20,"resets_at":${resets}}`]);
  const { deps } = fakes();
  await run(["sync"], env, deps, "2026-12-09T16:00:00Z");
  const said = JSON.parse((await run(["limits", "--json"], env, deps, "2026-12-09T16:00:00Z")).out);
  const file = JSON.parse(readFileSync(env.status, "utf8")).limits;
  assert.equal(said.problem, null);
  assert.deepEqual(said.idle, { since: "2026-12-07T15:00:00.000Z", until: "2026-12-09T16:00:00.000Z" });
  assert.deepEqual({ problem: said.problem, idle: said.idle }, { problem: file.problem, idle: file.idle });
});

test("chain: meter limits --dry-run with the endpoint off counts the spool, names the plan, reads no Keychain", async () => {
  const env = tempEnv({ limits: { plan: "Max 5x" } });
  spool(env, ['{"at":"2026-12-09T11:00:00.000Z","window":"five_hour","used_pct":7,"resets_at":null}', "bad"]);
  const { seen, deps } = fakes();
  const result = await run(["limits", "--dry-run"], env, deps);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(seen, { fetches: 0, reads: 0 });
  assert.ok(result.out.includes("limits: would store 1 status-line reading (1 line skipped)\n"), result.out);
  assert.ok(result.out.includes("plan: Max 5x (set by you)\n"), result.out);
  assert.equal(readdirSync(env.spool).length, 1, "nothing renamed");
});

test("chain: meter limits --dry-run names a plan from Claude Code's profile as such", async () => {
  const env = tempEnv({});
  writeFileSync(
    join(env.dir, ".claude.json"),
    JSON.stringify({
      oauthAccount: { organizationRateLimitTier: "default_claude_max_20x", planDisplayName: "Ultra" },
    }),
  );
  const { deps } = fakes();
  const result = await run(["limits", "--dry-run"], env, deps);
  assert.equal(result.code, 0, result.err);
  assert.ok(result.out.includes("plan: Ultra (from Claude Code)\n"), result.out);
});

test("chain: a status-line row 1 min old does not throttle the endpoint", async () => {
  const env = tempEnv({ limits: { oauthUsage: true } });
  spool(env, ['{"at":"2026-12-09T11:59:00.000Z","window":"seven_day","used_pct":42,"resets_at":1797066000}']);
  const { seen, deps } = fakes();
  const result = await run(["sync", "--root", LOCAL], env, deps);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(seen, { fetches: 1, reads: 1 });
  assert.deepEqual(sources(env), ["seven_day statusline", "five_hour oauth", "seven_day oauth"]);
});

const READ_25_H_AGO =
  '{"at":"2026-12-08T11:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":1797066000}';

test("chain: stale at 25 h: the running week's newest reading is over a day old, and there was work after it", async () => {
  const env = tempEnv({});
  spool(env, [READ_25_H_AGO]);
  const store = openStore(env.db);
  ensurePricingVersion(store);
  upsertRequests(store, [
    {
      tsUtc: "2026-12-08T15:00:00.000Z",
      tool: "claude_code",
      sessionId: "s-later",
      model: "claude-opus-5-5",
      messageId: "msg_later",
      requestKey: "req_later",
      input: 1000,
      output: 10,
    },
  ]);
  store.close();
  const { deps } = fakes();
  await run(["sync", "--root", LOCAL], env, deps, "2026-12-09T12:00:00Z");
  assert.deepEqual(statusLimits(env).problem, { reason: "stale", since: "2026-12-08T11:00:00.000Z" });
});

test("chain: a reading 25 h old is not stale while the logs hold no work after it", async () => {
  const env = tempEnv({});
  spool(env, [READ_25_H_AGO]);
  const { deps } = fakes();
  await run(["sync", "--root", LOCAL], env, deps, "2026-12-09T12:00:00Z");
  const limits = statusLimits(env);
  assert.equal(limits.problem, null);
  assert.deepEqual(limits.idle, { since: "2026-12-08T11:00:00.000Z", until: "2026-12-09T12:00:00.000Z" });
});

test("chain: no stale at 23 h", async () => {
  const env = tempEnv({});
  spool(env, ['{"at":"2026-12-08T13:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":1797066000}']);
  const { deps } = fakes();
  await run(["sync", "--root", LOCAL], env, deps, "2026-12-09T12:00:00Z");
  assert.equal(statusLimits(env).problem, null);
});

test("chain: an old endpoint problem is hidden with the endpoint off (control: shown with it on)", async () => {
  const off = tempEnv({});
  const on = tempEnv({ limits: { oauthUsage: true } });
  for (const env of [off, on]) {
    mkdirSync(join(env.dir, "store"), { recursive: true });
    const store = openStore(env.db);
    ensurePricingVersion(store);
    recordLimitsProblem(store, "HTTP 401", "2026-12-09T11:00:00.000Z");
    store.close();
  }
  const { deps } = fakes();
  await run(["status"], off, deps);
  assert.equal(statusLimits(off).problem, null);
  await run(["status"], on, deps);
  assert.deepEqual(statusLimits(on).problem, { reason: "HTTP 401", since: "2026-12-09T11:00:00.000Z" });
});

test("chain: with the endpoint on, a newer status-line reading keeps the endpoint problem shown", async () => {
  const env = tempEnv({ limits: { oauthUsage: true } });
  mkdirSync(join(env.dir, "store"), { recursive: true });
  const store = openStore(env.db);
  ensurePricingVersion(store);
  recordLimitsProblem(store, "HTTP 401", "2026-12-09T10:00:00.000Z");
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-09T11:00:00.000Z",
        window: "seven_day",
        utilization: 42,
        resetsAt: "2026-12-12T09:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: null, name: null, origin: null },
  );
  store.close();
  const { deps } = fakes();
  await run(["status"], env, deps);
  assert.deepEqual(statusLimits(env).problem, { reason: "HTTP 401", since: "2026-12-09T10:00:00.000Z" });
});

test("chain: status.json has no breakdown without the endpoint, and the plan with its origin", async () => {
  const env = tempEnv({ limits: { plan: "Max 5x" } });
  mkdirSync(join(env.dir, "store"), { recursive: true });
  const store = openStore(env.db);
  ensurePricingVersion(store);
  writeLimitSnapshot(
    store,
    "2026-12-09T10:00:00.000Z",
    [{ window: "seven_day", utilization: 40, resetsAt: "2026-12-12T09:00:00.000Z" }],
    {
      windowStartedAt: "2026-12-05T09:00:00.000Z",
      asOf: "2026-12-09T10:00:00.000Z",
      rows: [{ key: "claude_code", displayName: "Claude Code", percent: 100, percentOfLimit: 40 }],
    },
    { tier: null, name: "Max 5x", origin: "user" },
  );
  store.close();
  const { deps } = fakes();
  await run(["status"], env, deps);
  const limits = statusLimits(env);
  assert.equal("breakdown" in limits, false);
  assert.equal(limits.plan, "Max 5x");
  assert.equal(limits.planOrigin, "user");
});

test("chain: with the endpoint on, status.json keeps the breakdown (control)", async () => {
  const env = tempEnv({ limits: { oauthUsage: true } });
  mkdirSync(join(env.dir, "store"), { recursive: true });
  const store = openStore(env.db);
  ensurePricingVersion(store);
  writeLimitSnapshot(
    store,
    "2026-12-09T10:00:00.000Z",
    [{ window: "seven_day", utilization: 40, resetsAt: "2026-12-12T09:00:00.000Z" }],
    {
      windowStartedAt: "2026-12-05T09:00:00.000Z",
      asOf: "2026-12-09T10:00:00.000Z",
      rows: [{ key: "claude_code", displayName: "Claude Code", percent: 100, percentOfLimit: 40 }],
    },
  );
  store.close();
  const { deps } = fakes();
  await run(["status"], env, deps);
  assert.equal("breakdown" in statusLimits(env), true);
});
