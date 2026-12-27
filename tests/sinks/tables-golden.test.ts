import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { goldenCollection, goldenPlans, serialize } from "./tables-golden-fixture.js";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(`tests/fixtures/tables-golden/${name}.json`, "utf8"));

test("golden: collectTables output", () => {
  assert.deepEqual(JSON.parse(serialize(goldenCollection())), fixture("collect"));
});

test("golden: planSlot output", () => {
  assert.deepEqual(JSON.parse(serialize(goldenPlans())), fixture("plan"));
});
