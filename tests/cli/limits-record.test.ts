import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { limitsCommand, limitsRecordCommand } from "../../src/cli/limits.js";
import { openStore } from "../../src/store/index.js";
import { writeLimitReadings } from "../../src/store/limits.js";

// `meter limits record <pct>`: a reading typed by hand, the
// last fallback of the source chain.

interface Env {
  dir: string;
  db: string;
  config: string;
}

function tempEnv(config: Record<string, unknown> = {}): Env {
  const dir = mkdtempSync(join(tmpdir(), "meter-limits-record-"));
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify({ timezone: "UTC", ...config }));
  return { dir, db: join(dir, "store", "m.db"), config: path };
}

async function run(argv: string[], env: Env, now = "2026-12-09T12:00:00Z") {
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
      env: { HOME: env.dir, METER_LOCK_DIR: env.dir, METER_NOW: now },
    },
    [limitsCommand({ spoolSettle: async () => {} }), limitsRecordCommand()],
  );
  return { code, out, err };
}

function rows(env: Env): unknown[][] {
  const store = openStore(env.db);
  const all = store.db
    .prepare(
      "SELECT fetched_at, window, utilization, resets_at, source, plan_name, plan_origin FROM limit_snapshots ORDER BY fetched_at",
    )
    .all()
    .map((r) => [r.fetched_at, r.window, r.utilization, r.resets_at, r.source, r.plan_name, r.plan_origin]);
  store.close();
  return all;
}

test("chain: record: without --resets the reading takes the reset of the newest reading of its window still ahead", async () => {
  const env = tempEnv({ limits: { plan: "Max 5x" } });
  mkdirSync(join(env.dir, "store"));
  const store = openStore(env.db);
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-01T10:00:00.000Z",
        window: "seven_day",
        utilization: 90,
        resetsAt: "2026-12-05T09:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-12-06T10:00:00.000Z",
        window: "seven_day",
        utilization: 30,
        resetsAt: "2026-12-12T09:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: null, name: null, origin: null },
  );
  store.close();
  const result = await run(["limits", "record", "42"], env);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "limits: recorded seven_day 42% (resets 2026-12-12T09:00:00.000Z)\n");
  assert.deepEqual(rows(env).at(-1), [
    "2026-12-09T12:00:00.000Z",
    "seven_day",
    42,
    "2026-12-12T09:00:00.000Z",
    "manual",
    "Max 5x",
    "user",
  ]);
});

test("chain: record: --window five_hour and --resets take any valid ISO time", async () => {
  const env = tempEnv();
  const result = await run(
    ["limits", "record", "12.5", "--window", "five_hour", "--resets", "2026-12-09T15:00:00+01:00"],
    env,
  );
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(rows(env), [
    ["2026-12-09T12:00:00.000Z", "five_hour", 12.5, "2026-12-09T14:00:00.000Z", "manual", null, null],
  ]);
});

test("chain: record: no reading with a reset still ahead and no --resets is exit 2 with the sentence", async () => {
  const env = tempEnv();
  const result = await run(["limits", "record", "42"], env);
  assert.equal(result.code, 2);
  assert.equal(
    result.err,
    "limits record: no seven_day reading with a reset still ahead; pass --resets <ISO time>\n",
  );
  assert.equal(result.out, "");
});

test("chain: record: a percentage that is not a number from 0 to 100 is exit 2 and stores nothing", async () => {
  for (const bad of ["101", "-1", "abc", "4 2", ""]) {
    const env = tempEnv();
    const result = await run(["limits", "record", bad, "--resets", "2026-12-12T09:00:00Z"], env);
    assert.equal(result.code, 2, bad);
    assert.equal(result.err, `limits record: unexpected argument "${bad}": not a percentage from 0 to 100\n`);
    assert.equal(existsSync(env.db), false, bad);
  }
});

test("chain: record: no percentage, a bad window or a bad --resets is exit 2", async () => {
  const env = tempEnv();
  const none = await run(["limits", "record"], env);
  assert.equal(none.code, 2);
  assert.equal(none.err, "limits record: give the percentage used, 0 to 100\n");
  const window = await run(["limits", "record", "4", "--window", "monthly"], env);
  assert.equal(window.code, 2);
  assert.equal(
    window.err,
    'limits record: --window must be seven_day, five_hour or seven_day_<scope>, got "monthly"\n',
  );
  const resets = await run(["limits", "record", "4", "--resets", "next friday"], env);
  assert.equal(resets.code, 2);
  assert.equal(resets.err, 'limits record: --resets "next friday" is not an ISO time\n');
  assert.equal(existsSync(env.db), false);
});

test("chain: record: --dry-run prints what it would record and creates no store", async () => {
  const env = tempEnv();
  const result = await run(["limits", "record", "42", "--resets", "2026-12-12T09:00:00Z", "--dry-run"], env);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "limits: would record seven_day 42% (resets 2026-12-12T09:00:00.000Z)\n");
  assert.equal(existsSync(env.db), false);
  assert.equal(existsSync(join(env.dir, "store")), false);
});

test("chain: record: limits.enabled false refuses (exit 2) and stores nothing", async () => {
  const env = tempEnv({ limits: { enabled: false } });
  const result = await run(["limits", "record", "42", "--resets", "2026-12-12T09:00:00Z"], env);
  assert.equal(result.code, 2);
  assert.equal(existsSync(env.db), false);
});

test("record: --window seven_day_fable and --at a past time store that reading at that time", async () => {
  const env = tempEnv();
  const result = await run(
    [
      "limits",
      "record",
      "12.2",
      "--window",
      "seven_day_fable",
      "--at",
      "2026-12-08T10:00:00Z",
      "--resets",
      "2026-12-12T09:00:00Z",
    ],
    env,
  );
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "limits: recorded seven_day_fable 12.2% (resets 2026-12-12T09:00:00.000Z)\n");
  assert.deepEqual(rows(env), [
    ["2026-12-08T10:00:00.000Z", "seven_day_fable", 12.2, "2026-12-12T09:00:00.000Z", "manual", null, null],
  ]);
});

test("record: --at in the future, more than 7 days back or not a time is exit 2 and stores nothing", async () => {
  const env = tempEnv();
  const ahead = await run(
    ["limits", "record", "4", "--at", "2026-12-09T12:01:00Z", "--resets", "2026-12-12T09:00:00Z"],
    env,
  );
  assert.equal(ahead.code, 2);
  assert.equal(ahead.err, 'limits record: --at "2026-12-09T12:01:00Z" is in the future\n');
  const old = await run(
    ["limits", "record", "4", "--at", "2026-12-02T11:59:00Z", "--resets", "2026-12-12T09:00:00Z"],
    env,
  );
  assert.equal(old.code, 2);
  assert.equal(old.err, 'limits record: --at "2026-12-02T11:59:00Z" is more than 7 days back\n');
  const bad = await run(
    ["limits", "record", "4", "--at", "yesterday", "--resets", "2026-12-12T09:00:00Z"],
    env,
  );
  assert.equal(bad.code, 2);
  assert.equal(bad.err, 'limits record: --at "yesterday" is not an ISO time\n');
  assert.equal(existsSync(env.db), false);
});

test("record: a bad scope in --window is exit 2", async () => {
  const env = tempEnv();
  const result = await run(
    ["limits", "record", "4", "--window", "seven_day_Fable", "--resets", "2026-12-12T09:00:00Z"],
    env,
  );
  assert.equal(result.code, 2);
  assert.equal(existsSync(env.db), false);
});

test("limits: a real run prints one line per grant of the running windows after the figures", async () => {
  const env = tempEnv();
  mkdirSync(join(env.dir, "store"));
  const store = openStore(env.db);
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-09T09:00:00.000Z",
        window: "seven_day",
        utilization: 66,
        resetsAt: "2026-12-12T09:00:00.000Z",
        source: "manual",
      },
      {
        at: "2026-12-09T10:00:00.000Z",
        window: "seven_day",
        utilization: 19,
        resetsAt: "2026-12-12T09:00:00.000Z",
        source: "manual",
      },
    ],
    { tier: null, name: null, origin: null },
  );
  store.close();
  const result = await run(["limits"], env);
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out,
    [
      "week 19% used, resets 2026-12-12 09:00",
      "given back: week 66% → 19% at 2026-12-09 10:00 (+47 pts)",
      "newest reading: 2 hours ago",
      "",
    ].join("\n"),
  );
});

test("limits: a grant from a fractional figure prints both figures to one decimal, as its points", async () => {
  const env = tempEnv();
  mkdirSync(join(env.dir, "store"));
  const store = openStore(env.db);
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-09T09:00:00.000Z",
        window: "seven_day_fable",
        utilization: 12.5,
        resetsAt: "2026-12-12T09:00:00.000Z",
        source: "manual",
      },
      {
        at: "2026-12-09T10:00:00.000Z",
        window: "seven_day_fable",
        utilization: 0,
        resetsAt: "2026-12-12T09:00:00.000Z",
        source: "manual",
      },
    ],
    { tier: null, name: null, origin: null },
  );
  store.close();
  const result = await run(["limits"], env);
  assert.equal(result.code, 0, result.err);
  assert.ok(
    result.out.includes("given back: week · Fable 12.5% → 0% at 2026-12-09 10:00 (+12.5 pts)\n"),
    result.out,
  );
});
