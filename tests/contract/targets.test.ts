import assert from "node:assert/strict";
import { test } from "node:test";
import type { PeriodObject } from "../../src/contract/period.js";
import { buildStatus } from "../../src/contract/status.js";
import { day, period } from "../sinks/fixtures.js";
import { loadSchema, validate } from "./validate.js";

// `by_hour` and `days[].rows` are two independent parts a publisher may leave out, each named in `omitted`.

function days(withByHour: boolean, withRows: boolean): unknown[] {
  return [day("2026-10-01"), day("2026-10-02")].map(({ by_hour, rows, ...rest }) => ({
    ...rest,
    ...(withByHour ? { by_hour } : {}),
    ...(withRows ? { rows } : {}),
  }));
}

function record(withByHour: boolean, withRows: boolean, omitted: string[] | null): unknown {
  return {
    ...(period() as unknown as Record<string, unknown>),
    days: days(withByHour, withRows),
    ...(omitted === null ? {} : { omitted }),
  };
}

test("schema: by_hour may be absent only when omitted names days[].by_hour", () => {
  assert.deepEqual(validate(loadSchema("period"), record(false, true, ["days[].by_hour"])), []);
  const bare = validate(loadSchema("period"), record(false, true, null));
  assert.ok(
    bare.some((e) => /missing required "by_hour"/.test(e)),
    bare.join("; "),
  );
  const wrongPath = validate(loadSchema("period"), record(false, true, ["days[].rows"]));
  assert.ok(
    wrongPath.some((e) => /missing required "by_hour"/.test(e)),
    wrongPath.join("; "),
  );
});

test("schema: both omitted paths validate together", () => {
  const both = ["days[].by_hour", "days[].rows"];
  assert.deepEqual(validate(loadSchema("period"), record(false, false, both)), []);
  assert.deepEqual(validate(loadSchema("period"), record(true, true, null)), []);
  assert.deepEqual(validate(loadSchema("period"), record(true, false, ["days[].rows"])), []);
  assert.deepEqual(validate(loadSchema("period"), record(false, true, ["days[].by_hour"])), []);
  // naming only one of the two does not excuse the other
  const rowsMissing = validate(loadSchema("period"), record(false, false, ["days[].by_hour"]));
  assert.ok(
    rowsMissing.some((e) => /missing required "rows"/.test(e)),
    rowsMissing.join("; "),
  );
  const byHourMissing = validate(loadSchema("period"), record(false, false, ["days[].rows"]));
  assert.ok(
    byHourMissing.some((e) => /missing required "by_hour"/.test(e)),
    byHourMissing.join("; "),
  );
});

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

test("status: targets[] validates and is optional", () => {
  const targets = [
    {
      name: "default",
      mapUrl: "https://map.corlecti.com/board/brd_a",
      lastPublishAt: "2026-10-09T11:00:00.000Z",
      projects: [
        { name: "app", cost30: 4.25, on: true },
        { name: "legacy", cost30: null, on: false },
      ],
    },
    { name: "public", mapUrl: null, lastPublishAt: null, projects: [] },
  ];
  const withTargets = buildStatus({ ...inputs, targets });
  assert.deepEqual(withTargets.targets, targets);
  assert.deepEqual(validate(loadSchema("status"), withTargets), []);
  const without = buildStatus(inputs);
  assert.equal("targets" in without, false);
  assert.deepEqual(validate(loadSchema("status"), without), []);
  const broken = { ...withTargets, targets: [{ name: "default", mapUrl: null, lastPublishAt: null }] };
  assert.ok(validate(loadSchema("status"), broken).length > 0);
  const wrongType = {
    ...withTargets,
    targets: [
      { name: "x", mapUrl: null, lastPublishAt: null, projects: [{ name: "a", cost30: "1", on: true }] },
    ],
  };
  assert.ok(validate(loadSchema("status"), wrongType).length > 0);
});
