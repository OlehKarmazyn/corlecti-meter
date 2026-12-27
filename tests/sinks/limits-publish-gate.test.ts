import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { loadConfig } from "../../src/config/index.js";
import { OAUTH_USAGE_WORDING } from "../../src/sources/limits/index.js";
import { openStore } from "../../src/store/index.js";
import { writeLimitReadings, writeLimitSnapshot } from "../../src/store/limits.js";
import { openReader } from "../../src/store/sources.js";
import { collectTables } from "../../src/tables/table-collect.js";
import { seedProject, tempEnv } from "../cli/rollup-helpers.js";

// Publishing limits is its own opt-in: the gate is in
// `collectTables`, so every destination inherits it; the local page (`local: true`) never leaves the Mac and skips it. The
// source of a reading is never a cell; the split exists only with the endpoint.

const NOW = "2026-12-09T12:00:00.000Z";

/** A store with a week of usage, an endpoint fetch with a split, and a newer status-line reading. */
function seeded(config: string) {
  const env = tempEnv();
  writeFileSync(env.config, config);
  seedProject(env, "alpha", { tsUtc: "2026-12-04T10:00:00.000Z", input: 100_000 });
  seedProject(env, "alpha", { tsUtc: "2026-12-09T10:00:00.000Z", input: 400_000 });
  const store = openStore(env.db);
  writeLimitSnapshot(
    store,
    "2026-12-09T10:00:00.000Z",
    [{ window: "seven_day", utilization: 40, resetsAt: "2026-12-12T09:00:00.000Z" }],
    {
      windowStartedAt: "2026-12-05T09:00:00.000Z",
      asOf: "2026-12-09T10:00:00.000Z",
      rows: [
        { key: "claude_code", displayName: "Claude Code", percent: 75, percentOfLimit: 30 },
        { key: "chat", displayName: "Chats", percent: 25, percentOfLimit: 10 },
      ],
    },
    { tier: "default_claude_max_20x", name: "Ultra" },
  );
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-09T11:00:00.000Z",
        window: "five_hour",
        utilization: 9,
        resetsAt: "2026-12-09T15:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-12-09T11:30:00.000Z",
        window: "seven_day",
        utilization: 41,
        resetsAt: "2026-12-12T09:00:00.000Z",
        source: "manual",
      },
    ],
    { tier: "default_claude_max_20x", name: "Ultra", origin: "claude_code" },
  );
  store.close();
  return env;
}

function collect(configJson: string, options: { local?: boolean } = {}) {
  const env = seeded(configJson);
  const config = loadConfig({ path: env.config, env: { HOME: env.dir } });
  const reader = openReader(env.db);
  assert.ok(reader);
  try {
    return collectTables(reader, config, { projects: "all" }, { now: NOW, home: env.dir, ...options });
  } finally {
    reader.close();
  }
}

test("chain: gate: the default config publishes no limits and no limitsNow part", () => {
  const found = collect('{"timezone":"UTC","hostLabel":"testhost"}');
  assert.equal(found.limits, undefined);
  assert.equal(found.limitsNow, undefined);
  assert.ok(found.usage.rows.length > 0, "control: the usage rows are built");
});

test("chain: gate: limits.enabled true without limits.publish publishes neither part", () => {
  const found = collect('{"timezone":"UTC","hostLabel":"testhost","limits":{"enabled":true}}');
  assert.equal(found.limits, undefined);
  assert.equal(found.limitsNow, undefined);
});

test("chain: gate: limits.publish true publishes both parts", () => {
  const found = collect('{"timezone":"UTC","hostLabel":"testhost","limits":{"publish":true}}');
  assert.equal(found.limits?.rows.length, 1);
  assert.deepEqual(
    found.limitsNow?.rows.map((r) => r.key),
    ["five_hour", "seven_day"],
  );
});

test("chain: gate: limits.publish false publishes neither part", () => {
  const found = collect(
    '{"timezone":"UTC","hostLabel":"testhost","limits":{"enabled":true,"publish":false}}',
  );
  assert.equal(found.limits, undefined);
  assert.equal(found.limitsNow, undefined);
});

test("chain: gate: the local page (local: true) builds both parts with the default config", () => {
  const found = collect('{"timezone":"UTC","hostLabel":"testhost"}', { local: true });
  assert.equal(found.limits?.rows.length, 1);
  assert.equal(found.limitsNow?.rows.length, 2);
});

test("chain: gate: no row value is a source word", () => {
  const found = collect(
    '{"timezone":"UTC","hostLabel":"testhost","limits":{"publish":true,"oauthUsage":true}}',
  );
  const values = [...(found.limits?.rows ?? []), ...(found.limitsNow?.rows ?? [])].flatMap((r) =>
    Object.values(r.values),
  );
  assert.ok(values.length > 0, "control: there are limit rows");
  for (const word of ["statusline", "manual", "oauth"]) assert.equal(values.includes(word), false, word);
});

test("chain: gate: with the endpoint off every product and usd_per_pct cell is null (control: on, the split is there)", () => {
  const cells = ["claude_code_pct", "cowork_pct", "chat_pct", "other_pct", "usd_per_pct"];
  const off = collect('{"timezone":"UTC","hostLabel":"testhost","limits":{"publish":true}}');
  for (const row of [...(off.limits?.rows ?? []), ...(off.limitsNow?.rows ?? [])]) {
    for (const cell of cells) assert.equal(row.values[cell], null, `${row.key} ${cell}`);
  }
  const on = collect('{"timezone":"UTC","hostLabel":"testhost","limits":{"publish":true,"oauthUsage":true}}');
  assert.equal(on.limits?.rows[0]?.values.claude_code_pct, 30);
  assert.equal(on.limitsNow?.rows.find((r) => r.key === "seven_day")?.values.chat_pct, 10);
});

test("chain: gate: the endpoint wording is in docs/configuration.md verbatim", () => {
  assert.ok(readFileSync("docs/configuration.md", "utf8").includes(OAUTH_USAGE_WORDING));
  assert.ok(OAUTH_USAGE_WORDING.endsWith("Your account, your decision."));
});
