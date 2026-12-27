import assert from "node:assert/strict";
import { test } from "node:test";
import { resetsMeet, sameReset, sameWindow, windowOver } from "../../src/rules/reset.js";

const AT = "2026-12-09T20:00:00.000Z";

test("two resets under a minute apart are one, a minute apart are two", () => {
  assert.equal(resetsMeet(AT, "2026-12-09T19:59:00.001Z"), true);
  assert.equal(resetsMeet(AT, "2026-12-09T20:01:00.000Z"), false);
});

test("an unreadable reset is like no other for the menu; two of them are one for the store", () => {
  assert.equal(resetsMeet("soon", "soon"), false);
  assert.equal(sameReset("soon", "later"), true);
  assert.equal(sameReset("soon", AT), false);
  assert.equal(sameReset(null, null), true);
  assert.equal(sameReset(null, AT), false);
});

test("a window is over from its reset on; one with no reset or an unreadable one is not over", () => {
  const now = Date.parse(AT);
  assert.equal(windowOver(AT, now), true);
  assert.equal(windowOver("2026-12-09T20:00:00.001Z", now), false);
  assert.equal(windowOver(null, now), false);
  assert.equal(windowOver(undefined, now), false);
  assert.equal(windowOver("soon", now), false);
});

test("two resets of the 5-hour limit under an hour apart are one window; of the weekly limit they are two", () => {
  const later = "2026-12-09T20:05:00.000Z";
  assert.equal(sameWindow("five_hour", AT, later), true);
  assert.equal(sameWindow("five_hour", AT, "2026-12-09T21:00:00.000Z"), false);
  assert.equal(sameWindow("seven_day", AT, later), false);
  assert.equal(sameWindow("five_hour", null, AT), false);
});
