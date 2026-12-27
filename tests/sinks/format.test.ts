import assert from "node:assert/strict";
import { test } from "node:test";
import { hourCount, percentText } from "../../src/sinks/dashboard/web/format.js";

test("an hourly count is short, and never shows a unit it has outgrown", () => {
  assert.equal(hourCount(0), "0");
  assert.equal(hourCount(640), "640");
  assert.equal(hourCount(999), "999");
  assert.equal(hourCount(1000), "1K");
  assert.equal(hourCount(1640), "1.6K");
  assert.equal(hourCount(9960), "10K");
  assert.equal(hourCount(15_400), "15K");
  assert.equal(hourCount(999_499), "999K");
  assert.equal(hourCount(999_600), "1M");
  assert.equal(hourCount(1_240_000), "1.2M");
});

test("a limit's use in words: 0% is nothing at all, and 100% is all of it", () => {
  assert.equal(percentText(0), "0%");
  assert.equal(percentText(0.3), "under 1%");
  assert.equal(percentText(0.6), "1%");
  assert.equal(percentText(99.7), "99%");
  assert.equal(percentText(100), "100%");
});
