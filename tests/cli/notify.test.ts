import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { limitsCommand } from "../../src/cli/limits.js";
import { notifyOpenCommand, notifyTestCommand } from "../../src/cli/notify.js";
import { syncCommand } from "../../src/cli/sync.js";
import type { Exec } from "../../src/secrets/index.js";
import { openStore } from "../../src/store/index.js";
import { type ClickTarget, keepClickTarget } from "../../src/store/notices.js";

// The notices of `meter sync`: they follow the limits stage of the full sync and of the tick in between, once per window. The
// exec only records, the readings come through the status-line spool, nothing appears on the screen.

const RESETS = Date.UTC(2026, 11, 16, 16) / 1000;

interface Mac {
  dir: string;
  calls: { file: string; args: string[] }[];
  fails: boolean;
}

function mac(limits: unknown): Mac {
  const dir = mkdtempSync(join(tmpdir(), "meter-notify-cli-"));
  mkdirSync(join(dir, ".claude", "projects"), { recursive: true });
  mkdirSync(join(dir, "store", "spool"), { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ timezone: "UTC", limits }));
  return { dir, calls: [], fails: false };
}

/** What the status line leaves for the next run: one 5-hour reading. */
function reading(m: Mac, at: string, used: number, resets = RESETS): void {
  const line = { at, window: "five_hour", used_pct: used, resets_at: resets };
  writeFileSync(join(m.dir, "store", "spool", "limits-2026-12-16.jsonl"), `${JSON.stringify(line)}\n`);
}

async function run(m: Mac, argv: string[], now: string) {
  let out = "";
  let err = "";
  const exec: Exec = async (file, args) => {
    m.calls.push({ file, args });
    if (m.fails) throw new Error("not allowed");
    return { stdout: "" };
  };
  const io = {
    out: (text: string) => {
      out += text;
    },
    err: (text: string) => {
      err += text;
    },
    env: { HOME: m.dir, METER_LOCK_DIR: m.dir, METER_STATUS: join(m.dir, "status.json"), METER_NOW: now },
  };
  const deps = { exec, uptimeSeconds: () => 86400, spoolSettle: async () => {} };
  const files = ["--db", join(m.dir, "store", "m.db"), "--config", join(m.dir, "config.json")];
  const code = await main([...argv, ...files], io, [
    syncCommand(deps),
    limitsCommand(deps),
    notifyTestCommand({ exec }),
  ]);
  return { code, out, err };
}

const ON = { notify: { fiveHour: true, week: true } };
const shown = (m: Mac) => m.calls.map((call) => call.args.at(-2));

test("a full sync gives the notice once; the ticks after it stay silent about that window", async () => {
  const m = mac(ON);
  reading(m, "2026-12-16T11:58:00Z", 82);
  const first = await run(m, ["sync"], "2026-12-16T12:00:00Z");
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /^notify: "5-hour limit: 82% used" through macOS itself$/m);
  assert.deepEqual(shown(m), ["5-hour limit: 82% used"]);
  reading(m, "2026-12-16T12:04:00Z", 88, RESETS + 1);
  const tick = await run(m, ["sync", "--scheduled"], "2026-12-16T12:05:00Z");
  assert.match(tick.out, /sync: limits only/);
  assert.equal(m.calls.length, 1);
});

test("the tick between two full syncs gives the notice too", async () => {
  const m = mac(ON);
  await run(m, ["sync"], "2026-12-16T12:00:00Z");
  reading(m, "2026-12-16T12:04:00Z", 82);
  const tick = await run(m, ["sync", "--scheduled"], "2026-12-16T12:05:00Z");
  assert.match(tick.out, /^notify: /m);
  assert.deepEqual(shown(m), ["5-hour limit: 82% used"]);
});

test("the weekly forecast of the menu's warning is said once, in the config's zone", async () => {
  const m = mac(ON);
  const resets = Date.UTC(2026, 11, 20, 20) / 1000;
  const line = (at: string, used: number) =>
    `${JSON.stringify({ at, window: "seven_day", used_pct: used, resets_at: resets })}\n`;
  const spool = join(m.dir, "store", "spool", "limits-2026-12-16.jsonl");
  writeFileSync(spool, line("2026-12-14T08:00:00Z", 10) + line("2026-12-16T11:58:00Z", 78));
  const first = await run(m, ["sync"], "2026-12-16T12:00:00Z");
  // 78% in the first 64 h of the week that began on Sunday 13 Dec 20:00: 100% after 82 h
  assert.match(first.out, /^notify: "The weekly limit may not last" through macOS itself$/m);
  assert.equal(m.calls[0]?.args.at(-1), "78% used. At this pace it is used up before the reset, Sun 20:00.");
  writeFileSync(spool, line("2026-12-16T12:04:00Z", 79));
  await run(m, ["sync", "--scheduled"], "2026-12-16T12:05:00Z");
  assert.equal(m.calls.length, 1);
});

test("a notice that fails is one line, no exit code, and is not tried again", async () => {
  const m = mac(ON);
  m.fails = true;
  reading(m, "2026-12-16T11:58:00Z", 82);
  const first = await run(m, ["sync"], "2026-12-16T12:00:00Z");
  assert.equal(first.code, 0);
  assert.equal(first.err.match(/^notify: "5-hour limit: 82% used" was not shown: not allowed$/gm)?.length, 1);
  reading(m, "2026-12-16T12:04:00Z", 83);
  await run(m, ["sync", "--scheduled"], "2026-12-16T12:05:00Z");
  assert.equal(m.calls.length, 1);
});

test("no notice in a dry run, from meter limits, with the switches off or with the limits off", async () => {
  for (const [limits, argv] of [
    [ON, ["sync", "--dry-run"]],
    [ON, ["limits"]],
    [{}, ["sync"]],
    [{ notify: { fiveHour: false, week: true } }, ["sync"]],
    [{ enabled: false, ...ON }, ["sync"]],
  ] as [unknown, string[]][]) {
    const m = mac(limits);
    reading(m, "2026-12-16T11:58:00Z", 82);
    await run(m, argv, "2026-12-16T12:00:00Z");
    assert.deepEqual(m.calls, [], argv.join(" "));
  }
});

test("readings from before a sleep say nothing when the Mac wakes", async () => {
  const m = mac(ON);
  reading(m, "2026-12-16T11:58:00Z", 82);
  await run(m, ["sync"], "2026-12-16T14:00:00Z");
  assert.deepEqual(m.calls, []);
});

test("an unreadable memory is no failure: the notice is given and the memory made anew", async () => {
  const m = mac(ON);
  await run(m, ["sync"], "2026-12-16T11:55:00Z");
  const store = openStore(join(m.dir, "store", "m.db"));
  store.db.exec("INSERT INTO meta (key, value) VALUES ('limits_notified', '{broken')");
  store.close();
  reading(m, "2026-12-16T11:58:00Z", 82);
  const result = await run(m, ["sync"], "2026-12-16T12:00:00Z");
  assert.equal(result.code, 0, result.err);
  assert.equal(m.calls.length, 1);
  await run(m, ["sync"], "2026-12-16T12:01:00Z");
  assert.equal(m.calls.length, 1);
});

test("notify test sends one sample, says which way and where the permission is, and that the notices are off", async () => {
  const m = mac({});
  const result = await run(m, ["notify", "test"], "2026-12-16T12:00:00Z");
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(shown(m), ["Corlecti Meter: a test"]);
  assert.match(result.out, /^Sent through macOS itself/);
  assert.match(result.out, /System Settings › Notifications › Script Editor/);
  assert.match(
    result.out,
    /The notices themselves are off: meter config set limits\.notify\.fiveHour true, limits\.notify\.week true, limits\.notify\.speed true, notify\.asleepMinutes 45$/m,
  );
});

test("notify test says nothing of notices that are off when only the speed notice is on", async () => {
  const m = mac({ notify: { speed: true } });
  const result = await run(m, ["notify", "test"], "2026-12-16T12:00:00Z");
  assert.equal(result.code, 0, result.err);
  assert.doesNotMatch(result.out, /are off/);
});

test("notify test counts the notice of a waiting session, with the plan limits on or off", async () => {
  for (const limits of [{}, { enabled: false }]) {
    const m = mac(limits);
    writeFileSync(
      join(m.dir, "config.json"),
      JSON.stringify({ timezone: "UTC", limits, notify: { asleepMinutes: 45 } }),
    );
    const { code, out, err } = await run(m, ["notify", "test"], "2026-12-16T12:00:00Z");
    assert.equal(code, 0, err);
    assert.doesNotMatch(out, /are off|no notice will come/);
  }
});

test("notify test --dry-run shows nothing on the screen; a failure exits 1", async () => {
  const m = mac(ON);
  const dry = await run(m, ["notify", "test", "--dry-run"], "2026-12-16T12:00:00Z");
  assert.equal(dry.code, 0);
  assert.match(dry.out, /^would send one notification through macOS itself: /);
  assert.deepEqual(m.calls, []);
  m.fails = true;
  const failed = await run(m, ["notify", "test"], "2026-12-16T12:00:00Z");
  assert.equal(failed.code, 1);
  assert.equal(failed.err, "notify test: not allowed\n");
});

/** The status line's 5-hour readings of a made-up morning; the window resets at 13:00. */
function burning(m: Mac, readings: [string, number][]): void {
  const resets_at = Date.UTC(2026, 10, 12, 13, 0) / 1000;
  const lines = readings.map(([time, used_pct]) =>
    JSON.stringify({ at: `2026-11-12T${time}Z`, window: "five_hour", used_pct, resets_at }),
  );
  writeFileSync(join(m.dir, "store", "spool", "limits-2026-11-12.jsonl"), `${lines.join("\n")}\n`);
}

test("a full sync says once that the 5-hour limit burns fast", async () => {
  const m = mac({ notify: { speed: true } });
  burning(m, [
    ["08:00:00", 0],
    ["08:12:20", 9],
    ["08:24:20", 33],
  ]);
  const first = await run(m, ["sync"], "2026-11-12T08:24:40Z");
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /^notify: "5-hour limit: \+24% in 12 min" through macOS itself$/m);
  assert.equal(
    m.calls[0]?.args.at(-1),
    "33% used. At this pace it ends at 08:58, 4 h 2 min before the reset.",
  );
  burning(m, [["08:37:10", 71]]);
  await run(m, ["sync", "--scheduled"], "2026-11-12T08:38:00Z");
  assert.equal(m.calls.length, 1);
});

test("a dry run says nothing of a limit that burns fast", async () => {
  const m = mac({ notify: { speed: true } });
  burning(m, [
    ["08:00:00", 0],
    ["08:12:20", 9],
    ["08:24:20", 33],
  ]);
  await run(m, ["limits"], "2026-11-12T08:24:30Z");
  await run(m, ["sync", "--dry-run"], "2026-11-12T08:24:40Z");
  assert.deepEqual(m.calls, []);
  await run(m, ["sync"], "2026-11-12T08:24:50Z");
  assert.equal(m.calls.length, 1);
});

test("the lower figure of an idle session makes no jump", async () => {
  const m = mac({ notify: { speed: true } });
  // had the 10% of an idle session counted, the 41% after it would read as 31 points in 10 minutes
  burning(m, [
    ["10:00:00", 40],
    ["10:10:00", 10],
    ["10:20:00", 41],
  ]);
  const result = await run(m, ["sync"], "2026-11-12T10:20:30Z");
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(m.calls, []);
});

test("idle sessions that print old figures do not hold back the notice at 80%", async () => {
  const m = mac({ notify: { fiveHour: true } });
  burning(m, [
    ["09:20:00", 60],
    ["09:30:00", 70],
    ["09:40:00", 85],
    ["09:44:00", 10],
    ["09:48:00", 25],
  ]);
  const result = await run(m, ["sync"], "2026-11-12T09:48:30Z");
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^notify: "5-hour limit: 85% used" through macOS itself$/m);
});

test("a notice that could not be shown is remembered for the menu, without its words, until one is shown", async () => {
  const m = mac(ON);
  const status = () => JSON.parse(readFileSync(join(m.dir, "status.json"), "utf8")).notify;
  m.fails = true;
  reading(m, "2026-12-16T11:58:00Z", 82);
  await run(m, ["sync"], "2026-12-16T12:00:00Z");
  const problem = { reason: "the last one could not be shown", since: "2026-12-16T12:00:00.000Z" };
  const notify = {
    asleepMinutes: null,
    sessionDone: false,
    sessionAsks: false,
    cacheExpires: false,
    hooks: "not installed",
  };
  assert.deepEqual(status(), { ...notify, problem });
  await run(m, ["notify", "test"], "2026-12-16T12:10:00Z");
  await run(m, ["sync"], "2026-12-16T12:15:00Z");
  assert.deepEqual(status(), { ...notify, problem }, "since when it stopped, not since the last try");
  m.fails = false;
  await run(m, ["notify", "test"], "2026-12-16T12:20:00Z");
  await run(m, ["sync"], "2026-12-16T12:25:00Z");
  assert.deepEqual(status(), notify);
});

// the click on a notification that carries a key

const KEY = "00000000000000a1";
const NOW = "2026-12-20T12:00:00Z";

/** Runs `meter notify open` over a history that keeps `target` under `KEY`; what was started and whether the page was made. */
async function click(target: ClickTarget | null, argv: string[], fails = false) {
  const m = mac({});
  const db = join(m.dir, "store", "m.db");
  if (target !== null) {
    const store = openStore(db);
    keepClickTarget(store, KEY, target, NOW);
    store.close();
  }
  let out = "";
  let pages = 0;
  const exec: Exec = async (file, args) => {
    m.calls.push({ file, args });
    if (fails) throw new Error("not there");
    return { stdout: "" };
  };
  const io = {
    out: (text: string) => {
      out += text;
    },
    err: () => {},
    env: { HOME: m.dir, METER_NOW: NOW },
  };
  const page = async () => {
    pages += 1;
    return 0;
  };
  const files = ["--db", db, "--config", join(m.dir, "config.json")];
  const code = await main(["notify", "open", ...argv, ...files], io, [notifyOpenCommand({ exec, page })]);
  return { code, out, pages, calls: m.calls };
}

test("notify open goes to the terminal's own address, else to the folder in the app, else to the app", async () => {
  const bundleId = "dev.zed.Zed";
  const url = "iterm2:reveal?sessionid=w0t0p0:AB";
  for (const [target, args] of [
    [{ bundleId, url }, [url]],
    [{ bundleId, folder: "/work/shop" }, ["-b", bundleId, "/work/shop"]],
    [{ bundleId }, ["-b", bundleId]],
  ] as [ClickTarget, string[]][]) {
    const got = await click(target, [KEY]);
    assert.deepEqual(got.calls, [{ file: "/usr/bin/open", args }]);
    assert.deepEqual([got.code, got.pages], [0, 0]);
  }
});

test("notify open checks the address again when it opens it", async () => {
  const got = await click({ bundleId: "dev.zed.Zed", url: "https://example.test/" }, [KEY]);
  assert.deepEqual(got.calls, [{ file: "/usr/bin/open", args: ["-b", "dev.zed.Zed"] }]);
});

test("notify open opens the page for a key it does not know, for no key and when the app cannot be opened", async () => {
  const target = { bundleId: "dev.zed.Zed" };
  for (const argv of [["0000000000000000"], []]) {
    const got = await click(target, argv);
    assert.deepEqual([got.code, got.pages, got.calls], [0, 1, []], argv.join(" "));
  }
  assert.equal((await click(null, [KEY])).pages, 1);
  assert.equal((await click(target, [KEY], true)).pages, 1);
});

test("notify open refuses a word that is no key", async () => {
  const got = await click({ bundleId: "dev.zed.Zed" }, ["../x"]);
  assert.deepEqual([got.code, got.calls, got.pages], [2, [], 0]);
});

test("notify open --dry-run says what it would open and opens nothing", async () => {
  const got = await click({ bundleId: "dev.zed.Zed" }, [KEY, "--dry-run"]);
  assert.equal(got.out, "would run: /usr/bin/open -b dev.zed.Zed\n");
  assert.deepEqual([got.calls, got.pages], [[], 0]);
  const unknown = await click(null, [KEY, "--dry-run"]);
  assert.equal(unknown.out, "would open the page\n");
  assert.equal(unknown.pages, 0);
});

test("notify open is in no list of commands", async () => {
  let out = "";
  const io = { out: (text: string) => (out += text), err: () => {}, env: {} };
  await main(["--help"], io);
  await main(["notify", "--help"], io);
  assert.match(out, /meter notify test/);
  assert.doesNotMatch(out, /notify open/);
});

// a used-up limit that is back

const BACK = { notify: { back: true } };

test("a used-up limit that has reset is told of by the next tick, with no new reading, and once", async () => {
  const m = mac(BACK);
  reading(m, "2026-12-16T11:39:00Z", 98, Date.UTC(2026, 11, 16, 11, 50) / 1000);
  await run(m, ["sync"], "2026-12-16T11:40:00Z");
  assert.equal(m.calls.length, 0);
  const tick = await run(m, ["sync", "--scheduled"], "2026-12-16T11:52:00Z");
  assert.equal(tick.code, 0, tick.err);
  assert.match(tick.out, /^notify: "The 5-hour limit is back" through macOS itself$/m);
  assert.equal(m.calls[0]?.args.at(-1), "It was used up to 98%.");
  await run(m, ["sync"], "2026-12-16T11:57:00Z");
  assert.equal(m.calls.length, 1);
});

test("a limit that reset while the Mac slept, or without the switch or the limits, is not told of", async () => {
  for (const [limits, now] of [
    [BACK, "2026-12-16T12:30:00Z"],
    [{}, "2026-12-16T11:52:00Z"],
    [{ enabled: false, ...BACK }, "2026-12-16T11:52:00Z"],
  ] as [unknown, string][]) {
    const m = mac(limits);
    reading(m, "2026-12-16T11:39:00Z", 98, Date.UTC(2026, 11, 16, 11, 50) / 1000);
    await run(m, ["sync"], "2026-12-16T11:40:00Z");
    await run(m, ["sync"], now);
    assert.deepEqual(m.calls, [], JSON.stringify([limits, now]));
  }
});

test("notify test does not call the notices off when one about a session or a limit that is back is on", async () => {
  for (const config of [
    { notify: { sessionDone: true } },
    { notify: { sessionAsks: true } },
    { notify: { cacheExpires: true } },
    { limits: { notify: { back: true } } },
  ]) {
    const m = mac({});
    writeFileSync(join(m.dir, "config.json"), JSON.stringify({ timezone: "UTC", ...config }));
    const { out } = await run(m, ["notify", "test"], "2026-12-16T12:00:00Z");
    assert.doesNotMatch(out, /are off/, JSON.stringify(config));
  }
});
