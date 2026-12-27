import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { readLimitWeeksView } from "../../src/rollup/limits.js";
import { readSnapshot } from "../../src/rollup/read.js";
import { openStore, type Store, upsertRequests } from "../../src/store/index.js";
import { writeLimitSnapshot } from "../../src/store/limits.js";

// The money of a week: the API-equivalent cost of all usage in [startsAt, min(resetsAt, now)), on the read path every cost
// takes (`windowCost`). 1 000 000 input tokens of claude-opus-5-5 cost $4.00 at list price.

function freshStore(): Store {
  const store = openStore(join(mkdtempSync(join(tmpdir(), "meter-limit-weeks-view-")), "m.db"));
  ensurePricingVersion(store);
  return store;
}

function request(sessionId: string, tsUtc: string, input: number, model = "claude-opus-5-5") {
  return {
    tsUtc,
    tool: "claude_code",
    sessionId,
    model,
    messageId: `msg_${sessionId}_${tsUtc}`,
    requestKey: `req_${sessionId}_${tsUtc}`,
    input,
    output: 0,
    projectRoot: "/work/example",
  };
}

test("week view: the cost counts the week's own minutes only; a past week is complete", () => {
  const store = freshStore();
  upsertRequests(store, [
    request("s-early", "2026-11-20T08:00:00.000Z", 1_000_000),
    request("s-before", "2026-11-25T19:59:30.000Z", 1_000_000),
    request("s-start", "2026-11-25T20:00:10.000Z", 1_000_000),
    request("s-mid", "2026-11-28T12:00:00.000Z", 2_000_000),
    request("s-last", "2026-12-02T19:59:50.000Z", 1_000_000),
    request("s-next", "2026-12-02T20:00:10.000Z", 1_000_000),
  ]);
  writeLimitSnapshot(store, "2026-12-01T14:14:00.000Z", [
    { window: "seven_day", utilization: 80, resetsAt: "2026-12-02T19:59:59.815Z" },
  ]);
  const weeks = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-04T10:00:00.000Z", {
    split: true,
  });
  assert.equal(weeks.length, 1);
  const [week] = weeks;
  assert.equal(week?.resetsAt, "2026-12-02T20:00:00.000Z");
  assert.equal(week?.startsAt, "2026-11-25T20:00:00.000Z");
  assert.equal(week?.costUsd?.toFixed(2), "16.00");
  assert.equal(week?.usdPerPct, null, "no split: no Claude Code points to divide by");
  assert.equal(week?.complete, true);
  store.close();
});

test("week view: the running week counts up to now and is not complete", () => {
  const store = freshStore();
  upsertRequests(store, [
    request("s-early", "2026-11-20T08:00:00.000Z", 1_000_000),
    request("s-in", "2026-12-03T12:00:00.000Z", 1_000_000),
    request("s-later", "2026-12-05T12:00:00.000Z", 1_000_000),
  ]);
  writeLimitSnapshot(store, "2026-12-04T10:00:00.000Z", [
    { window: "seven_day", utilization: 10, resetsAt: "2026-12-09T20:00:00.260Z" },
  ]);
  const [week] = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-04T10:00:00.000Z", {
    split: true,
  });
  assert.equal(week?.costUsd?.toFixed(2), "4.00");
  assert.equal(week?.usdPerPct, null);
  assert.equal(week?.complete, false);
  store.close();
});

test("week view: Claude Code at 0 points has no $ per 1%", () => {
  const store = freshStore();
  upsertRequests(store, [request("s-early", "2026-11-20T08:00:00.000Z", 1_000_000)]);
  writeLimitSnapshot(
    store,
    "2026-12-04T10:00:00.000Z",
    [{ window: "seven_day", utilization: 3, resetsAt: "2026-12-09T20:00:00.000Z" }],
    {
      windowStartedAt: "2026-12-02T20:00:00.000Z",
      asOf: "2026-12-04T10:00:01.000Z",
      rows: [
        { key: "claude_code", displayName: "Claude Code", percent: 0, percentOfLimit: 0 },
        { key: "chat", displayName: "Chats", percent: 100, percentOfLimit: 3 },
      ],
    },
  );
  const [week] = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-04T10:00:00.000Z", {
    split: true,
  });
  assert.equal(week?.costUsd, 0);
  assert.equal(week?.usdPerPct, null);
  store.close();
});

test("week view: a week that began before the meter's first record has no dollars (Fail-Closed)", () => {
  const store = freshStore();
  upsertRequests(store, [request("s-late", "2026-12-04T08:00:00.000Z", 1_000_000)]);
  writeLimitSnapshot(store, "2026-12-04T10:00:00.000Z", [
    { window: "seven_day", utilization: 30, resetsAt: "2026-12-09T20:00:00.000Z" },
  ]);
  const [week] = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-04T10:00:00.000Z", {
    split: true,
  });
  assert.equal(week?.costUsd, null);
  assert.equal(week?.usdPerPct, null);
  assert.equal(week?.peakPct, 30);
  store.close();
});

test("week view: a week with tokens of a model without a price has no dollars (Fail-Closed)", () => {
  const store = freshStore();
  upsertRequests(store, [
    request("s-early", "2026-11-20T08:00:00.000Z", 1_000_000),
    request("s-odd", "2026-12-03T12:00:00.000Z", 1_000_000, "claude-unknown-9"),
  ]);
  writeLimitSnapshot(store, "2026-12-04T10:00:00.000Z", [
    { window: "seven_day", utilization: 30, resetsAt: "2026-12-09T20:00:00.000Z" },
  ]);
  const [week] = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-04T10:00:00.000Z", {
    split: true,
  });
  assert.equal(week?.costUsd, null);
  assert.equal(week?.usdPerPct, null);
  store.close();
});

test("week view: no snapshot is no week", () => {
  const store = freshStore();
  assert.deepEqual(
    readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-04T10:00:00.000Z", { split: true }),
    [],
  );
  store.close();
});

test("week view: two resets on one board-local day are ONE week: max peak, summed readings, the reset of its newest reading", () => {
  const store = freshStore();
  upsertRequests(store, [
    request("s-early", "2026-11-20T08:00:00.000Z", 1_000_000),
    request("s-in", "2026-12-03T12:00:00.000Z", 1_000_000),
    request("s-late-hour", "2026-12-09T20:30:00.000Z", 1_000_000),
  ]);
  writeLimitSnapshot(store, "2026-12-04T10:00:00.000Z", [
    { window: "seven_day", utilization: 20, resetsAt: "2026-12-09T20:00:00.000Z" },
  ]);
  writeLimitSnapshot(store, "2026-12-04T11:00:00.000Z", [
    { window: "seven_day", utilization: 22, resetsAt: "2026-12-09T21:00:00.000Z" },
  ]);
  const weeks = readLimitWeeksView(store, readSnapshot(store, "Europe/Warsaw"), "2026-12-10T10:00:00.000Z", {
    split: true,
  });
  assert.equal(weeks.length, 1);
  const [week] = weeks;
  assert.equal(week?.resetsAt, "2026-12-09T21:00:00.000Z");
  assert.equal(week?.startsAt, "2026-12-02T21:00:00.000Z");
  assert.equal(week?.peakPct, 22);
  assert.equal(week?.readings, 2);
  assert.equal(week?.firstReadingAt, "2026-12-04T10:00:00.000Z");
  assert.equal(week?.lastReadingAt, "2026-12-04T11:00:00.000Z");
  assert.equal(week?.costUsd?.toFixed(2), "8.00");
});

test("week view: $ per 1% is Claude Code's cost over Claude Code's points; null without a split", () => {
  const store = freshStore();
  upsertRequests(store, [
    request("s-early", "2026-11-20T08:00:00.000Z", 1_000_000),
    request("s-in", "2026-12-03T12:00:00.000Z", 10_000_000),
  ]);
  writeLimitSnapshot(store, "2026-12-01T10:00:00.000Z", [
    { window: "seven_day", utilization: 50, resetsAt: "2026-12-02T20:00:00.000Z" },
  ]);
  writeLimitSnapshot(
    store,
    "2026-12-04T10:00:00.000Z",
    [{ window: "seven_day", utilization: 30, resetsAt: "2026-12-09T20:00:00.000Z" }],
    {
      windowStartedAt: "2026-12-02T20:00:00.000Z",
      asOf: "2026-12-04T10:00:01.000Z",
      rows: [
        { key: "claude_code", displayName: "Claude Code", percent: 66, percentOfLimit: 20 },
        { key: "cowork", displayName: "Cowork", percent: 34, percentOfLimit: 10 },
      ],
    },
  );
  const [noSplit, withSplit] = readLimitWeeksView(
    store,
    readSnapshot(store, "UTC"),
    "2026-12-04T10:00:00.000Z",
    { split: true },
  );
  assert.equal(noSplit?.usdPerPct, null);
  assert.equal(withSplit?.costUsd?.toFixed(2), "40.00");
  assert.equal(withSplit?.usdPerPct?.toFixed(2), "2.00");
});

test("week view: $ per 1% is null under MIN_BASE_PERCENT points, as the split withholds", () => {
  const store = freshStore();
  upsertRequests(store, [
    request("s-early", "2026-11-20T08:00:00.000Z", 1_000_000),
    request("s-in", "2026-12-03T12:00:00.000Z", 1_000_000),
  ]);
  writeLimitSnapshot(
    store,
    "2026-12-04T10:00:00.000Z",
    [{ window: "seven_day", utilization: 30, resetsAt: "2026-12-09T20:00:00.000Z" }],
    {
      windowStartedAt: "2026-12-02T20:00:00.000Z",
      asOf: "2026-12-04T10:00:01.000Z",
      rows: [
        { key: "claude_code", displayName: "Claude Code", percent: 2, percentOfLimit: 0.5 },
        { key: "cowork", displayName: "Cowork", percent: 98, percentOfLimit: 29.5 },
      ],
    },
  );
  const [week] = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-04T10:00:00.000Z", {
    split: true,
  });
  assert.equal(week?.costUsd?.toFixed(2), "4.00");
  assert.equal(week?.usdPerPct, null);
});

test("week view: $ per 1% uses the cost up to the split's as_of, not to the week's end; cost_usd stays the whole week", () => {
  const store = freshStore();
  upsertRequests(store, [
    request("s-early", "2026-11-20T08:00:00.000Z", 1_000_000),
    request("s-in", "2026-12-03T12:00:00.000Z", 10_000_000),
    request("s-after-split", "2026-12-06T12:00:00.000Z", 10_000_000),
  ]);
  writeLimitSnapshot(
    store,
    "2026-12-04T10:00:00.000Z",
    [{ window: "seven_day", utilization: 30, resetsAt: "2026-12-09T20:00:00.000Z" }],
    {
      windowStartedAt: "2026-12-02T19:59:59.815Z",
      asOf: "2026-12-04T10:00:01.000Z",
      rows: [
        { key: "claude_code", displayName: "Claude Code", percent: 66, percentOfLimit: 20 },
        { key: "cowork", displayName: "Cowork", percent: 34, percentOfLimit: 10 },
      ],
    },
  );
  // the split vanished from the later readings
  writeLimitSnapshot(store, "2026-12-08T10:00:00.000Z", [
    { window: "seven_day", utilization: 60, resetsAt: "2026-12-09T20:00:00.000Z" },
  ]);
  const [week] = readLimitWeeksView(store, readSnapshot(store, "UTC"), "2026-12-10T10:00:00.000Z", {
    split: true,
  });
  assert.equal(week?.costUsd?.toFixed(2), "80.00");
  assert.equal(week?.usdPerPct?.toFixed(2), "2.00");
});
