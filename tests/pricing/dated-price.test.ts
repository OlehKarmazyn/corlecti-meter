import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  costLogged,
  hasPrice,
  priceChanges,
  priceOf,
  pricingTable,
  usePricingTable,
} from "../../src/pricing/cost.js";
import { CHANGE, datedTable } from "./dated-table.js";

const none = { input: 0, output: 0, cacheRead: 0, cacheW5m: 0, cacheW1h: 0 };

test("the price of a time is the last one that does not begin after it", () => {
  const restore = usePricingTable(datedTable());
  try {
    assert.equal(priceOf("claude-opus-5-5", "")?.input, 4);
    assert.equal(priceOf("claude-opus-5-5", "2026-10-15T11:59:59.999Z")?.input, 4);
    assert.equal(priceOf("claude-opus-5-5", "2026-10-15T12:00")?.input, 8);
    assert.equal(priceOf("claude-opus-5-5", "2026-10-15T12:00:00.000Z")?.input, 8);
    assert.equal(priceOf("claude-opus-5-5", "2027-03-01T00:00:00.000Z")?.input, 8);
    assert.equal(priceOf("claude-haiku-4-5", "2027-03-01T00:00:00.000Z")?.input, 1);
    assert.equal(priceOf("claude-mystery-9", CHANGE), null);
  } finally {
    restore();
  }
});

test("whether a model has a price at all is asked without a time", () => {
  assert.equal(hasPrice("claude-opus-5-5"), true);
  assert.equal(hasPrice("claude-mystery-9"), false);
  assert.equal(hasPrice("__proto__"), false);
});

test("the times a price changes are those of the table in force, and today's table has none", () => {
  assert.deepEqual(priceChanges(), []);
  const restore = usePricingTable(datedTable());
  assert.deepEqual(priceChanges(), [CHANGE]);
  restore();
  assert.deepEqual(priceChanges(), []);
});

test("the logged cost of a row is by the time of its tokens, and of a row on both sides by each part", () => {
  const restore = usePricingTable(datedTable());
  try {
    const row = { ...none, model: "claude-opus-5-5", input: 1_000_000 };
    assert.equal(costLogged({ ...row, at: "" }).costUsd, 4);
    assert.equal(costLogged({ ...row, at: CHANGE }).costUsd, 8);
    const both = costLogged({
      ...row,
      input: 3_000_000,
      at: "",
      byPrice: [
        { ...none, at: "", input: 1_000_000 },
        { ...none, at: CHANGE, input: 2_000_000 },
      ],
    });
    assert.equal(both.costUsd, 20);
  } finally {
    restore();
  }
});

test("only tests put another table in: no other code of the program calls usePricingTable", () => {
  const found: string[] = [];
  const visit = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) visit(path);
      else if (readFileSync(path, "utf8").includes("usePricingTable")) found.push(path);
    }
  };
  visit("src");
  assert.deepEqual(found, ["src/pricing/cost.ts"]);
  assert.equal(pricingTable().models["claude-opus-5-5"]?.length, 1);
});
