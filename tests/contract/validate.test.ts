import assert from "node:assert/strict";
import { test } from "node:test";
import { loadSchema, unsupportedKeywords, validate } from "./validate.js";

test("validator: type, required, enum, const, items and additionalProperties are enforced", () => {
  const schema = {
    type: "object",
    required: ["a"],
    properties: {
      a: { type: "integer" },
      b: { enum: ["x", "y"] },
      c: { const: 1 },
      d: { type: "array", items: { type: "string" }, minItems: 1 },
      e: { type: "object", additionalProperties: { type: "number" } },
      f: { type: ["string", "null"] },
    },
  };
  assert.deepEqual(validate(schema, { a: 1, b: "x", c: 1, d: ["s"], e: { k: 1.5 }, f: null }), []);
  assert.equal(validate(schema, {}).length, 1);
  assert.equal(validate(schema, { a: 1.5 }).length, 1);
  assert.equal(validate(schema, { a: 1, b: "z" }).length, 1);
  assert.equal(validate(schema, { a: 1, c: 2 }).length, 1);
  assert.equal(validate(schema, { a: 1, d: [] }).length, 1);
  assert.equal(validate(schema, { a: 1, d: [1] }).length, 1);
  assert.equal(validate(schema, { a: 1, e: { k: "no" } }).length, 1);
  assert.equal(validate(schema, { a: 1, f: 3 }).length, 1);
});

test("validator refuses a schema keyword it does not implement", () => {
  const errors = validate({ type: "object", oneOf: [] }, {});
  assert.equal(errors.length, 1);
  assert.match(errors[0] as string, /unsupported keyword "oneOf"/);
});

test("validator: a null value skips the object keywords of a nullable object", () => {
  const schema = { type: ["object", "null"], required: ["x"], properties: { x: { type: "integer" } } };
  assert.deepEqual(validate(schema, null), []);
  assert.equal(validate(schema, {}).length, 1);
});

test("both contract schemas use only the keywords the validator implements", () => {
  for (const name of ["period", "status"] as const)
    assert.deepEqual(unsupportedKeywords(loadSchema(name)), []);
});

test("unsupportedKeywords finds a keyword nested in properties", () => {
  assert.deepEqual(unsupportedKeywords({ properties: { a: { type: "object", pattern: "x" } } }), [
    "$.properties.a.pattern",
  ]);
});

test("the status schema accepts a minimal status and rejects a missing key", () => {
  const schema = loadSchema("status");
  const status = {
    schema: "corlecti-meter/status@1",
    generatedAt: "2026-10-09T12:00:00.000Z",
    today: { cost_usd: 0, requests: 0, prompts: 0 },
    last7: { cost_usd: 1.5, requests: 3, prompts: 1 },
    last30: { cost_usd: 1.5, requests: 3, prompts: 1 },
    lastIngestAt: null,
    lastPublishAt: null,
    rateLimit: null,
    valueMultiple: null,
    mapUrl: null,
    warnings: [],
  };
  assert.deepEqual(validate(schema, status), []);
  const { mapUrl: _removed, ...incomplete } = status;
  assert.equal(validate(schema, incomplete).length, 1);
  assert.equal(validate(schema, { ...status, rateLimit: { hits: 1 } }).length, 2);
});

test("the status schema accepts a window with tokens and a window without (a file of an older build), and rejects bad tokens", () => {
  const schema = loadSchema("status");
  const tokens = { input: 1, output: 2, cache_read: 3, cache_write: 4 };
  const status = {
    schema: "corlecti-meter/status@1",
    generatedAt: "2026-10-09T12:00:00.000Z",
    today: { cost_usd: 0, requests: 0, prompts: 0, tokens },
    last7: { cost_usd: 1.5, requests: 3, prompts: 1, tokens },
    last30: { cost_usd: 1.5, requests: 3, prompts: 1 },
    lastIngestAt: null,
    lastPublishAt: null,
    rateLimit: null,
    valueMultiple: null,
    mapUrl: null,
    warnings: [],
  };
  assert.deepEqual(validate(schema, status), []);
  const withBadOutput = { ...status, today: { ...status.today, tokens: { ...tokens, output: 1.5 } } };
  assert.equal(validate(schema, withBadOutput).length, 1);
  const withoutOutput = {
    ...status,
    today: { ...status.today, tokens: { input: 1, cache_read: 3, cache_write: 4 } },
  };
  assert.equal(validate(schema, withoutOutput).length, 1);
});

test("the period schema rejects a by_hour of 23 entries and a project that is not a string", () => {
  const schema = loadSchema("period");
  const day = { date: "2026-10-09", by_hour: new Array(23).fill(0) };
  const base = {
    schema: "corlecti-meter/period@1",
    period: "2026-10-09",
    kind: "day",
    tz: "UTC",
    days: [day],
    generated_at: "2026-10-09T12:00:00.000Z",
  };
  assert.ok(validate(schema, base).some((e) => e.includes("fewer than 24")));
  const badRow = { ...base, days: [], rows: [{ project: 7 }] };
  assert.ok(validate(schema, badRow).length > 1);
});

test("validator: if/then/else applies the branch the condition selects; a false property schema forbids the key", () => {
  // parsed from text: biome forbids a literal `then` key
  const schema = JSON.parse(`{
    "type": "object",
    "if": { "required": ["kind"], "properties": { "kind": { "const": "a" } } },
    "then": { "properties": { "x": false } },
    "else": { "required": ["y"] }
  }`);
  assert.deepEqual(validate(schema, { kind: "a" }), []);
  assert.equal(validate(schema, { kind: "a", x: 1 }).length, 1);
  assert.deepEqual(validate(schema, { kind: "b", y: 1 }), []);
  assert.equal(validate(schema, { kind: "b" }).length, 1);
  assert.equal(validate(schema, {}).length, 1);
});

test("the period schema rejects a usage object without totals, rows and the other required parts", () => {
  const minimal = {
    schema: "corlecti-meter/period@1",
    period: "2026-10",
    kind: "month",
    tz: "UTC",
    days: [],
    generated_at: "x",
  };
  const errors = validate(loadSchema("period"), minimal);
  for (const name of [
    "sources",
    "totals",
    "rows",
    "non_additive",
    "pricing_version",
    "calibration",
    "rate_limits",
    "trend",
  ]) {
    assert.ok(
      errors.some((e) => e.includes(`"${name}"`)),
      `${name}: ${errors.join("; ")}`,
    );
  }
});

test("the period schema rejects a usage day without by_hour and rows", () => {
  const day = { date: "2026-10-01" };
  const errors = validate(loadSchema("period"), {
    schema: "corlecti-meter/period@1",
    period: "2026-10",
    kind: "month",
    tz: "UTC",
    days: [day],
    generated_at: "x",
  });
  assert.ok(errors.some((e) => e.includes('"by_hour"')));
  assert.ok(errors.some((e) => e.includes('"rows"')));
});

test("the period schema accepts an activity object and rejects one that carries totals or rows", () => {
  const activity = {
    schema: "corlecti-meter/period@1",
    period: "2026-03",
    kind: "activity",
    tz: "UTC",
    days: [{ date: "2026-03-05", prompts: 3, requests: 5 }],
    generated_at: "2026-10-09T12:00:00.000Z",
  };
  assert.deepEqual(validate(loadSchema("period"), activity), []);
  assert.ok(validate(loadSchema("period"), { ...activity, totals: {} }).length > 0);
  assert.ok(validate(loadSchema("period"), { ...activity, rows: [] }).length > 0);
  assert.ok(validate(loadSchema("period"), { ...activity, days: [{ date: "2026-03-05" }] }).length > 0);
});
