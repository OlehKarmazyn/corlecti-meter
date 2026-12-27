import assert from "node:assert/strict";
import { test } from "node:test";
import { largestRemainder, totalCents } from "../../src/rollup/cents.js";

test("three parts of 0.333 round to cents that sum to the rounded total 1.00", () => {
  const total = totalCents([0.333, 0.333, 0.333]);
  assert.equal(total, 100);
  const cents = largestRemainder([0.333, 0.333, 0.333], total);
  assert.deepEqual(cents, [34, 33, 33]);
});

test("the largest fractional part gets the spare cent, ties go to the earlier part", () => {
  assert.deepEqual(largestRemainder([0.101, 0.109, 0.19], 40), [10, 11, 19]);
  assert.deepEqual(largestRemainder([0.5, 0.5], 100), [50, 50]);
  assert.deepEqual(largestRemainder([0.005, 0.005], 1), [1, 0]);
});

test("an empty list stays empty and zeros stay zero", () => {
  assert.deepEqual(largestRemainder([], 0), []);
  assert.deepEqual(largestRemainder([0, 0], 0), [0, 0]);
  assert.equal(totalCents([]), 0);
});

test("parts that already are whole cents are returned unchanged", () => {
  assert.deepEqual(largestRemainder([1.25, 2.5, 0.01], 376), [125, 250, 1]);
});

test("a float sum just below a cent boundary still rounds to the intended total", () => {
  assert.equal(totalCents([0.1, 0.2]), 30);
  assert.deepEqual(largestRemainder([0.1, 0.2], 30), [10, 20]);
});
