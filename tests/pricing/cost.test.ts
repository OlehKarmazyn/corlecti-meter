import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { costLogged, priceOf, pricingTable, tableAsWritten } from "../../src/pricing/cost.js";
import { normaliseModel } from "../../src/sources/claude-code/model.js";

const none = { at: "", input: 0, output: 0, cacheRead: 0, cacheW5m: 0, cacheW1h: 0 };

test("costLogged: 1M cache_read of claude-opus-5-5 costs 0.20", () => {
  const result = costLogged({ ...none, model: "claude-opus-5-5", cacheRead: 1_000_000 });
  assert.equal(result.costUsd, 0.2);
  assert.equal(result.unpricedTokens, 0);
  assert.deepEqual(result.warnings, []);
});

test("claude-haiku-5-5 is priced: $0.10 in, $0.50 out, reads 0.1x, 5m writes 1.25x, 1h writes 2x (prompts up to 100K)", () => {
  assert.equal(costLogged({ ...none, model: "claude-haiku-5-5", input: 1_000_000 }).costUsd, 0.1);
  assert.equal(costLogged({ ...none, model: "claude-haiku-5-5", output: 1_000_000 }).costUsd, 0.5);
  assert.equal(costLogged({ ...none, model: "claude-haiku-5-5", cacheRead: 1_000_000 }).costUsd, 0.01);
  assert.equal(costLogged({ ...none, model: "claude-haiku-5-5", cacheW5m: 1_000_000 }).costUsd, 0.125);
  assert.equal(costLogged({ ...none, model: "claude-haiku-5-5", cacheW1h: 1_000_000 }).costUsd, 0.2);
  assert.equal(costLogged({ ...none, model: "claude-haiku-5-5", input: 1_000_000 }).unpricedTokens, 0);
});

test("costLogged: input and output tokens use their own columns", () => {
  const input = costLogged({ ...none, model: "claude-opus-5-5", input: 1_000_000 });
  const output = costLogged({ ...none, model: "claude-opus-5-5", output: 1_000_000 });
  assert.equal(input.costUsd, 4);
  assert.equal(output.costUsd, 20);
});

test("costLogged: 5m writes cost input x 1.25 and 1h writes cost input x 2.0, so they differ", () => {
  const w5m = costLogged({ ...none, model: "claude-opus-5-5", cacheW5m: 1_000_000 });
  const w1h = costLogged({ ...none, model: "claude-opus-5-5", cacheW1h: 1_000_000 });
  assert.equal(w5m.costUsd, 5);
  assert.equal(w1h.costUsd, 8);
});

test("costLogged: columns add up for one row", () => {
  const result = costLogged({
    at: "",
    model: "claude-sonnet-5-5",
    input: 500_000,
    output: 100_000,
    cacheRead: 2_000_000,
    cacheW5m: 400_000,
    cacheW1h: 250_000,
  });
  // 0.5*2 + 0.1*10 + 2*0.1 + 0.4*2.5 + 0.25*4
  assert.ok(Math.abs(result.costUsd - 4.2) < 1e-12);
});

test("costLogged: claude-fable-5-2 is $8 in, $40 out, $0.20 cache read, $10 / $16 cache writes per million", () => {
  const result = costLogged({
    at: "",
    model: "claude-fable-5-2",
    input: 1_000_000,
    output: 1_000_000,
    cacheRead: 1_000_000,
    cacheW5m: 1_000_000,
    cacheW1h: 1_000_000,
  });
  assert.ok(Math.abs(result.costUsd - 74.2) < 1e-9);
  assert.equal(result.unpricedTokens, 0);
});

test("costLogged: claude-opus-5-6 is $4 in, $20 out, $0.20 cache read, $5 / $8 cache writes per million", () => {
  assert.equal(costLogged({ ...none, model: "claude-opus-5-6", input: 1_000_000 }).costUsd, 4);
  assert.equal(costLogged({ ...none, model: "claude-opus-5-6", output: 1_000_000 }).costUsd, 20);
  assert.equal(costLogged({ ...none, model: "claude-opus-5-6", cacheRead: 1_000_000 }).costUsd, 0.2);
  assert.equal(costLogged({ ...none, model: "claude-opus-5-6", cacheW5m: 1_000_000 }).costUsd, 5);
  assert.equal(costLogged({ ...none, model: "claude-opus-5-6", cacheW1h: 1_000_000 }).costUsd, 8);
});

test("costLogged: claude-sonnet-5-6 is $2 in, $10 out, $0.10 cache read, $2.50 / $4 cache writes per million", () => {
  assert.equal(costLogged({ ...none, model: "claude-sonnet-5-6", input: 1_000_000 }).costUsd, 2);
  assert.equal(costLogged({ ...none, model: "claude-sonnet-5-6", output: 1_000_000 }).costUsd, 10);
  assert.equal(costLogged({ ...none, model: "claude-sonnet-5-6", cacheRead: 1_000_000 }).costUsd, 0.1);
  assert.equal(costLogged({ ...none, model: "claude-sonnet-5-6", cacheW5m: 1_000_000 }).costUsd, 2.5);
  assert.equal(costLogged({ ...none, model: "claude-sonnet-5-6", cacheW1h: 1_000_000 }).costUsd, 4);
});

test("unknown model: cost 0, every token unpriced, one warning naming the model", () => {
  const result = costLogged({
    at: "",
    model: "claude-mystery-9",
    input: 10,
    output: 20,
    cacheRead: 30,
    cacheW5m: 40,
    cacheW1h: 50,
  });
  assert.equal(result.costUsd, 0);
  assert.equal(result.unpricedTokens, 150);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0] ?? "", /claude-mystery-9/);
});

test("alias opus[1m] is unpriced after normalising", () => {
  const model = normaliseModel("opus[1m]");
  assert.equal(model, "opus");
  const result = costLogged({ ...none, model, input: 7, output: 3 });
  assert.equal(result.costUsd, 0);
  assert.equal(result.unpricedTokens, 10);
  assert.equal(result.warnings.length, 1);
});

test("a priced row beside an unpriced one is unaffected", () => {
  const priced = costLogged({ ...none, model: "claude-haiku-4-5", input: 1_000_000 });
  costLogged({ ...none, model: "sonnet", input: 1_000_000 });
  assert.equal(priced.costUsd, 1);
  assert.equal(priced.unpricedTokens, 0);
  assert.deepEqual(priced.warnings, []);
});

test("a model id that is an Object.prototype key is unpriced, not a crash", () => {
  assert.equal(priceOf("__proto__", ""), null);
  assert.equal(priceOf("constructor", ""), null);
});

test("priceOf with a version that is not the embedded one throws", () => {
  assert.throws(() => priceOf("claude-opus-5-5", "", "1999-01-01"), /1999-01-01/);
});

test("the embedded table equals pricing/anthropic.json", () => {
  const json = JSON.parse(readFileSync("pricing/anthropic.json", "utf8"));
  const table = pricingTable();
  assert.equal(table.version, json.version);
  assert.equal(table.source, "Claude API pricing page (checked 2026-12-21)");
  assert.deepEqual(tableAsWritten(table).models, json.models);
});

test("cache write prices are input x 1.25 and x 2.0 for every model in the table", () => {
  for (const [model, prices] of Object.entries(pricingTable().models)) {
    for (const price of prices) {
      assert.ok(Math.abs(price.cacheW5m - price.input * 1.25) < 1e-12, `${model} cacheW5m`);
      assert.ok(Math.abs(price.cacheW1h - price.input * 2) < 1e-12, `${model} cacheW1h`);
    }
  }
});

test("every verified model id resolves via priceOf(normaliseModel(id))", () => {
  const ids = [
    "claude-opus-5-6",
    "claude-sonnet-5-6",
    "claude-opus-5-6[1m]",
    "claude-opus-4-1-20250805",
    "claude-sonnet-4-20250514",
    "claude-opus-5-5",
    "claude-opus-5",
    "claude-opus-4-8",
    "claude-sonnet-5-5",
    "claude-sonnet-5",
    "claude-fable-5-2",
    "claude-fable-5-1",
    "claude-haiku-4-5",
    "claude-opus-5-5[1m]",
    "claude-haiku-4-5-20251001",
  ];
  for (const id of ids) assert.notEqual(priceOf(normaliseModel(id), ""), null, id);
});

test("the aliases sonnet, opus and fable have no price", () => {
  for (const alias of ["sonnet", "opus", "fable"]) assert.equal(priceOf(alias, ""), null, alias);
});
