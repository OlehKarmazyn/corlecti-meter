import assert from "node:assert/strict";
import { test } from "node:test";
import type { PeriodObject } from "../../src/contract/period.js";
import { buildStatus } from "../../src/contract/status.js";
import { period } from "../sinks/fixtures.js";
import { loadSchema, validate } from "./validate.js";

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

const target = { name: "default", mapUrl: null, lastPublishAt: null, projects: [] };

test("lastRun in the schema validates, a file without it still validates", () => {
  const schema = loadSchema("status");
  const targetSchema = (
    (schema.properties as Record<string, { items: Record<string, unknown> }>).targets as {
      items: { required: string[]; properties: Record<string, { type: string[] }> };
    }
  ).items;
  assert.deepEqual(targetSchema.properties.lastRun?.type, ["object", "null"]);
  assert.equal(targetSchema.required.includes("lastRun"), false);
  for (const outcome of ["ok", "refused", "failed"] as const) {
    const withRun = buildStatus({
      ...inputs,
      targets: [{ ...target, lastRun: { at: "2026-10-09T11:00:00.000Z", outcome } }],
    });
    assert.deepEqual(validate(schema, withRun), [], outcome);
  }
  const never = buildStatus({ ...inputs, targets: [{ ...target, lastRun: null }] });
  assert.deepEqual(validate(schema, never), []);
  const older = buildStatus({ ...inputs, targets: [target] });
  assert.equal("lastRun" in (older.targets?.[0] ?? {}), false);
  assert.deepEqual(validate(schema, older), []);
});

test("lastRun with an outcome the menu does not know, or without its time, is invalid", () => {
  const schema = loadSchema("status");
  const unknownOutcome = buildStatus({
    ...inputs,
    targets: [{ ...target, lastRun: { at: "2026-10-09T11:00:00.000Z", outcome: "maybe" as "ok" } }],
  });
  assert.ok(
    validate(schema, unknownOutcome).some((error) => /"maybe" is not one of/.test(error)),
    validate(schema, unknownOutcome).join("; "),
  );
  const noTime = buildStatus({
    ...inputs,
    targets: [{ ...target, lastRun: { outcome: "ok" } as unknown as { at: string; outcome: "ok" } }],
  });
  assert.ok(
    validate(schema, noTime).some((error) => /missing required "at"/.test(error)),
    validate(schema, noTime).join("; "),
  );
});
