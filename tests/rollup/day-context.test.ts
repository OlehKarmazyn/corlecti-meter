import assert from "node:assert/strict";
import { test } from "node:test";
import { dayContext } from "../../src/sinks/dashboard/web/view.js";

/** Consecutive days from `first`, one cost each; a test names every figure it asserts on. */
function days(first: string, costs: (number | null)[]): { date: string; cost: number | null }[] {
  const start = Date.parse(`${first}T00:00:00Z`);
  return costs.map((cost, i) => ({
    date: new Date(start + i * 86_400_000).toISOString().slice(0, 10),
    cost,
  }));
}

test("month to date is the sum of the days of the same month up to and including the day, in cents", () => {
  const history = days("2026-09-29", [100, 200, 0.1, 0.2, 5]);
  assert.equal(dayContext(history, 0).monthToDate, 100);
  assert.equal(dayContext(history, 1).monthToDate, 300);
  assert.equal(dayContext(history, 2).monthToDate, 0.1);
  assert.equal(dayContext(history, 3).monthToDate, 0.3);
  assert.equal(dayContext(history, 4).monthToDate, 5.3);
});

test("a day of the month without a known cost makes the month to date unknown, never a smaller sum", () => {
  const history = days("2026-10-01", [10, null, 10]);
  assert.equal(dayContext(history, 2).monthToDate, null);
  assert.equal(dayContext(history, 0).monthToDate, 10);
});

test("the average is that of the days before the day inside the history, at most 30, from 7 days of history on", () => {
  const history = days("2026-09-01", [10, 10, 10, 10, 10, 10, 10, 40]);
  const seventh = dayContext(history, 7);
  assert.equal(seventh.average, 10);
  assert.equal(seventh.windowDays, 7);
  assert.equal(dayContext(history, 6).average, null);
  assert.equal(dayContext(history, 6).vsAverage, null);
});

test("the average looks back at most 30 days: the 31st day back is left out", () => {
  const costs = [1000, ...new Array<number>(30).fill(10), 25];
  const history = days("2026-08-01", costs);
  const last = dayContext(history, 31);
  assert.equal(last.windowDays, 30);
  assert.equal(last.average, 10);
  assert.equal(last.vsAverage, 150);
});

test("the change against the average is a percent with one decimal", () => {
  const history = days("2026-09-01", [30, 30, 30, 30, 30, 30, 30, 40]);
  assert.equal(dayContext(history, 7).vsAverage, 33.3);
  const down = days("2026-09-01", [30, 30, 30, 30, 30, 30, 30, 15]);
  assert.equal(dayContext(down, 7).vsAverage, -50);
});

test("an average of zero or an unknown cost in the window gives no percent, never a change against zero", () => {
  const zero = days("2026-09-01", [0, 0, 0, 0, 0, 0, 0, 5]);
  assert.equal(dayContext(zero, 7).average, 0);
  assert.equal(dayContext(zero, 7).vsAverage, null);
  const unknown = days("2026-09-01", [10, 10, null, 10, 10, 10, 10, 20]);
  assert.equal(dayContext(unknown, 7).average, null);
  assert.equal(dayContext(unknown, 7).vsAverage, null);
});

test("an unknown cost of the day itself gives no percent but keeps the average", () => {
  const history = days("2026-09-01", [10, 10, 10, 10, 10, 10, 10, null]);
  const last = dayContext(history, 7);
  assert.equal(last.average, 10);
  assert.equal(last.vsAverage, null);
});

test("the week trend compares the average of the 7 days ending on the day with the 7 days before them", () => {
  const rising = days("2026-09-01", [...new Array<number>(7).fill(10), ...new Array<number>(7).fill(20)]);
  const last = dayContext(rising, 13);
  assert.equal(last.weekAverage, 20);
  assert.equal(last.weekTrend, 100);
  const falling = days("2026-09-01", [...new Array<number>(7).fill(20), ...new Array<number>(7).fill(10)]);
  assert.equal(dayContext(falling, 13).weekTrend, -50);
});

test("the week trend needs 14 days of history", () => {
  const history = days("2026-09-01", new Array<number>(14).fill(10));
  assert.equal(dayContext(history, 12).weekTrend, null);
  assert.equal(dayContext(history, 12).weekAverage, 10);
  assert.equal(dayContext(history, 13).weekTrend, 0);
});

test("the week trend is a percent with one decimal and moves with the days, not only with the last one", () => {
  const history = days("2026-09-01", [...new Array<number>(7).fill(30), ...new Array<number>(8).fill(40)]);
  assert.equal(dayContext(history, 13).weekTrend, 33.3);
  assert.equal(dayContext(history, 14).weekTrend, 27.3);
});

test("the week trend is unknown when a window has an unknown cost or the week before cost nothing", () => {
  const zero = days("2026-09-01", [...new Array<number>(7).fill(0), ...new Array<number>(7).fill(5)]);
  assert.equal(dayContext(zero, 13).weekTrend, null);
  const unknownNow = days("2026-09-01", [...new Array<number>(7).fill(10), 20, 20, null, 20, 20, 20, 20]);
  assert.equal(dayContext(unknownNow, 13).weekAverage, null);
  assert.equal(dayContext(unknownNow, 13).weekTrend, null);
  const unknownBefore = days("2026-09-01", [10, null, 10, 10, 10, 10, 10, 20, 20, 20, 20, 20, 20, 20]);
  assert.equal(dayContext(unknownBefore, 13).weekAverage, 20);
  assert.equal(dayContext(unknownBefore, 13).weekTrend, null);
});
