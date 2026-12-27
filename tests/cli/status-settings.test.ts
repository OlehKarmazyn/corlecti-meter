import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { OLD_AFTER } from "../../src/rules/reading-age.js";
import { openStore } from "../../src/store/index.js";
import { STALE_AFTER_MS, writeLimitReadings, writeLimitSnapshot } from "../../src/store/limits.js";
import { validate } from "../contract/validate.js";

// The settings parts of status.json — a target that is off says so, and the config file's path when it exists.

async function status(
  dir: string,
  argv: string[],
  now = "2026-12-01T12:00:00Z",
): Promise<Record<string, unknown>> {
  let err = "";
  const out = join(dir, "s.json");
  const code = await main(["status", "--out", out, "--db", join(dir, "m.db"), ...argv], {
    out: () => {},
    err: (text) => {
      err += text;
    },
    env: { HOME: dir, METER_LOCK_DIR: dir, METER_NOW: now },
  });
  assert.equal(code, 0, err);
  return JSON.parse(readFileSync(out, "utf8")) as Record<string, unknown>;
}

function withConfig(file: unknown): { dir: string; config: string } {
  const dir = mkdtempSync(join(tmpdir(), "meter-status-settings-"));
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify(file));
  return { dir, config };
}

test("settings: status.json says enabled false on a target that is off, and nothing on one that is on", async () => {
  const { dir, config } = withConfig({
    timezone: "UTC",
    publish: [
      { name: "work", boardId: "b-1" },
      { name: "public", boardId: "b-2", enabled: false },
    ],
  });
  const file = await status(dir, ["--config", config]);
  const targets = file.targets as Record<string, unknown>[];
  assert.equal("enabled" in (targets[0] as object), false);
  assert.equal(targets[1]?.enabled, false);
});

test("settings: status.json names the config file when it exists", async () => {
  const { dir, config } = withConfig({ timezone: "UTC" });
  const file = await status(dir, ["--config", config]);
  assert.equal(file.configPath, config);
});

test("settings: status.json has no configPath when there is no config file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-status-settings-"));
  const file = await status(dir, []);
  assert.equal("configPath" in file, false);
});

test("settings: status.json with the settings fields validates against the schema", async () => {
  const { dir, config } = withConfig({
    timezone: "UTC",
    publish: [
      { name: "work", boardId: "b-1" },
      { name: "public", boardId: "b-2", enabled: false },
    ],
  });
  const file = await status(dir, ["--config", config]);
  const schema = JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8"));
  assert.deepEqual(validate(schema, file), []);
  assert.ok(JSON.stringify(schema).includes('"configPath"'), "the schema describes configPath");
  assert.ok(JSON.stringify(schema).includes('"enabled"'), "the schema describes enabled");
});

// The forecast is the page's own (`weekForecast` of web/week.ts), made once by `meter status`. One week:
// it resets 12 Dec 12:00 UTC, so it started 5 Dec 12:00; the clock is 9 Dec 12:00 (hour 96 of the week).
const RESET = "2026-12-12T12:00:00.000Z";

/** A store with two 7-day readings of the week above (`at`, `pct`), and the status file `meter status` writes for it. */
async function paceStatus(first: [string, number], last: [string, number]): Promise<Record<string, unknown>> {
  const { dir, config } = withConfig({ timezone: "UTC" });
  const store = openStore(join(dir, "m.db"));
  ensurePricingVersion(store);
  for (const [at, pct] of [first, last]) {
    writeLimitSnapshot(store, at, [{ window: "seven_day", utilization: pct, resetsAt: RESET }]);
  }
  store.close();
  return status(dir, ["--config", config], "2026-12-09T12:00:00Z");
}

const limitsOf = (file: Record<string, unknown>): Record<string, unknown> =>
  file.limits as Record<string, unknown>;

/** The verdict of the forecast in a status file; undefined when it has none. */
const verdictOf = (file: Record<string, unknown>): string | undefined =>
  (limitsOf(file).forecast as { verdict: string } | undefined)?.verdict;

test("settings: before the fifth day status.json says that the week may not last and names no time at all", async () => {
  const file = await paceStatus(["2026-12-06T12:00:00.000Z", 10], ["2026-12-09T11:00:00.000Z", 70]);
  const forecast = limitsOf(file).forecast as { verdict: string; text: string; resetsAt: string };
  assert.equal(forecast.verdict, "short");
  assert.equal(forecast.resetsAt, RESET);
  assert.doesNotMatch(forecast.text, /\d\d:\d\d|\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/);
  // no instant of the end stands beside the sentence either: it would name what the sentence says is not known
  const told = JSON.stringify(limitsOf(file)).match(/\d{4}-\d\d-\d\dT[\d:.]+Z/g) ?? [];
  assert.deepEqual([...new Set(told)].sort(), ["2026-12-09T11:00:00.000Z", RESET]);
  const schema = JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8"));
  assert.deepEqual(validate(schema, file), []);
});

test("settings: status.json does not say so of a week on pace", async () => {
  const file = await paceStatus(["2026-12-06T12:00:00.000Z", 10], ["2026-12-09T11:00:00.000Z", 40]);
  assert.equal(verdictOf(file), "lasts");
});

test("settings: status.json says nothing of the week under 24 h of readings", async () => {
  const file = await paceStatus(["2026-12-09T00:00:00.000Z", 10], ["2026-12-09T11:00:00.000Z", 70]);
  assert.equal(verdictOf(file), undefined);
});

test("settings: the pace runs to the newest counted reading, not to an idle session's old figure after it", async () => {
  const { dir, config } = withConfig({ timezone: "UTC" });
  const store = openStore(join(dir, "m.db"));
  ensurePricingVersion(store);
  // 40% at hour 60 reaches 100% at hour 150; the 10% of hours 70 and 80 is a session that has not seen the newer figure
  const readings = [
    ["2026-12-06T12:00:00.000Z", 10],
    ["2026-12-08T00:00:00.000Z", 40],
    ["2026-12-08T10:00:00.000Z", 10],
    ["2026-12-08T20:00:00.000Z", 10],
  ] as const;
  writeLimitReadings(
    store,
    readings.map(([at, utilization]) => ({
      at,
      window: "seven_day",
      utilization,
      resetsAt: RESET,
      source: "statusline",
    })),
    { tier: null, name: null, origin: null },
  );
  store.close();
  const file = await status(dir, ["--config", config], "2026-12-08T22:00:00Z");
  // counted from the 10% it would last
  assert.equal(verdictOf(file), "short");
});

test("settings: the warning ends when the reading is a day old, and when its own time has come", async () => {
  // 80% at hour 72 (8 December 12:00) reaches 100% at hour 90, 9 December 06:00
  const warningAt = async (last: number, now: string): Promise<string | undefined> => {
    const { dir, config } = withConfig({ timezone: "UTC" });
    const store = openStore(join(dir, "m.db"));
    ensurePricingVersion(store);
    for (const [at, utilization] of [
      ["2026-12-05T14:00:00.000Z", 1],
      ["2026-12-08T12:00:00.000Z", last],
    ] as const) {
      writeLimitSnapshot(store, at, [{ window: "seven_day", utilization, resetsAt: RESET }]);
    }
    store.close();
    return verdictOf(await status(dir, ["--config", config], now));
  };
  assert.equal(await warningAt(80, "2026-12-09T05:59:00Z"), "short");
  assert.equal(await warningAt(80, "2026-12-09T06:00:00Z"), undefined);
  assert.equal(await warningAt(80, "2026-12-09T18:00:00Z"), undefined);
  // 60% reaches 100% at hour 120, 10 December 12:00: still ahead when the reading is a day old
  assert.equal(await warningAt(60, "2026-12-09T11:59:00Z"), "short");
  assert.equal(await warningAt(60, "2026-12-09T12:00:00Z"), undefined);
  // 95% reaches 100% at hour 75.8, 15:48
  assert.equal(await warningAt(95, "2026-12-08T15:20:00Z"), "short");
  assert.equal(await warningAt(95, "2026-12-08T15:48:00Z"), undefined);
});

test("settings: the page and the reason `stale` hold a reading for the same time", () => {
  assert.equal(OLD_AFTER, STALE_AFTER_MS);
});

test("settings: after the reset moved later the forecast is of the week the newest reading names", async () => {
  const { dir, config } = withConfig({ timezone: "UTC" });
  const store = openStore(join(dir, "m.db"));
  ensurePricingVersion(store);
  // the week left behind ends 12 December and was on pace; the new one began on the 7th at 12:00 and is at 60% at hour 48
  for (const [at, utilization, resetsAt] of [
    ["2026-12-05T20:00:00.000Z", 1, RESET],
    ["2026-12-07T10:00:00.000Z", 10, RESET],
    ["2026-12-07T14:00:00.000Z", 2, "2026-12-14T12:00:00.000Z"],
    ["2026-12-09T12:00:00.000Z", 60, "2026-12-14T12:00:00.000Z"],
  ] as const) {
    writeLimitSnapshot(store, at, [{ window: "seven_day", utilization, resetsAt }]);
  }
  store.close();
  const file = await status(dir, ["--config", config], "2026-12-09T12:00:00Z");
  assert.equal(verdictOf(file), "short");
  assert.equal((limitsOf(file).forecast as { resetsAt: string }).resetsAt, "2026-12-14T12:00:00.000Z");
});

test("settings: status.json lists the switchable items of each target with the effective result", async () => {
  const { dir, config } = withConfig({
    timezone: "UTC",
    limits: { publish: true },
    publish: [
      { name: "work", boardId: "b-1" },
      { name: "public", boardId: "b-2", projects: ["a"], tables: { prompts: false } },
    ],
  });
  const file = await status(dir, ["--config", config]);
  const targets = file.targets as { items?: Record<string, unknown>[] }[];
  assert.deepEqual(targets[0]?.items?.[0], {
    key: "publish.work.tables.prompts",
    label: "Prompts by day",
    on: true,
    sent: true,
  });
  const keys = targets[0]?.items?.map((i) => i.key);
  assert.deepEqual(keys, [
    "publish.work.tables.prompts",
    "publish.work.tables.hours",
    "publish.work.tables.limits",
    "publish.work.tables.limitsNow",
    "publish.work.tables.limitCurve",
  ]);
  const hours = targets[1]?.items?.find((i) => i.key === "publish.public.tables.hours");
  assert.deepEqual(hours, {
    key: "publish.public.tables.hours",
    label: "Requests by hour of day",
    on: true,
    sent: false,
  });
  assert.equal(targets[1]?.items?.[0]?.on, false);
});

test("settings: status.json carries limits.publish inside limits, and no limits while the module is off", async () => {
  const on = withConfig({ timezone: "UTC", limits: { publish: true } });
  const withLimits = await status(on.dir, ["--config", on.config]);
  assert.equal((withLimits.limits as Record<string, unknown>).publish, true);
  const off = withConfig({ timezone: "UTC", limits: { enabled: false } });
  const without = await status(off.dir, ["--config", off.config]);
  assert.equal("limits" in without, false);
});

test("settings: status.json says board false on a target without a board id, and nothing on one that has it", async () => {
  const none = withConfig({ timezone: "UTC" });
  const local = await status(none.dir, ["--config", none.config]);
  assert.equal((local.targets as Record<string, unknown>[])[0]?.board, false);
  const schema = JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8"));
  assert.deepEqual(validate(schema, local), []);
  assert.ok(JSON.stringify(schema).includes('"board"'), "the schema describes board");

  const one = withConfig({ timezone: "UTC", publish: { boardId: "b-1" } });
  const mapped = await status(one.dir, ["--config", one.config]);
  assert.equal((mapped.targets as Record<string, unknown>[])[0]?.board, undefined);
});

test("settings: status.json says the three notices without the points, and the schema asks for no speed", async () => {
  const { dir, config } = withConfig({
    timezone: "UTC",
    limits: { notify: { speed: true, speedPoints: 30 } },
  });
  const limits = (await status(dir, ["--config", config])).limits as { notify: unknown };
  assert.deepEqual(limits.notify, { fiveHour: false, week: false, speed: true, back: false });
  const schema = JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8"));
  const file = await status(dir, ["--config", config]);
  assert.deepEqual(validate(schema, file), []);
  const older = { ...file, limits: { ...limits, notify: { fiveHour: false, week: false } } };
  assert.deepEqual(validate(schema, older), []);
  const odd = { ...file, limits: { ...limits, notify: { fiveHour: false, week: false, speed: "yes" } } };
  assert.notDeepEqual(validate(schema, odd), []);
});
