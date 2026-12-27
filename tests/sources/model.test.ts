import assert from "node:assert/strict";
import { test } from "node:test";
import { normaliseModel } from "../../src/sources/claude-code/model.js";

test("normaliseModel strips a trailing [1m] suffix", () => {
  assert.equal(normaliseModel("claude-opus-5[1m]"), "claude-opus-5");
});

test("normaliseModel strips a trailing -YYYYMMDD date", () => {
  assert.equal(normaliseModel("claude-sonnet-4-5-20250929"), "claude-sonnet-4-5");
});

test("normaliseModel strips the bracket suffix first and then the date", () => {
  assert.equal(normaliseModel("claude-opus-4-1-20250805[1m]"), "claude-opus-4-1");
});

test("normaliseModel passes an unknown shape through unchanged", () => {
  assert.equal(normaliseModel("<synthetic>"), "<synthetic>");
  assert.equal(normaliseModel("some-future-model-9"), "some-future-model-9");
});

test("normaliseModel keeps a version number that only looks like a date", () => {
  assert.equal(normaliseModel("claude-opus-4-1"), "claude-opus-4-1");
});
