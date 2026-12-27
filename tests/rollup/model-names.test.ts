import assert from "node:assert/strict";
import { test } from "node:test";
import type { AllocatedRow } from "../../src/pricing/allocate.js";
import { publishedModel } from "../../src/rollup/names.js";
import { type RollupInputs, rollup } from "../../src/rollup/rollup.js";

test("an ordinary model id is published as it is, dots, brackets-free suffixes and unknown ids included", () => {
  assert.equal(publishedModel("claude-opus-5"), "claude-opus-5");
  assert.equal(publishedModel("us.anthropic.claude-sonnet-4"), "us.anthropic.claude-sonnet-4");
  assert.equal(publishedModel("mystery-model-9"), "mystery-model-9");
  assert.equal(publishedModel("other"), "other");
  assert.equal(publishedModel("unplaced"), "unplaced");
});

test("a model id that looks like a path is published as unknown-model: a slash, a backslash, a leading tilde or dot", () => {
  assert.equal(publishedModel("/Users/you/models/X.gguf"), "unknown-model");
  assert.equal(publishedModel("models/x"), "unknown-model");
  assert.equal(publishedModel("C:\\models\\x.gguf"), "unknown-model");
  assert.equal(publishedModel("~root"), "unknown-model");
  assert.equal(publishedModel(".hidden-model"), "unknown-model");
  assert.equal(publishedModel(".."), "unknown-model");
});

test("a model id with a control character or a line separator is published as unknown-model", () => {
  assert.equal(publishedModel("good\nname"), "unknown-model");
  assert.equal(publishedModel("good\u0000name"), "unknown-model");
  assert.equal(publishedModel("good\u007fname"), "unknown-model");
  assert.equal(publishedModel("good\u0085name"), "unknown-model");
  assert.equal(publishedModel(`good${String.fromCharCode(0x2028)}name`), "unknown-model");
});

function row(model: string, unpricedTokens: number, requests: number): AllocatedRow {
  return {
    sessionId: "s1",
    day: "2026-10-09",
    projectRoot: "/work/app",
    model,
    at: "",
    requests,
    input: unpricedTokens,
    output: 0,
    cacheRead: 0,
    cacheW5m: 0,
    cacheW1h: 0,
    costUsd: 0,
    costBasis: "cc_allocated",
    unpricedTokens,
  };
}

const inputs: RollupInputs = {
  rows: [row("/Users/you/models/X.gguf", 600, 2), row("C:\\models\\y.gguf", 400, 1)],
  requestMinutes: [],
  promptMinutes: [],
  rateLimitHits: [],
  projectCwds: [],
  calibration: {
    overall: null,
    window: { from: "2026-09-10T00:00:00.000Z", to: "2026-10-10T00:00:00.000Z" },
    byModel: {},
  },
  pricingVersion: "2026-10-08",
  firstDay: "2025-01-01",
};

test("the rollup publishes such ids as one unknown-model row, still unpriced, in rows, day rows and warnings", () => {
  const result = rollup(
    inputs,
    { kind: "month", period: "2026-10", tz: "UTC", host: "mbp", aliases: {}, groups: {} },
    { now: "2026-10-09T12:00:00.000Z" },
  );
  assert.deepEqual(
    result.rows.map((r) => [r.model, r.requests, r.unpriced_tokens, r.cost_usd]),
    [["unknown-model", 3, 1000, null]],
  );
  assert.deepEqual(
    result.days[0]?.rows.map((r) => [r.model, r.requests, r.unpriced_tokens]),
    [["unknown-model", 3, 1000]],
  );
  assert.equal(result.totals.unpriced_tokens, 1000);
  assert.deepEqual(result.warnings, ['unpriced model "unknown-model": 1000 tokens carry no logged cost']);
  assert.ok(!JSON.stringify(result).includes("gguf"));
});
