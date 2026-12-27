import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { type LimitsDeps, limitsCommand } from "../../src/cli/limits.js";
import { status } from "../../src/cli/status.js";
import { syncCommand } from "../../src/cli/sync.js";
import { openStore } from "../../src/store/index.js";

// The week's split by product through `meter sync` and `meter limits`, end to end on a temp store. The endpoint and the
// Keychain are injected; the token is a fake (`cc_test_fake_token`).

const LOCAL = resolve("tests/fixtures/claude-code");

interface Env {
  dir: string;
  db: string;
  config: string;
  status: string;
}

function tempEnv(): Env {
  const dir = mkdtempSync(join(tmpdir(), "meter-breakdown-cli-"));
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ timezone: "UTC", limits: { enabled: true, oauthUsage: true } }));
  return { dir, db: join(dir, "store", "m.db"), config, status: join(dir, "status.json") };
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
      env: {
        HOME: env.dir,
        METER_LOCK_DIR: env.dir,
        METER_STATUS: env.status,
        METER_NOW: "2026-12-01T15:40:00Z",
      },
    },
    [syncCommand(deps), limitsCommand(deps), status],
  );
  return { code, out, err };
}

const WITH_BREAKDOWN = {
  five_hour: { utilization: 12, resets_at: "2026-12-01T19:00:00+00:00" },
  seven_day: { utilization: 70, resets_at: "2026-12-02T20:00:00+00:00" },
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

function breakdownRows(env: Env): string[] {
  const store = openStore(env.db);
  const rows = store.db
    .prepare(
      "SELECT fetched_at, key, display_name, percent, percent_of_limit, window_started_at, as_of FROM limit_breakdown ORDER BY rowid",
    )
    .all()
    .map(
      (r) =>
        `${r.fetched_at} ${r.key} ${r.display_name} ${r.percent} ${r.percent_of_limit} ${r.window_started_at} ${r.as_of}`,
    );
  store.close();
  return rows;
}

test("meter limits --dry-run prints the product rows after the windows and stores nothing", async () => {
  const env = tempEnv();
  const result = await run(["limits", "--dry-run"], env, answering(WITH_BREAKDOWN));
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out,
    "5-hour 12% resets 2026-12-01T19:00:00.000Z\n" +
      "week 70% resets 2026-12-02T20:00:00.000Z\n" +
      "this week by product (since 2026-11-25T20:00:00.222Z, as of 2026-12-01T15:37:34.236Z):\n" +
      "  Claude Code 77% of the week, 54% of the limit\n" +
      "  Chats 0% of the week, 0% of the limit\n" +
      "  Cowork 23% of the week, 16% of the limit\n" +
      "  Other 0% of the week, 0% of the limit\n" +
      "limits: dry run, nothing stored\n",
  );
  assert.equal(existsSync(env.db), false);
});

test("sync stores the breakdown with the same fetch time as the windows; its line is the one of today", async () => {
  const env = tempEnv();
  const result = await run(["sync", "--root", LOCAL], env, answering(WITH_BREAKDOWN));
  assert.equal(result.code, 0, result.err);
  assert.ok(result.out.includes("limits: 7d 70% · 5h 12%\n"), result.out);
  assert.deepEqual(breakdownRows(env), [
    "2026-12-01T15:40:00.000Z claude_code Claude Code 77 54 2026-11-25T20:00:00.222Z 2026-12-01T15:37:34.236Z",
    "2026-12-01T15:40:00.000Z chat Chats 0 0 2026-11-25T20:00:00.222Z 2026-12-01T15:37:34.236Z",
    "2026-12-01T15:40:00.000Z cowork Cowork 23 16 2026-11-25T20:00:00.222Z 2026-12-01T15:37:34.236Z",
    "2026-12-01T15:40:00.000Z other Other 0 0 2026-11-25T20:00:00.222Z 2026-12-01T15:37:34.236Z",
  ]);
});

test("a malformed breakdown: the 7-day figure is stored, exit 0, one line counts what was skipped", async () => {
  const env = tempEnv();
  const result = await run(
    ["sync", "--root", LOCAL],
    env,
    answering({
      ...WITH_BREAKDOWN,
      seven_day_breakdown: { as_of: "now", window_started_at: "then", rows: [] },
    }),
  );
  assert.equal(result.code, 0, result.err);
  assert.ok(result.out.includes("limits: 7d 70% · 5h 12%\n"), result.out);
  assert.ok(result.out.includes("limits: by product: 1 skipped (unexpected shape)\n"), result.out);
  assert.deepEqual(breakdownRows(env), []);
  const store = openStore(env.db);
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM limit_snapshots").get()?.n, 2);
  store.close();
});

test("an answer without a breakdown prints nothing about products and stores no breakdown row", async () => {
  const env = tempEnv();
  const { seven_day_breakdown: _dropped, ...plain } = WITH_BREAKDOWN;
  const dry = await run(["limits", "--dry-run"], env, answering(plain));
  assert.equal(
    dry.out,
    "5-hour 12% resets 2026-12-01T19:00:00.000Z\nweek 70% resets 2026-12-02T20:00:00.000Z\nlimits: dry run, nothing stored\n",
  );
  const real = await run(["limits"], env, answering(plain));
  assert.ok(real.out.startsWith("limits: 7d 70% · 5h 12%\n5-hour 12% used, "), real.out);
  assert.doesNotMatch(real.out, /product/);
  assert.deepEqual(breakdownRows(env), []);
});
