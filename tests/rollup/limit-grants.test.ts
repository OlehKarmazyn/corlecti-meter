import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { readLimitWeeksView } from "../../src/rollup/limits.js";
import { readSnapshot } from "../../src/rollup/read.js";
import { carriedAt } from "../../src/rules/curve.js";
import { weekProjection } from "../../src/rules/week.js";
import { openStore, type Store } from "../../src/store/index.js";
import { writeLimitSnapshot } from "../../src/store/limits.js";

// A grant inside a week: the peak keeps its meaning (the highest reading), the level is the last segment's, the points given
// back are counted, the curve steps down at the grant's hour, and the compare figures and the projection run on
// consumption (level + points given back). The week resets 2026-12-23T20:00Z, so its hour 0 starts 2026-12-16T20:00Z.

function freshStore(): Store {
  const store = openStore(join(mkdtempSync(join(tmpdir(), "meter-limit-grants-view-")), "m.db"));
  ensurePricingVersion(store);
  return store;
}

/** The evidence: 64, 66 then 19 (the grant) in hour 52, 20 in hour 53, 34 in hour 64. */
function writeEvidence(store: Store): void {
  for (const [at, pct] of [
    ["2026-12-19T00:33:08.000Z", 64],
    ["2026-12-19T00:43:20.000Z", 66],
    ["2026-12-19T00:54:13.000Z", 19],
    ["2026-12-19T01:04:22.000Z", 20],
    ["2026-12-19T12:52:02.000Z", 34],
  ] as const) {
    writeLimitSnapshot(store, at, [
      { window: "seven_day", utilization: pct, resetsAt: "2026-12-23T20:00:00.000Z" },
    ]);
  }
}

test("grant week: peak 66, level 34, 47 points given back, and the grant itself", () => {
  const store = freshStore();
  writeEvidence(store);
  const [week] = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-19T12:55:00.000Z", {
    split: false,
  });
  assert.equal(week?.peakPct, 66);
  assert.equal(week?.levelPct, 34);
  assert.equal(week?.grantedPct, 47);
  assert.deepEqual(week?.grants, [{ at: "2026-12-19T00:54:13.000Z", beforePct: 66, afterPct: 19 }]);
  store.close();
});

test("grant week: the grant's hour carries its points and the level after the grant", () => {
  const store = freshStore();
  writeEvidence(store);
  const [week] = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-19T12:55:00.000Z", {
    split: false,
  });
  assert.deepEqual(week?.curve, [
    { hour: 52, pct: 19, granted: 47 },
    { hour: 53, pct: 20 },
    { hour: 64, pct: 34 },
  ]);
  store.close();
});

test("grant curve: the carried value restarts at the hour that holds a grant", () => {
  const curve = [
    { hour: 10, pct: 60 },
    { hour: 52, pct: 19, granted: 47 },
    { hour: 53, pct: 20 },
    { hour: 64, pct: 34 },
  ];
  assert.equal(carriedAt(curve, 51), 60);
  assert.equal(carriedAt(curve, 52), 19);
  assert.equal(carriedAt(curve, 60), 20);
  assert.equal(carriedAt(curve, 167), 34);
});

test("grant week: delta and pace compare consumption (level + points given back)", () => {
  const store = freshStore();
  // the previous week (start 2026-12-09T20:00Z): 50 at hour 52, 60 at hour 64
  writeLimitSnapshot(store, "2026-12-12T00:10:00.000Z", [
    { window: "seven_day", utilization: 50, resetsAt: "2026-12-16T20:00:00.000Z" },
  ]);
  writeLimitSnapshot(store, "2026-12-12T12:10:00.000Z", [
    { window: "seven_day", utilization: 60, resetsAt: "2026-12-16T20:00:00.000Z" },
  ]);
  writeEvidence(store);
  const weeks = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-19T12:55:00.000Z", {
    split: false,
  });
  assert.equal(weeks[1]?.deltaPct, 21);
  assert.equal(weeks[1]?.pacePct, 21);
  store.close();
});

test("grant projection: rate = consumption / hLast, h100 = hLast + (100 - level) / rate", () => {
  const projection = weekProjection({
    complete: false,
    curve: [],
    firstReadingAt: "2026-12-17T00:00:00.000Z",
    lastReadingAt: "2026-12-19T00:00:00.000Z",
    startsAt: "2026-12-16T20:00:00.000Z",
    peakPct: 66,
    levelPct: 34,
    grantedPct: 47,
  });
  // hLast 52; rate 81 / 52; 52 + 66 * 52 / 81 = 94.37
  assert.deepEqual(projection, { h100: 94.4, end: 214.7 });
});

test("grant projection: without a grant it is today's 100 * hLast / peak", () => {
  const projection = weekProjection({
    complete: false,
    curve: [],
    firstReadingAt: "2026-12-17T00:00:00.000Z",
    lastReadingAt: "2026-12-19T00:00:00.000Z",
    startsAt: "2026-12-16T20:00:00.000Z",
    peakPct: 40,
    levelPct: 40,
    grantedPct: 0,
  });
  assert.deepEqual(projection, { h100: 130, end: 129.2 });
});

test("two grants in one week: points given back add up, the curve steps down twice and carries the second level", () => {
  const store = freshStore();
  // hour 52: 66 then 19 (grant 1); hour 105: 66; hour 109: 1 (grant 2), then 3
  for (const [at, pct] of [
    ["2026-12-19T00:43:20.000Z", 66],
    ["2026-12-19T00:54:13.000Z", 19],
    ["2026-12-21T05:27:21.000Z", 66],
    ["2026-12-21T09:36:51.000Z", 1],
    ["2026-12-21T09:50:00.000Z", 3],
  ] as const) {
    writeLimitSnapshot(store, at, [
      { window: "seven_day", utilization: pct, resetsAt: "2026-12-23T20:00:00.000Z" },
    ]);
  }
  const [week] = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-21T10:00:00.000Z", {
    split: false,
  });
  assert.equal(week?.peakPct, 66);
  assert.equal(week?.levelPct, 3);
  assert.equal(week?.grantedPct, 112);
  assert.deepEqual(week?.curve, [
    { hour: 52, pct: 19, granted: 47 },
    { hour: 105, pct: 66 },
    { hour: 109, pct: 3, granted: 65 },
  ]);
  assert.equal(carriedAt(week?.curve ?? [], 108), 66);
  assert.equal(carriedAt(week?.curve ?? [], 167), 3);
  store.close();
});

test("two grants in one week: the projection runs from the second level at the consumption's pace", () => {
  const projection = weekProjection({
    complete: false,
    curve: [],
    firstReadingAt: "2026-12-17T00:00:00.000Z",
    lastReadingAt: "2026-12-21T09:00:00.000Z",
    startsAt: "2026-12-16T20:00:00.000Z",
    peakPct: 66,
    levelPct: 0,
    grantedPct: 112,
  });
  // hLast 109; consumption 112; 109 + 100 * 109 / 112 = 206.3, past the reset: no warning
  assert.deepEqual(projection, { h100: 206.3, end: 60.6 });
});
