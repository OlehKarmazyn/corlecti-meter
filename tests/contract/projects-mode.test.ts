import assert from "node:assert/strict";
import { test } from "node:test";
import type { PeriodObject } from "../../src/contract/period.js";
import { buildStatus } from "../../src/contract/status.js";
import { period } from "../sinks/fixtures.js";
import { loadSchema, validate } from "./validate.js";

// `status.json.targets[].projectsMode` (additive): whether a target publishes "all" projects or a "list" of them,
// so the menu can tell a click that works (a list) from rows that cannot be clicked (all).

const inputs = {
  now: "2026-10-09T12:00:00.000Z",
  today: period() as PeriodObject,
  last7: period() as PeriodObject,
  last30: period() as PeriodObject,
  lastIngestAt: null,
  lastPublishAt: null,
  rateLimit: null,
  planPriceUsd: null,
  publish: { url: "https://map.corlecti.com/api/mcp", boardId: "brd_a" },
  warnings: [],
};

const target = (extra: Record<string, unknown>) => ({
  name: "default",
  mapUrl: null,
  lastPublishAt: null,
  projects: [{ name: "app", cost30: 4.25, on: true }],
  ...extra,
});

function status(targets: unknown[]): unknown {
  return { ...buildStatus(inputs), targets };
}

test("schema: projectsMode all and list validate", () => {
  assert.deepEqual(validate(loadSchema("status"), status([target({ projectsMode: "all" })])), []);
  assert.deepEqual(validate(loadSchema("status"), status([target({ projectsMode: "list" })])), []);
});

test("schema: any other projectsMode is refused", () => {
  for (const bad of ["some", "ALL", "", 1, null, true]) {
    assert.ok(
      validate(loadSchema("status"), status([target({ projectsMode: bad })])).length > 0,
      JSON.stringify(bad),
    );
  }
});

test("schema: a status file written before projectsMode existed still validates", () => {
  assert.deepEqual(validate(loadSchema("status"), status([target({})])), []);
});
