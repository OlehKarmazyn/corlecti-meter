import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore } from "../../src/store/index.js";
import {
  readLimitWeeks,
  readNextReset,
  runningWeekOf,
  writeLimitReadings,
  writeLimitSnapshot,
} from "../../src/store/limits.js";

// The weeks of the `seven_day` window: every stored fetch is kept, and a week is the set of fetches whose reset instant,
// rounded to the nearest minute, is the same (the endpoint's reset jitters by about a second around the hour).

function tempPath(): string {
  return join(mkdtempSync(join(tmpdir(), "meter-limit-weeks-")), "m.db");
}

test("weeks: no snapshot is no week", () => {
  const store = openStore(tempPath());
  assert.deepEqual(readLimitWeeks(store), []);
  store.close();
});

test("weeks: a reset that jitters around the hour is one week; peak, readings, first and last reading", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(store, "2026-12-04T14:39:56.583Z", [
    { window: "seven_day", utilization: 17, resetsAt: "2026-12-09T19:59:59.730Z" },
  ]);
  writeLimitSnapshot(store, "2026-12-04T15:43:27.727Z", [
    { window: "seven_day", utilization: 18, resetsAt: "2026-12-09T20:00:00.345Z" },
  ]);
  writeLimitSnapshot(store, "2026-12-04T16:46:47.949Z", [
    { window: "seven_day", utilization: 19, resetsAt: "2026-12-09T19:59:59.550Z" },
  ]);
  assert.deepEqual(readLimitWeeks(store), [
    {
      resetsAt: "2026-12-09T20:00:00.000Z",
      startsAt: "2026-12-02T20:00:00.000Z",
      peakPct: 19,
      readings: 3,
      firstReadingAt: "2026-12-04T14:39:56.583Z",
      lastReadingAt: "2026-12-04T16:46:47.949Z",
      points: [
        { at: "2026-12-04T14:39:56.583Z", pct: 17, source: "oauth" },
        { at: "2026-12-04T15:43:27.727Z", pct: 18, source: "oauth" },
        { at: "2026-12-04T16:46:47.949Z", pct: 19, source: "oauth" },
      ],
      named: { at: "2026-12-04T16:46:47.949Z", resetsAt: "2026-12-09T19:59:59.550Z" },
      products: null,
      levelPct: 19,
      grantedPct: 0,
      grants: [],
    },
  ]);
  store.close();
});

test("weeks: two resets are two weeks, oldest first; the peak is the highest reading, not the last", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(store, "2026-12-03T09:00:00.000Z", [
    { window: "seven_day", utilization: 4, resetsAt: "2026-12-09T20:00:00.260Z" },
  ]);
  writeLimitSnapshot(store, "2026-12-01T14:14:00.000Z", [
    { window: "seven_day", utilization: 90, resetsAt: "2026-12-02T19:59:59.815Z" },
  ]);
  writeLimitSnapshot(store, "2026-12-02T10:00:00.000Z", [
    { window: "seven_day", utilization: 96, resetsAt: "2026-12-02T20:00:00.100Z" },
  ]);
  writeLimitSnapshot(store, "2026-12-02T18:00:00.000Z", [
    { window: "seven_day", utilization: 95, resetsAt: "2026-12-02T20:00:00.100Z" },
  ]);
  const weeks = readLimitWeeks(store);
  assert.deepEqual(
    weeks.map((w) => [w.resetsAt, w.peakPct, w.readings]),
    [
      ["2026-12-02T20:00:00.000Z", 96, 3],
      ["2026-12-09T20:00:00.000Z", 4, 1],
    ],
  );
  store.close();
});

test("weeks: only seven_day counts; a window without a reset time names no week", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(store, "2026-12-04T10:00:00.000Z", [
    { window: "five_hour", utilization: 80, resetsAt: "2026-12-04T13:00:00.000Z" },
    { window: "seven_day", utilization: 30, resetsAt: null },
  ]);
  writeLimitSnapshot(store, "2026-12-04T11:00:00.000Z", [
    { window: "five_hour", utilization: 85, resetsAt: "2026-12-04T13:00:00.000Z" },
    { window: "seven_day", utilization: 31, resetsAt: "2026-12-09T20:00:00.000Z" },
  ]);
  const weeks = readLimitWeeks(store);
  assert.equal(weeks.length, 1);
  assert.equal(weeks[0]?.peakPct, 31);
  assert.equal(weeks[0]?.readings, 1);
  store.close();
});

test("weeks: the products are the split of the week's latest fetch that has one (key → points of the limit)", () => {
  const store = openStore(tempPath());
  const split = (asOf: string, code: number, cowork: number) => ({
    windowStartedAt: "2026-12-02T19:59:59.815Z",
    asOf,
    rows: [
      { key: "claude_code", displayName: "Claude Code", percent: 60, percentOfLimit: code },
      { key: "cowork", displayName: "Cowork", percent: 40, percentOfLimit: cowork },
    ],
  });
  writeLimitSnapshot(
    store,
    "2026-12-04T10:00:00.000Z",
    [{ window: "seven_day", utilization: 20, resetsAt: "2026-12-09T20:00:00.000Z" }],
    split("2026-12-04T10:00:01.000Z", 12, 8),
  );
  writeLimitSnapshot(
    store,
    "2026-12-04T11:00:00.000Z",
    [{ window: "seven_day", utilization: 22, resetsAt: "2026-12-09T20:00:00.000Z" }],
    split("2026-12-04T11:00:01.000Z", 14, 8),
  );
  // the newest fetch of the week came without a split: the one before it still describes the week
  writeLimitSnapshot(store, "2026-12-04T12:00:00.000Z", [
    { window: "seven_day", utilization: 23, resetsAt: "2026-12-09T20:00:00.000Z" },
  ]);
  assert.deepEqual(readLimitWeeks(store)[0]?.products, { claude_code: 14, cowork: 8 });
  store.close();
});

// Which week the limit is in after a reset moved: LEFT ends on 10 December, MOVED on the 14th. A reading is [time, percent, reset].
const LEFT = "2026-12-10T20:00:00.000Z";
const MOVED = "2026-12-14T20:00:00.000Z";

function weeksOf(readings: readonly (readonly [string, number, string, "manual"?])[]) {
  const store = openStore(tempPath());
  writeLimitReadings(
    store,
    readings.map(([at, utilization, resetsAt, source]) => ({
      at: `2026-12-${at}:00.000Z`,
      window: "seven_day",
      utilization,
      resetsAt,
      source: source ?? "statusline",
    })),
    { tier: null, name: null, origin: null },
  );
  const weeks = readLimitWeeks(store);
  const now = "2026-12-08T12:00:00.000Z";
  const nextReset = readNextReset(store, "seven_day", now);
  store.close();
  return { running: runningWeekOf(weeks, now), nextReset };
}

test("running week: an idle session's last line of the week left behind changes neither the week nor the reset a typed reading takes", () => {
  const { running, nextReset } = weeksOf([
    ["05T10:00", 40, LEFT],
    ["07T10:00", 80, LEFT],
    ["07T22:00", 2, MOVED],
    ["08T09:00", 80, LEFT],
  ]);
  assert.equal(running?.resetsAt, MOVED);
  assert.equal(nextReset, MOVED);
});

test("running week: a lower figure of the week left behind is an old one, though it was never stored before", () => {
  const { running } = weeksOf([
    ["07T10:00", 80, LEFT],
    ["07T22:00", 2, MOVED],
    ["08T09:00", 78, LEFT],
  ]);
  assert.equal(running?.resetsAt, MOVED);
});

test("running week: two idle sessions with figures from before a grant do not confirm each other", () => {
  const { running } = weeksOf([
    ["06T10:00", 70, LEFT],
    ["07T10:00", 80, LEFT],
    ["07T12:00", 50, LEFT, "manual"],
    ["07T22:00", 2, MOVED],
    ["08T09:00", 80, LEFT],
    ["08T09:10", 70, LEFT],
  ]);
  assert.equal(running?.resetsAt, MOVED);
});

test("running week: the reset moves back with a new figure, higher or after a grant that a climb shows", () => {
  const higher = weeksOf([
    ["07T10:00", 80, LEFT],
    ["07T22:00", 2, MOVED],
    ["08T09:00", 81, LEFT],
  ]);
  assert.equal(higher.running?.resetsAt, LEFT);
  const grant = weeksOf([
    ["07T10:00", 80, LEFT],
    ["07T22:00", 2, MOVED],
    ["08T09:00", 30, LEFT],
    ["08T09:20", 31, LEFT],
    ["08T09:40", 32, LEFT],
    ["08T10:00", 33, LEFT],
    ["08T10:20", 34, LEFT],
  ]);
  assert.equal(grant.running?.resetsAt, LEFT);
  assert.equal(grant.running?.levelPct, 34);
  assert.equal(grant.running?.grantedPct, 50);
  const twoFigures = weeksOf([
    ["07T10:00", 80, LEFT],
    ["07T22:00", 2, MOVED],
    ["08T09:00", 30, LEFT],
    ["08T09:10", 31, LEFT],
  ]);
  assert.equal(twoFigures.running?.resetsAt, MOVED, "two idle sessions can print that");
});

test("running week: a line of the week before, printed after its reset, does not bring it back, even with a new figure", () => {
  const { running } = weeksOf([
    ["07T10:00", 80, "2026-12-07T20:00:00.000Z"],
    ["07T20:10", 1, MOVED],
    ["07T20:20", 85, "2026-12-07T20:00:00.000Z"],
  ]);
  assert.equal(running?.resetsAt, MOVED);
});
