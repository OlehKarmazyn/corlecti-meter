import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { limitWeekUsage } from "../../src/rollup/limit-week.js";
import { readLimitWeeksView } from "../../src/rollup/limits.js";
import { readSnapshot } from "../../src/rollup/read.js";
import {
  insertPrompts,
  openStore,
  type Store,
  upsertRequests,
  upsertSession,
} from "../../src/store/index.js";
import { writeLimitReadings } from "../../src/store/limits.js";

// The usage of the running limit week, counted from its reset to the minute: the reset falls inside a day, so no sum of day
// rows can say it. 1 000 000 input tokens of claude-opus-5-5 cost $4.00 at list price.

const NOW = "2026-12-07T12:00:00.000Z";
const START = "2026-12-03T20:00:00.000Z";
const RESET = "2026-12-10T20:00:00.000Z";
const CONFIG = { timezone: "UTC", hostLabel: "testhost", aliases: {}, groups: {} };

const NO_PLAN = { tier: null, name: null, origin: null };

function store(): Store {
  const s = openStore(join(mkdtempSync(join(tmpdir(), "meter-limit-week-")), "m.db"));
  ensurePricingVersion(s);
  return s;
}

function request(project: string, session: string, tsUtc: string, input: number, model = "claude-opus-5-5") {
  return {
    tsUtc,
    tool: "claude_code",
    sessionId: session,
    model,
    messageId: `msg_${session}_${tsUtc}`,
    requestKey: `req_${session}_${tsUtc}`,
    input,
    output: 0,
    projectRoot: `/work/${project}`,
  };
}

function prompt(project: string, session: string, tsUtc: string) {
  return {
    tsUtc,
    tool: "claude_code",
    sessionId: session,
    projectRoot: `/work/${project}`,
    chars: 10,
    isSlashCommand: false,
  };
}

function reading(at: string, utilization: number, resetsAt = RESET) {
  return { at, window: "seven_day", utilization, resetsAt, source: "statusline" as const };
}

/** The reset is at 20:00 of 3 December: one request an hour before it, the rest after. */
function filled(): Store {
  const s = store();
  upsertRequests(s, [
    request("alpha", "s-old", "2026-11-26T19:00:00.000Z", 1_000_000),
    request("alpha", "s-last-week", "2026-11-27T10:00:00.000Z", 3_000_000),
    request("alpha", "s-late-last-week", "2026-12-02T10:00:00.000Z", 9_000_000),
    request("alpha", "s-across", "2026-12-03T19:00:00.000Z", 1_000_000),
    request("alpha", "s-across", "2026-12-03T21:00:00.000Z", 2_000_000),
    request("beta", "s-new", "2026-12-05T09:30:00.000Z", 500_000),
  ]);
  insertPrompts(s, [
    prompt("alpha", "s-across", "2026-12-03T18:59:00.000Z"),
    prompt("alpha", "s-across", "2026-12-03T20:59:00.000Z"),
    prompt("beta", "s-new", "2026-12-05T09:29:00.000Z"),
  ]);
  writeLimitReadings(
    s,
    [reading("2026-12-04T10:00:00.000Z", 10), reading("2026-12-07T10:00:00.000Z", 40)],
    NO_PLAN,
  );
  return s;
}

test("the running limit week counts from the reset to the minute, not from the start of its day", () => {
  const s = filled();
  const week = limitWeekUsage(s, readSnapshot(s, "UTC"), CONFIG, { now: NOW, home: "/nobody" });
  assert.ok(week);
  assert.equal(week.startsAt, START);
  assert.equal(week.resetsAt, RESET);
  // $8.00 after the reset of the session that began before it, $2.00 of the new one; the $4.00 of 19:00 is last week's
  assert.deepEqual(
    week.period.days[0]?.rows.map((r) => [r.project, r.cost_usd, r.requests]),
    [
      ["alpha", 8, 1],
      ["beta", 2, 1],
    ],
  );
  assert.equal(week.period.totals.cost_usd, 10);
  assert.equal(week.prompts, 2);
  assert.deepEqual(
    [...week.byProject],
    [
      ["alpha", 1],
      ["beta", 1],
    ],
  );
  assert.deepEqual([...week.byModel], [["claude-opus-5-5", 2]]);
  assert.equal(week.hours[21], 1);
  assert.equal(week.hours[9], 1);
  assert.equal(
    week.hours.reduce((a, b) => a + b, 0),
    2,
  );
  s.close();
});

test("a session that began before the reset is not counted as started in the week", () => {
  const s = filled();
  const week = limitWeekUsage(s, readSnapshot(s, "UTC"), CONFIG, { now: NOW, home: "/nobody" });
  assert.equal(week?.sessions, 1);
  s.close();
});

test("the total equals the running week's API cost of the weeks view, with a cost-state that spans the reset too", () => {
  const s = filled();
  upsertSession(s, {
    sessionId: "s-across",
    tool: "claude_code",
    projectRoot: "/work/alpha",
    firstTs: "2026-12-03T19:00:00.000Z",
    lastTs: "2026-12-03T21:00:00.000Z",
    ccCostUsd: 13.37,
    ccModelUsage: JSON.stringify({ "claude-opus-5-5": { costUSD: 13.37 } }),
  });
  const snapshot = readSnapshot(s, "UTC");
  const view = readLimitWeeksView(s, snapshot, NOW, { split: false }).find((w) => !w.complete);
  const week = limitWeekUsage(s, snapshot, CONFIG, { now: NOW, home: "/nobody" });
  assert.ok(view?.costUsd != null);
  assert.equal(week?.period.totals.cost_usd, Math.round(view.costUsd * 100) / 100);
  assert.notEqual(week?.period.totals.cost_usd, 10);
  s.close();
});

test("the week before is counted up to the same hour, so half a week is not measured against a whole one", () => {
  const s = filled();
  const week = limitWeekUsage(s, readSnapshot(s, "UTC"), CONFIG, { now: NOW, home: "/nobody" });
  // 26 November 20:00 to 30 November 12:00: the $12.00 of the 27th, not the $36.00 of 2 December
  assert.equal(week?.previousUsd, 12);
  s.close();
});

test("the week before is unknown when the records start inside it, never a smaller sum", () => {
  const s = store();
  upsertRequests(s, [
    request("alpha", "s-a", "2026-11-28T10:00:00.000Z", 1_000_000),
    request("alpha", "s-b", "2026-12-04T10:00:00.000Z", 1_000_000),
  ]);
  writeLimitReadings(s, [reading("2026-12-07T10:00:00.000Z", 40)], NO_PLAN);
  const week = limitWeekUsage(s, readSnapshot(s, "UTC"), CONFIG, { now: NOW, home: "/nobody" });
  assert.equal(week?.previousUsd, null);
  s.close();
});

test("no reading of a weekly window, or one whose reset has passed: no limit week", () => {
  const bare = store();
  upsertRequests(bare, [request("alpha", "s-a", "2026-12-04T10:00:00.000Z", 1_000_000)]);
  const context = { now: NOW, home: "/nobody" };
  assert.equal(limitWeekUsage(bare, readSnapshot(bare, "UTC"), CONFIG, context), null);
  bare.close();
  const passed = filled();
  const later = { now: "2026-12-11T09:00:00.000Z", home: "/nobody" };
  assert.equal(limitWeekUsage(passed, readSnapshot(passed, "UTC"), CONFIG, later), null);
  passed.close();
});

test("after the reset moved later the running week is the one the newest reading names, not the earliest reset ahead", () => {
  const s = filled();
  // the readings of `filled` name 10 December 20:00; the newest one names Monday the 14th
  writeLimitReadings(s, [reading("2026-12-07T11:00:00.000Z", 3, "2026-12-14T08:00:00.000Z")], NO_PLAN);
  const week = limitWeekUsage(s, readSnapshot(s, "UTC"), CONFIG, { now: NOW, home: "/nobody" });
  assert.equal(week?.startsAt, "2026-12-07T08:00:00.000Z");
  assert.equal(week?.resetsAt, "2026-12-14T08:00:00.000Z");
  assert.equal(week?.period.totals.cost_usd, 0);
  s.close();
});

test("the week before is unknown when it holds a request without a price, never the sum of the rest", () => {
  const s = filled();
  upsertRequests(s, [request("alpha", "s-unknown", "2026-11-28T10:00:00.000Z", 1_000, "claude-next-9")]);
  const week = limitWeekUsage(s, readSnapshot(s, "UTC"), CONFIG, { now: NOW, home: "/nobody" });
  assert.equal(week?.previousUsd, null);
  s.close();
});

test("a history that begins inside the running week counts no prompt from before its first day", () => {
  const s = store();
  upsertRequests(s, [request("alpha", "s1", "2026-12-05T09:30:00.000Z", 1_000_000)]);
  insertPrompts(s, [
    prompt("alpha", "s1", "2026-12-04T09:00:00.000Z"),
    prompt("alpha", "s1", "2026-12-05T09:29:00.000Z"),
  ]);
  writeLimitReadings(s, [reading("2026-12-07T10:00:00.000Z", 40)], NO_PLAN);
  const week = limitWeekUsage(s, readSnapshot(s, "UTC"), CONFIG, { now: NOW, home: "/nobody" });
  assert.equal(week?.prompts, 1);
  assert.deepEqual([...(week?.byProject ?? [])], [["alpha", 1]]);
  assert.deepEqual([...(week?.byModel ?? [])], [["claude-opus-5-5", 1]]);
});

test("a cost figure without a request is usage: the week counts its prompts from that session's day", () => {
  const s = store();
  upsertSession(s, {
    sessionId: "s-cost-only",
    tool: "claude_code",
    projectRoot: "/work/alpha",
    firstTs: "2026-12-04T08:00:00.000Z",
    lastTs: "2026-12-04T08:00:00.000Z",
    ccCostUsd: 2,
    ccModelUsage: "{}",
  });
  upsertRequests(s, [request("alpha", "s1", "2026-12-05T09:30:00.000Z", 1_000_000)]);
  insertPrompts(s, [
    prompt("alpha", "s0", "2026-12-03T21:00:00.000Z"), // the day before the first usage day
    prompt("alpha", "s0", "2026-12-04T09:00:00.000Z"),
    prompt("alpha", "s1", "2026-12-05T09:29:00.000Z"),
  ]);
  writeLimitReadings(s, [reading("2026-12-07T10:00:00.000Z", 40)], NO_PLAN);
  const week = limitWeekUsage(s, readSnapshot(s, "UTC"), CONFIG, { now: NOW, home: "/nobody" });
  assert.equal(week?.prompts, 2);
});
