import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { dashboardCommand } from "../../src/cli/dashboard.js";
import { main } from "../../src/cli/index.js";
import { type LimitsDeps, limitsCommand } from "../../src/cli/limits.js";
import { status } from "../../src/cli/status.js";
import { syncCommand } from "../../src/cli/sync.js";
import { readLimitWeeksView } from "../../src/rollup/limits.js";
import { readSnapshot } from "../../src/rollup/read.js";
import { openStore } from "../../src/store/index.js";
import { openReader } from "../../src/store/sources.js";
import { limitsRows } from "../../src/tables/tables.js";
import { validate } from "../contract/validate.js";

// The plan of the account (`oauthAccount.organizationRateLimitTier` and `planDisplayName` of Claude Code's profile file), read beside each
// limits fetch. The profile here is a synthetic temp file that also holds a fake email, a fake name and a fake id: none of
// them may reach the store, status.json, the dashboard or a Map table row.

const LOCAL = resolve("tests/fixtures/claude-code");
const EMAIL = "fake.person@example.test";
const NAME = "Fake Person Fixture";
const ORG_ID = "00000000-fake-0000-0000-organization";

interface Env {
  dir: string;
  db: string;
  config: string;
  status: string;
}

function tempEnv(limits: unknown): Env {
  const dir = mkdtempSync(join(tmpdir(), "meter-plan-tier-cli-"));
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ timezone: "UTC", limits }));
  return { dir, db: join(dir, "store", "m.db"), config, status: join(dir, "status.json") };
}

/** A profile in its own folder (outside the env's folder, so the needle search of the env cannot see the fixture itself). */
function profileFile(tier: unknown, planDisplayName?: unknown): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), "meter-plan-profile-"));
  const path = join(dir, ".claude.json");
  writeFileSync(
    path,
    JSON.stringify({
      userID: "u-fake",
      oauthAccount: {
        emailAddress: EMAIL,
        displayName: NAME,
        organizationUuid: ORG_ID,
        organizationRateLimitTier: tier,
        ...(planDisplayName === undefined ? {} : { planDisplayName }),
      },
    }),
  );
  return { dir, path };
}

const OK = (): Response =>
  new Response(
    JSON.stringify({
      five_hour: { utilization: 12, resets_at: "2026-12-01T15:00:00+00:00" },
      seven_day: { utilization: 63, resets_at: "2026-12-05T09:00:00+00:00" },
    }),
    { status: 200 },
  );

function deps(extra: Partial<LimitsDeps>): LimitsDeps {
  return {
    limitsFetch: async () => OK(),
    readClaudeToken: async () => ({ state: "ok", token: "cc_test_fake_token" }),
    ...extra,
  };
}

async function run(
  argv: string[],
  env: Env,
  limitsDeps: LimitsDeps,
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
    [
      syncCommand(limitsDeps),
      limitsCommand(limitsDeps),
      status,
      dashboardCommand({ exec: async () => ({ stdout: "" }), read: async () => 0 }),
    ],
  );
  return { code, out, err };
}

function storedPlans(env: Env, column = "plan"): (string | null)[] {
  const store = openStore(env.db);
  const plans = store.db
    .prepare(`SELECT ${column} AS v FROM limit_snapshots ORDER BY rowid`)
    .all()
    .map((r) => (r.v === null ? null : String(r.v)));
  store.close();
  return plans;
}

function filesHolding(dir: string, needle: string): string[] {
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

test("a real run stores the raw tier and Anthropic's name on every window row of the fetch", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  const profile = profileFile("default_claude_max_20x", "Ultra");
  const result = await run(["sync", "--root", LOCAL], env, deps({ claudeJsonPath: profile.path }));
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(storedPlans(env), ["default_claude_max_20x", "default_claude_max_20x"]);
  assert.deepEqual(storedPlans(env, "plan_name"), ["Ultra", "Ultra"]);
});

test("a missing profile file is a null plan, never a failure of the run", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  const result = await run(
    ["sync", "--root", LOCAL],
    env,
    deps({ claudeJsonPath: join(env.dir, "no-such.json") }),
  );
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(storedPlans(env), [null, null]);
  assert.deepEqual(storedPlans(env, "plan_name"), [null, null]);
});

test("the default path is HOME/.claude.json of the run's environment", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  writeFileSync(
    join(env.dir, ".claude.json"),
    JSON.stringify({ oauthAccount: { organizationRateLimitTier: "default_claude_pro" } }),
  );
  await run(["sync", "--root", LOCAL], env, deps({}));
  assert.deepEqual(storedPlans(env), ["default_claude_pro", "default_claude_pro"]);
});

test("limits off: the profile is never read", async () => {
  const env = tempEnv({ enabled: false });
  let reads = 0;
  await run(
    ["sync", "--root", LOCAL],
    env,
    deps({
      readPlanTier: () => {
        reads++;
        return { tier: "default_claude_pro", name: null };
      },
    }),
  );
  assert.equal(reads, 0);
});

test("a throttled run (no fetch) does not read the profile either", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  let reads = 0;
  const counting = deps({
    readPlanTier: () => {
      reads++;
      return { tier: "default_claude_pro", name: null };
    },
  });
  await run(["sync", "--root", LOCAL], env, counting, "2026-12-01T12:00:00Z");
  await run(["sync", "--root", LOCAL], env, counting, "2026-12-01T12:05:00Z");
  assert.equal(reads, 1);
});

test("status.json: limits.plan is Anthropic's name of the newest fetch, valid against the schema; none, no key", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  const profile = profileFile("default_claude_max_20x", "Ultra");
  await run(["sync", "--root", LOCAL], env, deps({ claudeJsonPath: profile.path }));
  const file = JSON.parse(readFileSync(env.status, "utf8"));
  assert.equal(file.limits.plan, "Ultra");
  const schema = JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8"));
  assert.deepEqual(validate(schema, file), []);

  const bare = tempEnv({ enabled: true, oauthUsage: true });
  await run(["sync", "--root", LOCAL], bare, deps({ claudeJsonPath: join(bare.dir, "none.json") }));
  assert.equal("plan" in JSON.parse(readFileSync(bare.status, "utf8")).limits, false);
});

test("status.json: without a display name the raw tier is shown as it is", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  const profile = profileFile("default_claude_team_premium");
  await run(["sync", "--root", LOCAL], env, deps({ claudeJsonPath: profile.path }));
  assert.equal(JSON.parse(readFileSync(env.status, "utf8")).limits.plan, "default_claude_team_premium");
});

test("dashboard: Plan limits names the plan", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  const profile = profileFile("default_claude_max_5x", "Ultra");
  const limitsDeps = deps({ claudeJsonPath: profile.path });
  await run(["sync", "--root", LOCAL], env, limitsDeps);
  const out = join(env.dir, "d.html");
  const result = await run(["dashboard", "--out", out], env, limitsDeps);
  assert.equal(result.code, 0, result.err);
  const page = readFileSync(out, "utf8");
  const section = page.slice(
    page.indexOf('<section data-panel="limits-now" id="limits" class="say">'),
    page.indexOf("</section>", page.indexOf('<section data-panel="limits-now" id="limits" class="say">')),
  );
  assert.match(section, /Plan: Ultra/);
});

test("only the plan fields are read: the fake email, name and id of the profile reach no store, status, dashboard, output or table row", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  const profile = profileFile("default_claude_max_20x", "Ultra");
  const limitsDeps = deps({ claudeJsonPath: profile.path });
  const sync = await run(["sync", "--root", LOCAL], env, limitsDeps);
  const page = join(env.dir, "d.html");
  await run(["dashboard", "--out", page], env, limitsDeps);
  const reader = openReader(env.db);
  assert.ok(reader !== null);
  let tableRows = "";
  try {
    const snapshot = readSnapshot(reader, "UTC", {});
    tableRows = JSON.stringify(
      limitsRows(readLimitWeeksView(reader, snapshot, "2026-12-01T12:00:00Z", { split: true }), "UTC"),
    );
  } finally {
    reader.close();
  }
  assert.ok(tableRows.includes("Ultra"), "the table row carries the plan name");
  // positive control: the same search does find the fake values where they are (the profile fixture)
  for (const needle of [EMAIL, NAME, ORG_ID]) {
    assert.deepEqual(filesHolding(profile.dir, needle), [join(profile.dir, ".claude.json")]);
    assert.deepEqual(filesHolding(env.dir, needle), []);
    assert.ok(!sync.out.includes(needle) && !sync.err.includes(needle));
    assert.ok(!tableRows.includes(needle));
  }
});

test("a tier that Anthropic sends no name for is shown in words on this Mac, and stays raw in the board's table", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true, publish: true });
  const profile = profileFile("default_claude_max_5x");
  const limits = deps({ claudeJsonPath: profile.path });
  await run(["sync", "--root", LOCAL], env, limits);
  assert.equal(JSON.parse(readFileSync(env.status, "utf8")).limits.plan, "Max 5x");
  const page = join(env.dir, "d.html");
  await run(["dashboard", "--out", page], env, limits);
  assert.ok(readFileSync(page, "utf8").includes("Plan: Max 5x"));
  const dry = await run(["limits", "--dry-run"], env, limits, "2026-12-01T13:00:00Z");
  assert.match(dry.out, /^plan: Max 5x \(from Claude Code\)$/m);
  assert.deepEqual(storedPlans(env), ["default_claude_max_5x", "default_claude_max_5x"]);
  const reader = openReader(env.db);
  assert.ok(reader);
  try {
    const weeks = readLimitWeeksView(reader, readSnapshot(reader, "UTC"), "2026-12-01T12:00:00Z", {
      split: false,
    });
    assert.equal(limitsRows(weeks, "UTC").rows[0]?.values.plan, "default_claude_max_5x");
  } finally {
    reader.close();
  }
});
