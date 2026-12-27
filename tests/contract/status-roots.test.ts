import assert from "node:assert/strict";
import { test } from "node:test";
import type { PeriodObject } from "../../src/contract/period.js";
import { buildStatus } from "../../src/contract/status.js";
import { period } from "../sinks/fixtures.js";
import { loadSchema, validate } from "./validate.js";

// A project of `targets[]` carries `roots` (a number) only when more than one project root has its display name.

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

const withProject = (project: unknown): unknown =>
  buildStatus({
    ...inputs,
    targets: [{ name: "default", mapUrl: null, lastPublishAt: null, projects: [project as never] }],
  });

test("status: a project of targets[] may carry roots as a number, and is valid without it", () => {
  assert.deepEqual(
    validate(loadSchema("status"), withProject({ name: "site", cost30: 2, on: true, roots: 2 })),
    [],
  );
  assert.deepEqual(validate(loadSchema("status"), withProject({ name: "site", cost30: 2, on: true })), []);
});

test("status: roots that is not a number is refused", () => {
  const errors = validate(
    loadSchema("status"),
    withProject({ name: "site", cost30: 2, on: true, roots: "2" }),
  );
  assert.ok(errors.length > 0, "a string roots validated");
});
