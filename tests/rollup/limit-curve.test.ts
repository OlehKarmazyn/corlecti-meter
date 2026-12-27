import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { hourOfWeek, readLimitWeeksView } from "../../src/rollup/limits.js";
import { readSnapshot } from "../../src/rollup/read.js";
import { carriedAt } from "../../src/rules/curve.js";
import { openStore, type Store } from "../../src/store/index.js";
import { writeLimitReadings } from "../../src/store/limits.js";
import { limitsRows } from "../../src/tables/tables.js";

// The curve inside a week (max per clock hour of the week, carried forward, never 0 for unknown) and the compare
// fields (delta, pace, staleness). Every week here resets at 20:00 UTC; its hour 0 starts seven days before.

function freshStore(): Store {
  const store = openStore(join(mkdtempSync(join(tmpdir(), "meter-limit-curve-")), "m.db"));
  ensurePricingVersion(store);
  return store;
}

test("weeks: the curve is the highest reading per hour of the week, sorted by hour", () => {
  const store = freshStore();
  writeLimitReadings(
    store,
    [
      {
        at: "2026-11-25T22:10:00.000Z",
        window: "seven_day",
        utilization: 10,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-11-25T22:50:00.000Z",
        window: "seven_day",
        utilization: 12,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-11-27T22:05:00.000Z",
        window: "seven_day",
        utilization: 30,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: null, name: null, origin: null },
  );
  const [week] = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-04T10:00:00.000Z", {
    split: false,
  });
  assert.deepEqual(week?.curve, [
    { hour: 2, pct: 12 },
    { hour: 50, pct: 30 },
  ]);
  store.close();
});

test("weeks: the carried value is the highest point at or before the hour, null before the first point", () => {
  const curve = [
    { hour: 2, pct: 12 },
    { hour: 5, pct: 8 },
    { hour: 50, pct: 30 },
  ];
  assert.equal(carriedAt(curve, 0), null);
  assert.equal(carriedAt(curve, 1), null);
  assert.equal(carriedAt(curve, 2), 12);
  assert.equal(carriedAt(curve, 4), 12);
  assert.equal(carriedAt(curve, 49), 12);
  assert.equal(carriedAt(curve, 167), 30);
});

test("weeks: a lower later point does not lower the carried value", () => {
  const curve = [
    { hour: 2, pct: 12 },
    { hour: 5, pct: 8 },
  ];
  assert.equal(carriedAt(curve, 5), 12);
  assert.equal(carriedAt(curve, 100), 12);
});

test("weeks: the hour of the week is clamped to 0-167", () => {
  assert.equal(hourOfWeek("2026-11-25T20:00:00.000Z", "2026-12-02T20:00:00.000Z"), 0);
  assert.equal(hourOfWeek("2026-11-25T20:59:59.999Z", "2026-12-02T20:00:00.000Z"), 0);
  assert.equal(hourOfWeek("2026-11-25T21:00:00.000Z", "2026-12-02T20:00:00.000Z"), 1);
  assert.equal(hourOfWeek("2026-11-25T17:00:00.000Z", "2026-12-02T20:00:00.000Z"), 0);
  assert.equal(hourOfWeek("2026-12-02T19:59:00.000Z", "2026-12-02T20:00:00.000Z"), 167);
  assert.equal(hourOfWeek("2026-12-02T23:00:00.000Z", "2026-12-02T20:00:00.000Z"), 167);
});

test("weeks: a merged week's reading before its start lands in hour 0", () => {
  const store = freshStore();
  // two resets on one UTC day are one week: the later reset (21:00) names it, so its hour 0 starts 2026-11-25T21:00
  writeLimitReadings(
    store,
    [
      {
        at: "2026-11-25T18:30:00.000Z",
        window: "seven_day",
        utilization: 5,
        resetsAt: "2026-12-02T18:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-11-26T00:30:00.000Z",
        window: "seven_day",
        utilization: 9,
        resetsAt: "2026-12-02T21:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: null, name: null, origin: null },
  );
  const weeks = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-04T10:00:00.000Z", {
    split: false,
  });
  assert.equal(weeks.length, 1);
  assert.equal(weeks[0]?.resetsAt, "2026-12-02T21:00:00.000Z");
  assert.deepEqual(weeks[0]?.curve, [
    { hour: 0, pct: 5 },
    { hour: 3, pct: 9 },
  ]);
  store.close();
});

test("weeks: delta is the peak minus the previous week's peak; the first week has none", () => {
  const store = freshStore();
  writeLimitReadings(
    store,
    [
      {
        at: "2026-11-20T10:00:00.000Z",
        window: "seven_day",
        utilization: 40,
        resetsAt: "2026-11-25T20:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-11-27T10:00:00.000Z",
        window: "seven_day",
        utilization: 55.3,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: null, name: "Max 5x", origin: "claude_code" },
  );
  const weeks = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-04T10:00:00.000Z", {
    split: false,
  });
  assert.equal(weeks[0]?.deltaPct, null);
  assert.equal(weeks[1]?.deltaPct, 15.3);
  store.close();
});

test("weeks: delta is given for the running week too", () => {
  const store = freshStore();
  writeLimitReadings(
    store,
    [
      {
        at: "2026-11-27T10:00:00.000Z",
        window: "seven_day",
        utilization: 40,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-12-03T10:00:00.000Z",
        window: "seven_day",
        utilization: 22,
        resetsAt: "2026-12-09T20:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: null, name: "Max 5x", origin: "claude_code" },
  );
  const weeks = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-04T10:00:00.000Z", {
    split: false,
  });
  assert.equal(weeks[1]?.complete, false);
  assert.equal(weeks[1]?.deltaPct, -18);
  store.close();
});

test("weeks: pace is the running week's carried value now minus the previous week's at the same hour", () => {
  const store = freshStore();
  writeLimitReadings(
    store,
    [
      // previous week (start 2026-11-25T20:00): hour 10 at 20, hour 30 at 35
      {
        at: "2026-11-26T06:10:00.000Z",
        window: "seven_day",
        utilization: 20,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-11-27T02:10:00.000Z",
        window: "seven_day",
        utilization: 35,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "statusline",
      },
      // running week (start 2026-12-02T20:00): hour 10 at 25; now is hour 12
      {
        at: "2026-12-03T06:30:00.000Z",
        window: "seven_day",
        utilization: 25,
        resetsAt: "2026-12-09T20:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: null, name: "Max 5x", origin: "claude_code" },
  );
  const weeks = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-03T08:15:00.000Z", {
    split: false,
  });
  assert.equal(weeks[1]?.pacePct, 5);
  store.close();
});

test("weeks: a complete week has no pace", () => {
  const store = freshStore();
  writeLimitReadings(
    store,
    [
      {
        at: "2026-11-20T10:00:00.000Z",
        window: "seven_day",
        utilization: 40,
        resetsAt: "2026-11-25T20:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-11-27T10:00:00.000Z",
        window: "seven_day",
        utilization: 55,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: null, name: "Max 5x", origin: "claude_code" },
  );
  const weeks = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-04T10:00:00.000Z", {
    split: false,
  });
  assert.equal(weeks[1]?.complete, true);
  assert.equal(weeks[1]?.pacePct, null);
  store.close();
});

test("weeks: the running week has no pace before its first reading's hour", () => {
  const store = freshStore();
  writeLimitReadings(
    store,
    [
      {
        at: "2026-11-26T06:10:00.000Z",
        window: "seven_day",
        utilization: 20,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "statusline",
      },
      // a reading at hour 30 of the running week, but now is hour 12: the running week holds nothing yet at hour 12
      {
        at: "2026-12-04T02:30:00.000Z",
        window: "seven_day",
        utilization: 25,
        resetsAt: "2026-12-09T20:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: null, name: "Max 5x", origin: "claude_code" },
  );
  const weeks = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-03T08:15:00.000Z", {
    split: false,
  });
  assert.equal(weeks[1]?.pacePct, null);
  store.close();
});

test("weeks: delta and pace are null when the two weeks' plans differ", () => {
  const store = freshStore();
  writeLimitReadings(
    store,
    [
      {
        at: "2026-11-26T06:10:00.000Z",
        window: "seven_day",
        utilization: 20,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: null, name: "Max 5x", origin: "claude_code" },
  );
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-03T06:30:00.000Z",
        window: "seven_day",
        utilization: 25,
        resetsAt: "2026-12-09T20:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: null, name: "Max 20x", origin: "claude_code" },
  );
  const weeks = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-03T08:15:00.000Z", {
    split: false,
  });
  assert.equal(weeks[1]?.deltaPct, null);
  assert.equal(weeks[1]?.pacePct, null);
  store.close();
});

test("weeks: delta and pace are null when only one of the two weeks has a plan", () => {
  const store = freshStore();
  writeLimitReadings(
    store,
    [
      {
        at: "2026-11-26T06:10:00.000Z",
        window: "seven_day",
        utilization: 20,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: null, name: null, origin: null },
  );
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-03T06:30:00.000Z",
        window: "seven_day",
        utilization: 25,
        resetsAt: "2026-12-09T20:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: null, name: "Max 20x", origin: "claude_code" },
  );
  const weeks = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-03T08:15:00.000Z", {
    split: false,
  });
  assert.equal(weeks[1]?.deltaPct, null);
  assert.equal(weeks[1]?.pacePct, null);
  store.close();
});

test("weeks: two weeks without a plan compare", () => {
  const store = freshStore();
  writeLimitReadings(
    store,
    [
      {
        at: "2026-11-26T06:10:00.000Z",
        window: "seven_day",
        utilization: 20,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-12-03T06:30:00.000Z",
        window: "seven_day",
        utilization: 25,
        resetsAt: "2026-12-09T20:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: null, name: null, origin: null },
  );
  const weeks = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-03T08:15:00.000Z", {
    split: false,
  });
  assert.equal(weeks[1]?.deltaPct, 5);
  assert.equal(weeks[1]?.pacePct, 5);
  store.close();
});

test("weeks: delta and pace are null when no week ends within 8 days before", () => {
  const store = freshStore();
  writeLimitReadings(
    store,
    [
      // two weeks apart: the week of 2026-11-25 has no stored reading
      {
        at: "2026-11-15T06:10:00.000Z",
        window: "seven_day",
        utilization: 20,
        resetsAt: "2026-11-18T20:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-11-26T06:30:00.000Z",
        window: "seven_day",
        utilization: 25,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: null, name: "Max 5x", origin: "claude_code" },
  );
  const weeks = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-11-26T08:15:00.000Z", {
    split: false,
  });
  assert.equal(weeks.length, 2);
  assert.equal(weeks[1]?.deltaPct, null);
  assert.equal(weeks[1]?.pacePct, null);
  store.close();
});

test("weeks: staleness is the hours from the last reading to the reset, for a complete week only", () => {
  const store = freshStore();
  writeLimitReadings(
    store,
    [
      {
        at: "2026-12-02T09:30:00.000Z",
        window: "seven_day",
        utilization: 40,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-12-03T10:00:00.000Z",
        window: "seven_day",
        utilization: 22,
        resetsAt: "2026-12-09T20:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: null, name: null, origin: null },
  );
  const weeks = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-04T10:00:00.000Z", {
    split: false,
  });
  assert.equal(weeks[0]?.stalenessH, 10.5);
  assert.equal(weeks[1]?.stalenessH, null, "the running week has no staleness");
  store.close();
});

test("weeks: a week carries the plan's origin of the reading its plan came from", () => {
  const store = freshStore();
  writeLimitReadings(
    store,
    [
      {
        at: "2026-11-26T06:10:00.000Z",
        window: "seven_day",
        utilization: 20,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "manual",
      },
    ],
    { tier: null, name: "Team", origin: "user" },
  );
  const [week] = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-04T10:00:00.000Z", {
    split: false,
  });
  assert.equal(week?.plan, "Team");
  assert.equal(week?.planOrigin, "user");
  store.close();
});

test("weeks: first_reading_at is the week's first reading to the nearest minute; the compare cells ride on the row", () => {
  const store = freshStore();
  writeLimitReadings(
    store,
    [
      {
        at: "2026-11-27T10:00:00.000Z",
        window: "seven_day",
        utilization: 40,
        resetsAt: "2026-12-02T20:00:00.000Z",
        source: "statusline",
      },
      {
        at: "2026-12-03T06:29:40.120Z",
        window: "seven_day",
        utilization: 25,
        resetsAt: "2026-12-09T20:00:00.000Z",
        source: "statusline",
      },
    ],
    { tier: null, name: "Team", origin: "user" },
  );
  const weeks = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-03T08:15:00.000Z", {
    split: false,
  });
  const { rows } = limitsRows(weeks, "UTC");
  assert.equal(rows[1]?.values.first_reading_at, "2026-12-03T06:30:00.000Z");
  assert.equal(rows[1]?.values.delta_pct, -15);
  assert.equal(rows[1]?.values.pace_pct, null, "the previous week had no reading by hour 12");
  assert.equal(rows[1]?.values.staleness_h, null);
  assert.equal(rows[0]?.values.staleness_h, 130);
  assert.equal(rows[1]?.values.plan_origin, "user");
  store.close();
});

test("weeks: the published pace is the difference to a tenth of a point, not to a whole one", () => {
  const store = freshStore();
  const at = (time: string, utilization: number, resetsAt: string) =>
    ({ at: time, window: "seven_day", utilization, resetsAt, source: "statusline" }) as const;
  writeLimitReadings(
    store,
    [
      at("2026-11-26T06:10:00.000Z", 20.4, "2026-12-02T20:00:00.000Z"),
      at("2026-12-03T06:30:00.000Z", 19.9, "2026-12-09T20:00:00.000Z"),
    ],
    { tier: null, name: "Max 5x", origin: "claude_code" },
  );
  const weeks = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-03T08:15:00.000Z", {
    split: false,
  });
  assert.equal(weeks[1]?.pacePct, -0.5);
  assert.equal(limitsRows(weeks, "UTC").rows.at(-1)?.values.pace_pct, -0.5);
  store.close();
});
