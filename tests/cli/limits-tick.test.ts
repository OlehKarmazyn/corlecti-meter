import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { status } from "../../src/cli/status.js";
import { syncCommand } from "../../src/cli/sync.js";
import type { StatusLimits, StatusObject } from "../../src/contract/status.js";
import { openStore, setMeta } from "../../src/store/index.js";
import { validate } from "../contract/validate.js";

// Between two full syncs the job reads the plan limits alone. No log was read, so the usage figures cannot have changed, and
// counting them again takes a minute of processor time a day on a large store: only the `limits` of status.json are written anew.
// Two things are held here: that part is what `meter status` would write at the same moment, and the whole file is written
// again whenever something else in it could have changed. A made-up cost in the file shows which of the two happened.

const LOGS = resolve("tests/fixtures/claude-code");
const RESET = "2026-10-05T12:00:00Z";
const NOON = "2026-10-02T12:00:00Z";
const FIVE_PAST = "2026-10-02T12:05:00Z";
const MARK = 987654;

interface Mac {
  dir: string;
  /** what the usage endpoint answers; null: 500 */
  answer: Record<string, unknown> | null;
}

function mac(config: Record<string, unknown> = {}): Mac {
  const dir = mkdtempSync(join(tmpdir(), "meter-limits-tick-"));
  mkdirSync(join(dir, "spool"));
  const made: Mac = { dir, answer: null };
  configure(made, config);
  return made;
}

function configure(m: Mac, config: Record<string, unknown>): void {
  writeFileSync(join(m.dir, "config.json"), JSON.stringify({ timezone: "UTC", claudeDir: LOGS, ...config }));
}

/** One reading of the status line, waiting in the spool. */
function reading(m: Mac, at: string, window: "five_hour" | "seven_day", used: number, resets = RESET): void {
  writeFileSync(
    join(m.dir, "spool", `limits-${at.slice(0, 10)}.jsonl`),
    `${JSON.stringify({ at, window, used_pct: used, resets_at: Date.parse(resets) / 1000 })}\n`,
    { flag: "a" },
  );
}

async function run(m: Mac, argv: string[], now: string): Promise<string> {
  let out = "";
  let err = "";
  const sync = syncCommand({
    limitsFetch: async () =>
      m.answer === null
        ? new Response("no", { status: 500 })
        : new Response(JSON.stringify(m.answer), { status: 200 }),
    readClaudeToken: async () => ({ state: "ok", token: "cc_test_fake_token" }),
    uptimeSeconds: () => 86400,
    spoolSettle: async () => {},
  });
  await main(
    [...argv, "--db", join(m.dir, "m.db"), "--config", join(m.dir, "config.json")],
    {
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
      env: { HOME: m.dir, METER_LOCK_DIR: m.dir, METER_STATUS: join(m.dir, "status.json"), METER_NOW: now },
    },
    [sync, status],
  );
  assert.doesNotMatch(err, /^status: /m);
  return out;
}

const file = (m: Mac): string => join(m.dir, "status.json");
const read = (m: Mac): StatusObject => JSON.parse(readFileSync(file(m), "utf8")) as StatusObject;

/** Puts the made-up cost into the file; a full run writes over it. */
function mark(m: Mac): void {
  const status = read(m);
  status.today.cost_usd = MARK;
  writeFileSync(file(m), JSON.stringify(status));
}

/** The tick at `now`; whether it wrote the limits alone. */
async function tick(m: Mac, now: string): Promise<boolean> {
  const out = await run(m, ["sync", "--scheduled"], now);
  assert.match(out, /^sync: limits only/m, "the tick had something to read");
  return read(m).today.cost_usd === MARK;
}

/** A Mac after a full sync at noon with a 7-day reading, a made-up cost in its file, and a new reading in the spool. */
async function between(config: Record<string, unknown> = {}): Promise<Mac> {
  const m = mac(config);
  reading(m, "2026-10-02T11:50:00Z", "seven_day", 40);
  await run(m, ["sync", "--scheduled"], NOON);
  mark(m);
  reading(m, "2026-10-02T12:04:00Z", "seven_day", 41);
  return m;
}

/** What `meter status` writes at `now` on the same store, without the stamp of the figures. */
async function full(m: Mac, now: string): Promise<StatusObject> {
  await run(m, ["status"], now);
  const { figures: _, ...rest } = read(m);
  return rest as StatusObject;
}

/** The light file at `now` is the full one: compared after the made-up cost is taken back. */
async function assertSame(m: Mac, now: string): Promise<StatusLimits> {
  const cost = JSON.parse(readFileSync(join(m.dir, "cost"), "utf8")) as number;
  assert.equal(await tick(m, now), true, "the tick was the light one");
  const { figures: _, ...light } = read(m);
  light.today.cost_usd = cost;
  assert.deepEqual(light, await full(m, now));
  const schema = JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8"));
  assert.deepEqual(validate(schema, light), []);
  return light.limits as StatusLimits;
}

/** A full sync at noon, its real cost kept beside the store, the made-up one in the file. */
async function synced(m: Mac, now = NOON): Promise<void> {
  await run(m, ["sync", "--scheduled"], now);
  writeFileSync(join(m.dir, "cost"), JSON.stringify(read(m).today.cost_usd));
  mark(m);
}

test("a tick between two full syncs writes the limits and the time, and leaves the figures", async () => {
  const m = await between();
  assert.equal(await tick(m, FIVE_PAST), true);
  const now = read(m);
  assert.equal(now.generatedAt, "2026-10-02T12:05:00.000Z");
  assert.equal(now.limits?.windows[0]?.utilization, 41);
});

test("the same as a full run: both windows, a grant, the switches, no forecast of a limit that runs out", async () => {
  const m = mac({ limits: { publish: true, notify: { week: true }, plan: "Max 5x" } });
  reading(m, "2026-10-02T09:00:00Z", "seven_day", 50);
  reading(m, "2026-10-02T11:00:00Z", "five_hour", 12, "2026-10-02T14:00:00Z");
  // a session at work after points were given back: its fifth figure, in the tick, is the one that proves it
  reading(m, "2026-10-02T11:00:00Z", "seven_day", 17);
  reading(m, "2026-10-02T11:20:00Z", "seven_day", 18);
  reading(m, "2026-10-02T11:40:00Z", "seven_day", 19);
  reading(m, "2026-10-02T11:55:00Z", "seven_day", 20);
  await synced(m);
  assert.equal(read(m).limits?.grants?.length ?? 0, 0);
  reading(m, "2026-10-02T12:04:00Z", "seven_day", 21);
  reading(m, "2026-10-02T12:04:30Z", "five_hour", 30, "2026-10-02T14:00:00Z");
  const limits = await assertSame(m, FIVE_PAST);
  assert.deepEqual(
    limits.windows.map((w) => w.utilization),
    [30, 21],
  );
  assert.equal(limits.grants?.length, 1);
  assert.equal(limits.plan, "Max 5x");
  assert.notEqual(limits.forecast?.verdict, "short");
});

test("the same as a full run: the forecast that the week runs out appears with the reading of the tick", async () => {
  const m = mac();
  reading(m, "2026-09-29T12:00:00Z", "seven_day", 5);
  await synced(m);
  assert.notEqual(read(m).limits?.forecast?.verdict, "short");
  reading(m, "2026-10-02T12:04:00Z", "seven_day", 85);
  const limits = await assertSame(m, FIVE_PAST);
  assert.equal(limits.forecast?.verdict, "short");
});

test("the same as a full run: a window whose reset has passed since the full one is gone", async () => {
  const m = mac({ service: { intervalSeconds: 3600 } });
  reading(m, "2026-10-02T11:50:00Z", "five_hour", 90, "2026-10-02T12:20:00Z");
  await synced(m);
  reading(m, "2026-10-02T12:29:00Z", "seven_day", 41);
  const limits = await assertSame(m, "2026-10-02T12:30:00Z");
  assert.deepEqual(
    limits.windows.map((w) => w.window),
    ["seven_day"],
  );
});

const SPLIT = {
  five_hour: { utilization: 12, resets_at: "2026-10-02T14:00:00+00:00" },
  seven_day: { utilization: 70, resets_at: "2026-10-05T12:00:00+00:00" },
  seven_day_breakdown: {
    as_of: "2026-10-02T12:10:00+00:00",
    window_started_at: "2026-10-01T11:00:00+00:00",
    rows: [
      { key: "claude_code", display_name: "Claude Code", percent: 77, percent_of_limit: 54 },
      { key: "chat", display_name: "Chats", percent: 23, percent_of_limit: 16 },
    ],
  },
};

test("the same as a full run: the split by product with its dollars", async () => {
  const m = mac({ limits: { oauthUsage: true } });
  m.answer = SPLIT;
  await synced(m);
  const breakdown = (await assertSame(m, "2026-10-02T12:10:00Z")).breakdown;
  assert.equal(breakdown?.withheld, null);
  assert.ok((breakdown?.usdPerPercent ?? 0) > 0, JSON.stringify(breakdown));
});

test("the same as a full run: the endpoint fails, the last figures stay with the reason", async () => {
  const m = mac({ limits: { oauthUsage: true } });
  m.answer = SPLIT;
  await synced(m);
  m.answer = null;
  const limits = await assertSame(m, "2026-10-02T12:10:00Z");
  assert.notEqual(limits.problem, null);
});

test("a second tick is light too", async () => {
  const m = await between();
  assert.equal(await tick(m, FIVE_PAST), true);
  reading(m, "2026-10-02T12:09:00Z", "seven_day", 42);
  assert.equal(await tick(m, "2026-10-02T12:10:00Z"), true);
});

test("the whole file on a new local day, by the zone of the config", async () => {
  const m = mac({ timezone: "Asia/Tokyo", service: { intervalSeconds: 86400 } });
  await run(m, ["sync", "--scheduled"], "2026-10-02T14:50:00Z");
  mark(m);
  reading(m, "2026-10-02T14:55:00Z", "seven_day", 41);
  assert.equal(await tick(m, "2026-10-02T14:56:00Z"), true, "23:56 in Tokyo");
  reading(m, "2026-10-02T15:00:30Z", "seven_day", 41);
  assert.equal(await tick(m, "2026-10-02T15:01:00Z"), false, "00:01 in Tokyo");
});

test("the whole file when status.json is missing, broken, of another version, without its stamp or without its limits", async () => {
  for (const spoil of [
    (m: Mac) => rmSync(file(m)),
    (m: Mac) => writeFileSync(file(m), '{"schema":"corlecti-meter/status@1",'),
    (m: Mac) => writeFileSync(file(m), "[]"),
    (m: Mac) => writeFileSync(file(m), JSON.stringify({ ...read(m), schema: "corlecti-meter/status@2" })),
    (m: Mac) => writeFileSync(file(m), JSON.stringify({ ...read(m), figures: undefined })),
    (m: Mac) => writeFileSync(file(m), JSON.stringify({ ...read(m), figures: { at: "soon", of: "x" } })),
  ]) {
    const m = await between();
    spoil(m);
    assert.equal(await tick(m, FIVE_PAST), false, spoil.toString());
  }
});

test("the whole file when its figures are older than a full sync should be, or from the future", async () => {
  // a full sync whose own status stage failed: the clock of the job runs on, the file does not
  const m = await between({ service: { intervalSeconds: 3600 } });
  const store = openStore(join(m.dir, "m.db"));
  setMeta(store, "last_sync_at", "2026-10-02T12:50:00.000Z");
  store.close();
  assert.equal(await tick(m, "2026-10-02T13:00:00Z"), false);

  const ahead = await between();
  const later = read(ahead);
  writeFileSync(
    file(ahead),
    JSON.stringify({ ...later, figures: { ...later.figures, at: "2026-10-02T18:00:00.000Z" } }),
  );
  assert.equal(await tick(ahead, FIVE_PAST), false);
});

test("the whole file when the config changed, when logs were read, and when a board was published to", async () => {
  const other = await between();
  configure(other, { menuBar: { title: { metric: "limit7d" } } });
  assert.equal(await tick(other, FIVE_PAST), false);
  assert.equal(read(other).display?.title.metric, "limit7d");

  const ingested = await between();
  const store = openStore(join(ingested.dir, "m.db"));
  setMeta(store, "last_ingest_at", "2026-10-02T12:03:00.000Z");
  store.close();
  assert.equal(await tick(ingested, FIVE_PAST), false);

  const partly = await between();
  const left = openStore(join(partly.dir, "m.db"));
  setMeta(left, "blocked_files", "1");
  left.close();
  assert.equal(await tick(partly, FIVE_PAST), false, "a run by hand that could not read one folder");
  assert.match(JSON.stringify(read(partly).warnings), /not read|unread|may not/i);

  const published = await between({ publish: { boardId: "11111111-1111-4111-8111-111111111111" } });
  const synced = openStore(join(published.dir, "m.db"));
  setMeta(synced, "last_run:default", '{"at":"2026-10-02T12:03:00.000Z","outcome":"ok"}');
  synced.close();
  assert.equal(await tick(published, FIVE_PAST), false);
  assert.equal(read(published).targets?.[0]?.lastRun?.at, "2026-10-02T12:03:00.000Z");
});

test("the whole file while Claude Code has left no log: the first one may have come", async () => {
  const m = mac({ claudeDir: undefined });
  await run(m, ["sync", "--scheduled"], NOON);
  assert.equal(read(m).noLogs, true);
  mark(m);
  reading(m, "2026-10-02T12:04:00Z", "seven_day", 41);
  assert.equal(await tick(m, FIVE_PAST), false);
});
