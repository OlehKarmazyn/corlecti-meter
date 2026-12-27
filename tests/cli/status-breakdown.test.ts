import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { dashboardCommand } from "../../src/cli/dashboard.js";
import { main } from "../../src/cli/index.js";
import { type LimitsDeps, limitsCommand } from "../../src/cli/limits.js";
import { status } from "../../src/cli/status.js";
import { syncCommand } from "../../src/cli/sync.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { openStore, upsertRequests } from "../../src/store/index.js";
import { validate } from "../contract/validate.js";
import { wholeDocument } from "../sinks/page-input.js";

// `limits.breakdown` in status.json and the product table on the dashboard, end to end on a temp store. The store holds one
// request long before the week (the meter covers the window) and $1,767.00 of claude-opus-5-5 inside it (441 750 000 input
// tokens at $4.00 per million); the endpoint and the Keychain are injected fakes.

const LOCAL = resolve("tests/fixtures/claude-code");
const NOW = "2026-12-01T15:40:00Z";

interface Env {
  dir: string;
  db: string;
  config: string;
  status: string;
}

function tempEnv(limits: unknown): Env {
  const dir = mkdtempSync(join(tmpdir(), "meter-bd-status-"));
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ timezone: "UTC", limits }));
  return { dir, db: join(dir, "store", "m.db"), config, status: join(dir, "status.json") };
}

function seedWeek(env: Env): void {
  const store = openStore(env.db);
  ensurePricingVersion(store);
  const request = (sessionId: string, tsUtc: string, input: number) => ({
    tsUtc,
    tool: "claude_code",
    sessionId,
    model: "claude-opus-5-5",
    messageId: `msg_${sessionId}`,
    requestKey: `req_${sessionId}`,
    input,
    output: 0,
    projectRoot: "/work/example",
  });
  upsertRequests(store, [
    request("s-old", "2026-11-02T10:00:00.000Z", 1000),
    request("s-week", "2026-11-28T10:00:00.000Z", 441_750_000),
  ]);
  store.close();
}

function answering(body: unknown): LimitsDeps {
  return {
    limitsFetch: async () => new Response(JSON.stringify(body), { status: 200 }),
    readClaudeToken: async () => ({ state: "ok", token: "cc_test_fake_token" }),
  };
}

async function run(
  argv: string[],
  env: Env,
  deps: LimitsDeps,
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
      env: { HOME: env.dir, METER_LOCK_DIR: env.dir, METER_STATUS: env.status, METER_NOW: NOW },
    },
    [
      syncCommand(deps),
      limitsCommand(deps),
      status,
      dashboardCommand({ exec: async () => ({ stdout: "" }), read: async () => 0 }),
    ],
  );
  return { code, out, err };
}

const PLAIN = {
  five_hour: { utilization: 12, resets_at: "2026-12-01T19:00:00+00:00" },
  seven_day: { utilization: 70, resets_at: "2026-12-02T20:00:00+00:00" },
};

const WITH_BREAKDOWN = {
  ...PLAIN,
  seven_day_breakdown: {
    as_of: "2026-12-01T15:37:34.236737+00:00",
    window_started_at: "2026-11-25T20:00:00.222491+00:00",
    rows: [
      { key: "claude_code", display_name: "Claude Code", percent: 77, percent_of_limit: 54 },
      { key: "chat", display_name: "Chats", percent: 0, percent_of_limit: 0 },
      { key: "cowork", display_name: "Cowork", percent: 23, percent_of_limit: 16 },
      { key: "other", display_name: "Other", percent: 0, percent_of_limit: 0 },
    ],
  },
};

function statusFile(env: Env): Record<string, unknown> {
  return JSON.parse(readFileSync(env.status, "utf8"));
}

test("status.json: limits.breakdown carries each product with its dollars and the limit's; valid against the schema", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  seedWeek(env);
  const result = await run(["sync", "--root", LOCAL], env, answering(WITH_BREAKDOWN));
  assert.equal(result.code, 0, result.err);
  const limits = statusFile(env).limits as Record<string, unknown>;
  assert.deepEqual(limits.breakdown, {
    windowStartedAt: "2026-11-25T20:00:00.222Z",
    asOf: "2026-12-01T15:37:34.236Z",
    rows: [
      {
        key: "claude_code",
        displayName: "Claude Code",
        percent: 77,
        percentOfLimit: 54,
        usd: 1767,
        basis: "measured",
      },
      { key: "chat", displayName: "Chats", percent: 0, percentOfLimit: 0, usd: 0, basis: "estimate" },
      {
        key: "cowork",
        displayName: "Cowork",
        percent: 23,
        percentOfLimit: 16,
        usd: 523.56,
        basis: "estimate",
      },
      { key: "other", displayName: "Other", percent: 0, percentOfLimit: 0, usd: 0, basis: "estimate" },
    ],
    usdPerPercent: 32.72,
    limitUsd: 3272.22,
    withheld: null,
  });
  const schema = JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8"));
  assert.deepEqual(validate(schema, statusFile(env)), []);
});

test("status.json: a withheld estimate is in the file with null dollars and its reason; valid against the schema", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  const result = await run(["sync", "--root", LOCAL], env, answering(WITH_BREAKDOWN));
  assert.equal(result.code, 0, result.err);
  const breakdown = (statusFile(env).limits as Record<string, Record<string, unknown>>).breakdown;
  assert.equal(breakdown?.usdPerPercent, null);
  assert.equal(breakdown?.limitUsd, null);
  assert.equal(typeof breakdown?.withheld, "string");
  const schema = JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8"));
  assert.deepEqual(validate(schema, statusFile(env)), []);
});

test("status.json: an answer without a breakdown writes limits byte for byte as before", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  seedWeek(env);
  await run(["sync", "--root", LOCAL], env, answering(PLAIN));
  const text = readFileSync(env.status, "utf8");
  const start = text.indexOf('  "limits": {');
  const end = text.indexOf("\n  },\n", start) + "\n  },\n".length;
  assert.equal(
    text.slice(start, end),
    `  "limits": {
    "fetchedAt": "2026-12-01T15:40:00.000Z",
    "windows": [
      {
        "window": "five_hour",
        "utilization": 12,
        "resetsAt": "2026-12-01T19:00:00.000Z",
        "source": "oauth"
      },
      {
        "window": "seven_day",
        "utilization": 70,
        "resetsAt": "2026-12-02T20:00:00.000Z",
        "source": "oauth"
      }
    ],
    "problem": null,
    "publish": false,
    "notify": {
      "fiveHour": false,
      "week": false,
      "speed": false,
      "back": false
    }
  },
`,
  );
});

test("status.json: the module off has no limits key, even with a breakdown stored by an earlier run", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  seedWeek(env);
  await run(["sync", "--root", LOCAL], env, answering(WITH_BREAKDOWN));
  writeFileSync(env.config, JSON.stringify({ timezone: "UTC", limits: { enabled: false } }));
  await run(["status"], env, answering(WITH_BREAKDOWN));
  assert.equal("limits" in statusFile(env), false);
  assert.equal(readFileSync(env.status, "utf8").includes("breakdown"), false);
});

test("dashboard: the page has the product table and the limit line in Plan limits", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  seedWeek(env);
  await run(["sync", "--root", LOCAL], env, answering(WITH_BREAKDOWN));
  const out = join(env.dir, "d.html");
  const result = await run(["dashboard", "--out", out], env, answering(WITH_BREAKDOWN));
  assert.equal(result.code, 0, result.err);
  const page = wholeDocument(readFileSync(out, "utf8"));
  const section = page.slice(
    page.indexOf('<section data-panel="limits-product" id="limits-product">'),
    page.indexOf("</section>", page.indexOf('<section data-panel="limits-product" id="limits-product">')),
  );
  assert.match(section, /<summary>This week by product<\/summary>/);
  assert.match(
    section,
    /<tr><td>Claude Code<\/td><td>77%<\/td><td>54%<\/td><td>\$1,767\.00 measured<\/td><\/tr>/,
  );
  assert.match(section, /<tr><td>Cowork<\/td><td>23%<\/td><td>16%<\/td><td>≈ \$523\.56 estimate<\/td><\/tr>/);
  assert.match(section, /Whole weekly limit ≈ \$3,272\.22 \(estimate\) · 1% ≈ \$32\.72/);
});

test("dashboard: the module off has no Plan limits section, even with a breakdown stored", async () => {
  const env = tempEnv({ enabled: true, oauthUsage: true });
  seedWeek(env);
  await run(["sync", "--root", LOCAL], env, answering(WITH_BREAKDOWN));
  writeFileSync(env.config, JSON.stringify({ timezone: "UTC", limits: { enabled: false } }));
  const out = join(env.dir, "d.html");
  await run(["dashboard", "--out", out], env, answering(WITH_BREAKDOWN));
  const whole = wholeDocument(readFileSync(out, "utf8"));
  // the Settings panel names the experimental switch by its words; every other part of the page has no product split
  const settingsAt = whole.indexOf('<section data-panel="settings"');
  assert.ok(settingsAt > 0);
  const page = whole.slice(0, settingsAt) + whole.slice(whole.indexOf("</section>", settingsAt));
  assert.equal(page.includes('id="limits"'), false);
  assert.equal(page.includes('data-panel="limits-product"'), false);
  assert.equal(page.includes("by product"), false);
});
