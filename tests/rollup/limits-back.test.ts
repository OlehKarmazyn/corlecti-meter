import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { endedFiveHours, endedWeek } from "../../src/rollup/limits-back.js";
import { openStore, type Store } from "../../src/store/index.js";
import { writeLimitReadings } from "../../src/store/limits.js";

// The newest window of each limit that has ended, from the readings. It is 1 Dec 2026, 12:00 UTC.

const NOW = "2026-12-01T12:00:00.000Z";

/** A store with these status-line readings of one window: [time, percent, reset]. */
function store(window: string, readings: [string, number, string][]): Store {
  const made = openStore(join(mkdtempSync(join(tmpdir(), "meter-back-")), "m.db"));
  writeLimitReadings(
    made,
    readings.map(([at, utilization, resetsAt]) => ({
      at: `2026-${at}:00.000Z`,
      window,
      utilization,
      resetsAt: `2026-${resetsAt}:00.000Z`,
      source: "statusline" as const,
    })),
    { tier: null, name: null, origin: null },
  );
  return made;
}

test("5-hour: the window that has ended, with a reading of the new one there already", () => {
  const made = store("five_hour", [
    ["12-01T10:00", 60, "12-01T11:50"],
    ["12-01T11:00", 98, "12-01T11:50"],
    ["12-01T11:58", 2, "12-01T16:50"],
  ]);
  assert.deepEqual(endedFiveHours(made, NOW), {
    resetsAt: "2026-12-01T11:50:00.000Z",
    usedPct: 98,
    readAt: "2026-12-01T11:00:00.000Z",
  });
  made.close();
});

test("5-hour: none while the only window is still running", () => {
  const made = store("five_hour", [["12-01T11:00", 98, "12-01T12:50"]]);
  assert.equal(endedFiveHours(made, NOW), null);
  made.close();
});

test("week: the week that has ended, with its level", () => {
  const made = store("seven_day", [
    ["11-30T10:00", 70, "12-01T11:50"],
    ["12-01T09:00", 96, "12-01T11:50"],
    ["12-01T11:58", 1, "12-08T11:50"],
  ]);
  assert.deepEqual(endedWeek(made, NOW), {
    resetsAt: "2026-12-01T11:50:00.000Z",
    usedPct: 96,
    readAt: "2026-12-01T09:00:00.000Z",
  });
  made.close();
});

test("week: a week whose reset was moved away while it went on has not ended", () => {
  const made = store("seven_day", [
    ["11-30T10:00", 96, "12-01T11:50"],
    // the same week, its reset now two days later, and named so before the old time came
    ["12-01T09:00", 97, "12-03T11:50"],
  ]);
  assert.equal(endedWeek(made, NOW), null);
  made.close();
});
