import assert from "node:assert/strict";
import { test } from "node:test";
import type { PeriodObject } from "../../src/contract/period.js";
import { restrictProjects } from "../../src/sinks/corlecti-map/layout.js";
import { day, period, row } from "./fixtures.js";

const UNPRICED = 'unpriced model "mystery-model-9": 2000020 tokens carry no logged cost';
const OMITTED = "per-day rows (10) are omitted: the record is over 48 KB";

test("a hidden project named e does not take the unpriced and omitted warnings with it", () => {
  const object = period({
    rows: [row({ project: "e" }), row({ project: "site" })],
    days: [day("2026-10-01", [row({ project: "e" }), row({ project: "site" })])],
    warnings: [UNPRICED, OMITTED, 'display name "e" is shared by 2 projects; their usage is summed'],
  });
  const kept = restrictProjects(object, ["site"]) as PeriodObject;
  assert.deepEqual(kept.warnings, [UNPRICED, OMITTED]);
});

test("a warning about a visible project is kept when a hidden name is only a prefix of it", () => {
  const object = period({
    rows: [row({ project: "secret" }), row({ project: "secret-two" })],
    days: [day("2026-10-01", [row({ project: "secret" }), row({ project: "secret-two" })])],
    warnings: [
      'display name "secret" is shared by 2 projects; their usage is summed',
      'display name "secret-two" is shared by 2 projects; their usage is summed',
    ],
  });
  const kept = restrictProjects(object, ["secret-two"]) as PeriodObject;
  assert.deepEqual(kept.warnings, [
    'display name "secret-two" is shared by 2 projects; their usage is summed',
  ]);
});

test("a warning that names a hidden project as a whole name is still dropped", () => {
  const object = period({
    rows: [row({ project: "secret-one" }), row({ project: "site" })],
    days: [day("2026-10-01", [row({ project: "secret-one" }), row({ project: "site" })])],
    warnings: ['display name "secret-one" is shared by 2 projects; their usage is summed'],
  });
  const kept = restrictProjects(object, ["site"]) as PeriodObject;
  assert.equal(kept.warnings, undefined);
  assert.ok(!JSON.stringify(kept).includes("secret-one"));
});
