import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore } from "../../src/store/index.js";
import {
  readDatedLimits,
  readLimits,
  segmentReadings,
  writeLimitReadings,
  writeLimitSnapshot,
} from "../../src/store/limits.js";

// A grant: Anthropic gives part of a weekly limit back mid-week and the reset stays. The readings stay the only truth; the
// grant is derived when they are read, so every reader follows the lower figure.

function tempPath(): string {
  return join(mkdtempSync(join(tmpdir(), "meter-limit-grants-")), "m.db");
}

const NO_PLAN = { tier: null, name: null, origin: null };

test("grants: the evidence (oauth 64, 66, 19, 20) is one grant 66 -> 19 and the figure is 20", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(store, "2026-12-19T00:33:08.000Z", [
    { window: "seven_day", utilization: 64, resetsAt: "2026-12-23T20:00:00.000Z" },
  ]);
  writeLimitSnapshot(store, "2026-12-19T00:43:20.000Z", [
    { window: "seven_day", utilization: 66, resetsAt: "2026-12-23T20:00:00.000Z" },
  ]);
  writeLimitSnapshot(store, "2026-12-19T00:54:13.000Z", [
    { window: "seven_day", utilization: 19, resetsAt: "2026-12-23T20:00:00.000Z" },
  ]);
  writeLimitSnapshot(store, "2026-12-19T01:04:22.000Z", [
    { window: "seven_day", utilization: 20, resetsAt: "2026-12-23T20:00:00.000Z" },
  ]);
  const state = readLimits(store, { now: "2026-12-19T02:00:00.000Z", oauthUsage: true });
  assert.deepEqual(state.windows, [
    { window: "seven_day", utilization: 20, resetsAt: "2026-12-23T20:00:00.000Z", source: "oauth" },
  ]);
  assert.deepEqual(state.grants, [
    { window: "seven_day", at: "2026-12-19T00:54:13.000Z", beforePct: 66, afterPct: 19 },
  ]);
  store.close();
});

test("grants: a small oauth dip (40 -> 37) is no grant; the figure stays the highest", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(store, "2026-12-19T00:00:00.000Z", [
    { window: "seven_day", utilization: 40, resetsAt: "2026-12-23T20:00:00.000Z" },
  ]);
  writeLimitSnapshot(store, "2026-12-19T01:00:00.000Z", [
    { window: "seven_day", utilization: 37, resetsAt: "2026-12-23T20:00:00.000Z" },
  ]);
  const state = readLimits(store, { now: "2026-12-19T02:00:00.000Z", oauthUsage: true });
  assert.equal(state.windows[0]?.utilization, 40);
  assert.equal(state.grants, undefined);
  store.close();
});

test("grants: an idle status line's lower figure (60, 20, 61) is ignored: the figure is 61, no grant", () => {
  const store = openStore(tempPath());
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-19T00:00:00.000Z",
        window: "seven_day",
        utilization: 60,
        resetsAt: "2026-12-23T20:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-12-19T00:10:00.000Z",
        window: "seven_day",
        utilization: 20,
        resetsAt: "2026-12-23T20:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-12-19T00:20:00.000Z",
        window: "seven_day",
        utilization: 61,
        resetsAt: "2026-12-23T20:00:00.000Z",
        source: "statusline",
      },
    ],
    NO_PLAN,
  );
  const state = readLimits(store, { now: "2026-12-19T02:00:00.000Z", oauthUsage: false });
  assert.equal(state.windows[0]?.utilization, 61);
  assert.equal(state.grants, undefined);
  store.close();
});

test("grants: a status-line drop that a climb of five figures bears out (60, 20 to 24) is a grant at the 20; the first two are none yet", () => {
  const store = openStore(tempPath());
  const line = (at: string, utilization: number) => ({
    at,
    window: "seven_day",
    utilization,
    resetsAt: "2026-12-23T20:00:00.000Z",
    source: "statusline" as const,
  });
  writeLimitReadings(
    store,
    [
      line("2026-12-19T00:00:00.000Z", 60),
      line("2026-12-19T00:10:00.000Z", 20),
      line("2026-12-19T00:20:00.000Z", 21),
    ],
    NO_PLAN,
  );
  const early = readLimits(store, { now: "2026-12-19T00:21:00.000Z", oauthUsage: false });
  assert.equal(early.windows[0]?.utilization, 60);
  assert.equal(early.grants, undefined);
  writeLimitReadings(
    store,
    [
      line("2026-12-19T00:40:00.000Z", 22),
      line("2026-12-19T01:00:00.000Z", 23),
      line("2026-12-19T01:20:00.000Z", 24),
    ],
    NO_PLAN,
  );
  const state = readLimits(store, { now: "2026-12-19T02:00:00.000Z", oauthUsage: false });
  assert.equal(state.windows[0]?.utilization, 24);
  assert.deepEqual(state.grants, [
    { window: "seven_day", at: "2026-12-19T00:10:00.000Z", beforePct: 60, afterPct: 20 },
  ]);
  store.close();
});

test("grants: a status-line drop with no reading after it is ignored for now", () => {
  const store = openStore(tempPath());
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-19T00:00:00.000Z",
        window: "seven_day",
        utilization: 60,
        resetsAt: "2026-12-23T20:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-12-19T00:10:00.000Z",
        window: "seven_day",
        utilization: 20,
        resetsAt: "2026-12-23T20:00:00.000Z",
        source: "statusline",
      },
    ],
    NO_PLAN,
  );
  const state = readLimits(store, { now: "2026-12-19T02:00:00.000Z", oauthUsage: false });
  assert.equal(state.windows[0]?.utilization, 60);
  assert.equal(state.grants, undefined);
  store.close();
});

test("grants: after a grant a stale status line (66) then 22 reads 22, with one grant only", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(store, "2026-12-19T00:43:20.000Z", [
    { window: "seven_day", utilization: 66, resetsAt: "2026-12-23T20:00:00.000Z" },
  ]);
  writeLimitSnapshot(store, "2026-12-19T00:54:13.000Z", [
    { window: "seven_day", utilization: 19, resetsAt: "2026-12-23T20:00:00.000Z" },
  ]);
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-19T01:00:00.000Z",
        window: "seven_day",
        utilization: 66,
        resetsAt: "2026-12-23T20:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-12-19T01:10:00.000Z",
        window: "seven_day",
        utilization: 22,
        resetsAt: "2026-12-23T20:00:00.000Z",
        source: "statusline",
      },
    ],
    NO_PLAN,
  );
  const state = readLimits(store, { now: "2026-12-19T02:00:00.000Z", oauthUsage: true });
  assert.equal(state.windows[0]?.utilization, 22);
  assert.deepEqual(state.grants, [
    { window: "seven_day", at: "2026-12-19T00:54:13.000Z", beforePct: 66, afterPct: 19 },
  ]);
  store.close();
});

test("grants: a typed (manual) drop is a grant at once", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(store, "2026-12-19T00:00:00.000Z", [
    { window: "seven_day", utilization: 70, resetsAt: "2026-12-23T20:00:00.000Z" },
  ]);
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-19T00:30:00.000Z",
        window: "seven_day",
        utilization: 10,
        resetsAt: "2026-12-23T20:00:00.000Z",
        source: "manual",
      },
    ],
    NO_PLAN,
  );
  const state = readLimits(store, { now: "2026-12-19T02:00:00.000Z", oauthUsage: true });
  assert.equal(state.windows[0]?.utilization, 10);
  assert.deepEqual(state.grants, [
    { window: "seven_day", at: "2026-12-19T00:30:00.000Z", beforePct: 70, afterPct: 10 },
  ]);
  store.close();
});

test("grants: a reading of another reset is another window's week, never a grant", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(store, "2026-12-16T10:00:00.000Z", [
    { window: "seven_day", utilization: 90, resetsAt: "2026-12-16T20:00:00.000Z" },
  ]);
  writeLimitSnapshot(store, "2026-12-17T10:00:00.000Z", [
    { window: "seven_day", utilization: 3, resetsAt: "2026-12-23T20:00:00.000Z" },
  ]);
  const state = readLimits(store, { now: "2026-12-19T02:00:00.000Z", oauthUsage: true });
  assert.equal(state.windows[0]?.utilization, 3);
  assert.equal(state.grants, undefined);
  store.close();
});

test("segments: the rule alone, oldest first; a status-line rise needs confirming only after a grant", () => {
  assert.deepEqual(
    segmentReadings([
      { at: "a", pct: 10, source: "statusline" },
      { at: "b", pct: 30, source: "statusline" },
    ]),
    { level: 30, grants: [], counted: [true, true] },
  );
  assert.deepEqual(
    segmentReadings([
      { at: "a", pct: 66, source: "oauth" },
      { at: "b", pct: 19, source: "oauth" },
      { at: "c", pct: 66, source: "statusline" },
    ]),
    { level: 19, grants: [{ at: "b", beforePct: 66, afterPct: 19 }], counted: [true, true, false] },
  );
  assert.deepEqual(
    segmentReadings([
      { at: "a", pct: 66, source: "oauth" },
      { at: "b", pct: 19, source: "oauth" },
      { at: "c", pct: 40, source: "statusline" },
      { at: "d", pct: 41, source: "statusline" },
    ]),
    { level: 41, grants: [{ at: "b", beforePct: 66, afterPct: 19 }], counted: [true, true, true, true] },
  );
  assert.deepEqual(segmentReadings([]), { level: null, grants: [], counted: [] });
});

test("segments: a stale status-line figure repeated (66, 66) never confirms itself after a grant: one grant only", () => {
  assert.deepEqual(
    segmentReadings([
      { at: "a", pct: 66, source: "oauth" },
      { at: "b", pct: 19, source: "oauth" },
      { at: "c", pct: 66, source: "statusline" },
      { at: "d", pct: 66, source: "statusline" },
      { at: "e", pct: 21, source: "oauth" },
    ]),
    {
      level: 21,
      grants: [{ at: "b", beforePct: 66, afterPct: 19 }],
      counted: [true, true, false, false, true],
    },
  );
  assert.deepEqual(
    segmentReadings([
      { at: "a", pct: 66, source: "oauth" },
      { at: "b", pct: 19, source: "oauth" },
      { at: "c", pct: 66, source: "statusline" },
      { at: "d", pct: 66, source: "statusline" },
    ]),
    { level: 19, grants: [{ at: "b", beforePct: 66, afterPct: 19 }], counted: [true, true, false, false] },
  );
});

test("segments: an idle status line repeating a lower figure (60, 20, 20) is no grant", () => {
  assert.deepEqual(
    segmentReadings([
      { at: "a", pct: 60, source: "statusline" },
      { at: "b", pct: 20, source: "statusline" },
      { at: "c", pct: 20, source: "statusline" },
    ]),
    { level: 60, grants: [], counted: [true, false, false] },
  );
});

test("grants: the window's source and time are its newest counted reading, not an ignored one", () => {
  const store = openStore(tempPath());
  writeLimitSnapshot(store, "2026-12-19T00:43:00.000Z", [
    { window: "seven_day", utilization: 66, resetsAt: "2026-12-23T20:00:00.000Z" },
  ]);
  writeLimitSnapshot(store, "2026-12-19T00:54:00.000Z", [
    { window: "seven_day", utilization: 19, resetsAt: "2026-12-23T20:00:00.000Z" },
  ]);
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-19T01:10:00.000Z",
        window: "seven_day",
        utilization: 66,
        resetsAt: "2026-12-23T20:00:00.000Z",
        source: "statusline",
      },
    ],
    NO_PLAN,
  );
  const state = readLimits(store, { now: "2026-12-19T02:00:00.000Z", oauthUsage: true });
  assert.deepEqual(state.windows, [
    { window: "seven_day", utilization: 19, resetsAt: "2026-12-23T20:00:00.000Z", source: "oauth" },
  ]);
  assert.equal(state.fetchedAt, "2026-12-19T00:54:00.000Z");
  store.close();
});

test("grants: two grants in one week (66 -> 19, then 66 -> 1) are both listed and the figure is the second level", () => {
  const store = openStore(tempPath());
  for (const [at, pct] of [
    ["2026-12-19T00:43:20.000Z", 66],
    ["2026-12-19T00:54:13.000Z", 19],
    ["2026-12-21T05:27:21.000Z", 66],
    ["2026-12-21T09:36:51.000Z", 1],
  ] as const) {
    writeLimitSnapshot(store, at, [
      { window: "seven_day", utilization: pct, resetsAt: "2026-12-23T20:00:00.000Z" },
    ]);
  }
  const state = readLimits(store, { now: "2026-12-21T10:00:00.000Z", oauthUsage: true });
  assert.deepEqual(state.windows, [
    { window: "seven_day", utilization: 1, resetsAt: "2026-12-23T20:00:00.000Z", source: "oauth" },
  ]);
  assert.deepEqual(state.grants, [
    { window: "seven_day", at: "2026-12-19T00:54:13.000Z", beforePct: 66, afterPct: 19 },
    { window: "seven_day", at: "2026-12-21T09:36:51.000Z", beforePct: 66, afterPct: 1 },
  ]);
  store.close();
});

test("grants: a limit given back to exactly 0 reads 0, never the old figure", () => {
  const store = openStore(tempPath());
  for (const [at, pct] of [
    ["2026-12-19T00:50:00.000Z", 99],
    ["2026-12-19T00:54:13.000Z", 0],
    ["2026-12-20T13:44:54.000Z", 12.5],
    ["2026-12-21T09:36:51.000Z", 0],
  ] as const) {
    writeLimitSnapshot(store, at, [
      { window: "seven_day_fable", utilization: pct, resetsAt: "2026-12-23T20:00:00.000Z" },
    ]);
  }
  const state = readLimits(store, { now: "2026-12-21T10:00:00.000Z", oauthUsage: true });
  assert.deepEqual(state.windows, [
    { window: "seven_day_fable", utilization: 0, resetsAt: "2026-12-23T20:00:00.000Z", source: "oauth" },
  ]);
  assert.deepEqual(state.grants, [
    { window: "seven_day_fable", at: "2026-12-19T00:54:13.000Z", beforePct: 99, afterPct: 0 },
    { window: "seven_day_fable", at: "2026-12-21T09:36:51.000Z", beforePct: 12.5, afterPct: 0 },
  ]);
  store.close();
});

const fiveHour = (time: string, utilization: number, source: "statusline" | "manual") => ({
  at: `2026-11-12T${time}.000Z`,
  window: "five_hour",
  utilization,
  resetsAt: "2026-11-12T13:00:00.000Z",
  source,
});

test("the 5-hour figure is the one of meter window: idle sessions neither lower it nor give anything back", () => {
  const store = openStore(tempPath());
  const times = ["09:00", "09:10", "09:20", "09:30", "09:40", "09:50", "10:00", "10:10"];
  const figures = [10, 25, 60, 70, 85, 10, 25, 86];
  writeLimitReadings(
    store,
    times.slice(0, 7).map((time, i) => fiveHour(`${time}:00`, figures[i] ?? 0, "statusline")),
    NO_PLAN,
  );
  const before = readDatedLimits(store, { now: "2026-11-12T10:01:00.000Z" });
  assert.deepEqual(
    [before.windows[0]?.utilization, before.windows[0]?.at, before.grants],
    [85, "2026-11-12T09:40:00.000Z", undefined],
  );
  writeLimitReadings(store, [fiveHour("10:10:00", 86, "statusline")], NO_PLAN);
  const after = readDatedLimits(store, { now: "2026-11-12T10:11:00.000Z" });
  assert.deepEqual(
    [after.windows[0]?.utilization, after.windows[0]?.at, after.grants],
    [86, "2026-11-12T10:10:00.000Z", undefined],
  );
  store.close();
});

test("points given back in the 5-hour window are counted once, whatever an idle session prints after them", () => {
  const store = openStore(tempPath());
  writeLimitReadings(
    store,
    [
      fiveHour("09:00:00", 82, "statusline"),
      fiveHour("09:10:00", 20, "manual"),
      fiveHour("09:20:00", 82, "statusline"),
      fiveHour("09:30:00", 82, "statusline"),
      fiveHour("09:40:00", 45, "manual"),
    ],
    NO_PLAN,
  );
  const state = readLimits(store, { now: "2026-11-12T09:41:00.000Z" });
  assert.equal(state.windows[0]?.utilization, 45);
  assert.deepEqual(state.grants, [
    { window: "five_hour", at: "2026-11-12T09:10:00.000Z", beforePct: 82, afterPct: 20 },
  ]);
  store.close();
});

test("a 5-hour reset that moves by minutes is still the same window", () => {
  const store = openStore(tempPath());
  writeLimitReadings(
    store,
    [
      fiveHour("10:00:00", 60, "statusline"),
      { ...fiveHour("10:10:00", 12, "statusline"), resetsAt: "2026-11-12T13:03:00.000Z" },
    ],
    NO_PLAN,
  );
  assert.equal(readLimits(store, { now: "2026-11-12T10:11:00.000Z" }).windows[0]?.utilization, 60);
  store.close();
});

test("readings: a dated window carries every reading of its reset, oldest first, with its source", () => {
  const store = openStore(tempPath());
  writeLimitReadings(
    store,
    [
      fiveHour("10:00:00", 40, "statusline"),
      fiveHour("10:10:00", 10, "statusline"),
      fiveHour("10:20:00", 41, "manual"),
    ],
    NO_PLAN,
  );
  const state = readDatedLimits(store, { now: "2026-11-12T10:21:00.000Z" });
  assert.deepEqual(state.windows[0]?.readings, [
    { at: "2026-11-12T10:00:00.000Z", pct: 40, source: "statusline" },
    { at: "2026-11-12T10:10:00.000Z", pct: 10, source: "statusline" },
    { at: "2026-11-12T10:20:00.000Z", pct: 41, source: "manual" },
  ]);
  const shown = readLimits(store, { now: "2026-11-12T10:21:00.000Z" });
  assert.equal("readings" in (shown.windows[0] ?? {}), false);
  store.close();
});
