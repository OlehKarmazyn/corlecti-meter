import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

// The one generator of src/pricing/table.ts: a model is one price, or a list of prices with the time each later one holds from.

const SCRIPT = resolve("scripts/embed-pricing.mjs");

const price = { input: 4, output: 20, cacheRead: 0.2, cacheW5m: 5, cacheW1h: 8 };
const later = { from: "2027-01-01T00:00", input: 8, output: 40, cacheRead: 0.4, cacheW5m: 10, cacheW1h: 16 };

function embed(models: unknown): { code: number | null; err: string; table: string } {
  const dir = mkdtempSync(join(tmpdir(), "meter-embed-"));
  const from = join(dir, "prices.json");
  const to = join(dir, "table.ts");
  writeFileSync(from, JSON.stringify({ version: "2027-01-01", source: "a test", models }));
  const run = spawnSync(process.execPath, [SCRIPT, from, to], { encoding: "utf8" });
  return { code: run.status, err: run.stderr, table: run.status === 0 ? readFileSync(to, "utf8") : "" };
}

test("the committed table is what the script makes of pricing/anthropic.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-embed-"));
  const to = join(dir, "table.ts");
  const run = spawnSync(process.execPath, [SCRIPT, resolve("pricing/anthropic.json"), to], {
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(readFileSync(to, "utf8"), readFileSync(resolve("src/pricing/table.ts"), "utf8"));
});

test("a model with one price becomes a list of one that holds from the beginning", () => {
  const made = embed({ "claude-a": price });
  assert.equal(made.code, 0, made.err);
  assert.match(
    made.table,
    /"claude-a": \[\{ from: "", input: 4, output: 20, cacheRead: 0\.2, cacheW5m: 5, cacheW1h: 8 \}\],/,
  );
});

test("a model with a list of prices keeps them in order, each later one with its time", () => {
  const made = embed({ "claude-a": [price, later] });
  assert.equal(made.code, 0, made.err);
  assert.match(made.table, /\{ from: "", input: 4,[^}]*\},\n\s+\{ from: "2027-01-01T00:00", input: 8,/);
});

for (const [what, models] of [
  ["a list with no price", { a: [] }],
  ["a first price with a time", { a: [later] }],
  ["a later price with no time", { a: [price, price] }],
  ["a time off the quarter hour", { a: [price, { ...later, from: "2027-01-01T00:10" }] }],
  ["a time with seconds", { a: [price, { ...later, from: "2027-01-01T00:00:00" }] }],
  ["a time with a zone", { a: [price, { ...later, from: "2027-01-01T00:00Z" }] }],
  ["a date without a time", { a: [price, { ...later, from: "2027-01-01" }] }],
  ["a day that does not exist", { a: [price, { ...later, from: "2027-02-30T00:00" }] }],
  ["two prices from one time", { a: [price, later, later] }],
  ["times that go back", { a: [price, later, { ...later, from: "2026-01-01T00:00" }] }],
  ["a column that is missing", { a: [price, { from: "2027-01-01T00:00", input: 1 }] }],
  ["a negative price", { a: { ...price, input: -1 } }],
  ["a key that is no column", { a: { ...price, batch: 1 } }],
  ["a time on a single price", { a: { ...price, from: "2027-01-01T00:00" } }],
  ["a price that is no object", { a: 4 }],
] as const) {
  test(`the script refuses ${what}`, () => {
    const made = embed(models);
    assert.notEqual(made.code, 0, made.table);
    assert.match(made.err, /anthropic\.json|prices\.json/);
  });
}
