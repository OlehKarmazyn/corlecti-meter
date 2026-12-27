import assert from "node:assert/strict";
import { test } from "node:test";
import type { PeriodObject } from "../../src/contract/period.js";
import type { AllocatedRow } from "../../src/pricing/allocate.js";
import { canonicalJson } from "../../src/rollup/hash.js";
import { type RollupInputs, rollup } from "../../src/rollup/rollup.js";
import { loadSchema, validate } from "../contract/validate.js";

const NOW = "2026-10-09T12:00:00.000Z";

function row(fields: Partial<AllocatedRow>): AllocatedRow {
  return {
    sessionId: "s1",
    day: "2026-10-09",
    projectRoot: "/work/app",
    model: "claude-opus-5-5",
    at: "",
    requests: 1,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheW5m: 0,
    cacheW1h: 0,
    costUsd: 0,
    costBasis: "cc_allocated",
    unpricedTokens: 0,
    ...fields,
  };
}

function inputs(rows: AllocatedRow[]): RollupInputs {
  return {
    rows,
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
}

function dayOf(rows: AllocatedRow[], date: string, extra: Record<string, unknown> = {}): PeriodObject {
  const dims = {
    kind: "day",
    period: date,
    tz: "UTC",
    host: "mbp",
    aliases: {},
    groups: {},
    ...extra,
  } as const;
  return rollup(inputs(rows), dims as typeof dims, { now: NOW });
}

/** Twelve distinct project x model entries on one day, 0.101 dollars each. */
function twelve(day: string): AllocatedRow[] {
  return Array.from({ length: 12 }, (_, i) =>
    row({ sessionId: `s${i}`, day, projectRoot: `/w/p${i}`, costUsd: 0.101 }),
  );
}

test("tableDays off: the day keeps its top 10 plus other and no row carries a cost_basis", () => {
  const result = dayOf(twelve("2026-10-09"), "2026-10-09");
  const rows = result.days[0]?.rows ?? [];
  assert.equal(rows.length, 11);
  assert.equal(rows[10]?.project, "other");
  assert.ok(rows.every((r) => !("cost_basis" in r)));
});

test("tableDays on: a day of 12 entries has 12 rows, no other, each with a basis, summing to the day in cents", () => {
  const result = dayOf(twelve("2026-10-09"), "2026-10-09", { tableDays: true });
  const day = result.days[0];
  const rows = day?.rows ?? [];
  assert.equal(rows.length, 12);
  assert.ok(rows.every((r) => r.project !== "other" && r.cost_basis === "cc_allocated"));
  const cents = rows.reduce((a, r) => a + Math.round((r.cost_usd ?? 0) * 100), 0);
  assert.equal(cents, Math.round((day?.cost_usd ?? 0) * 100));
  assert.equal(cents, 121);
});

test("tableDays on: an entry with rows of two bases is mixed, an unpriced entry has a null cost", () => {
  const result = dayOf(
    [
      row({ sessionId: "a", costUsd: 1, costBasis: "logged" }),
      row({ sessionId: "b", costUsd: 2, costBasis: "cc_allocated" }),
      row({ sessionId: "c", model: "mystery-1", costUsd: 0, unpricedTokens: 50, costBasis: "logged" }),
    ],
    "2026-10-09",
    { tableDays: true },
  );
  const rows = result.days[0]?.rows ?? [];
  assert.equal(rows.find((r) => r.model === "claude-opus-5-5")?.cost_basis, "mixed");
  const unpriced = rows.find((r) => r.model === "mystery-1");
  assert.equal(unpriced?.cost_usd, null);
  assert.equal(unpriced?.cost_basis, "logged");
});

test("tableDays on: the object still validates against the period@1 schema", () => {
  const result = dayOf(twelve("2026-10-09"), "2026-10-09", { tableDays: true });
  assert.deepEqual(validate(loadSchema("period"), result as never), []);
});

test("tableDays only adds the row field: everything else of the object is byte-identical", () => {
  const off = dayOf(twelve("2026-10-09").slice(0, 10), "2026-10-09");
  const on = dayOf(twelve("2026-10-09").slice(0, 10), "2026-10-09", { tableDays: true });
  for (const r of on.days[0]?.rows ?? []) delete (r as { cost_basis?: string }).cost_basis;
  assert.equal(canonicalJson(on), canonicalJson(off));
});

test("a day object's cells do not change when a later day is added to the store", () => {
  const early = twelve("2026-10-08");
  const later = [...early, ...twelve("2026-10-09").map((r) => ({ ...r, costUsd: 3.337 }))];
  const alone = dayOf(early, "2026-10-08", { tableDays: true });
  const together = dayOf(later, "2026-10-08", { tableDays: true });
  assert.deepEqual(together.days, alone.days);
});

test("60 dates roll over one inputs object, each day equal to the day built alone", () => {
  const dates = Array.from({ length: 60 }, (_, i) =>
    new Date(Date.UTC(2026, 7, 1 + i)).toISOString().slice(0, 10),
  );
  const all = dates.flatMap((date) =>
    twelve(date)
      .slice(0, 9)
      .map((r) => ({ ...r, sessionId: `${date}${r.sessionId}` })),
  );
  const shared = inputs(all);
  const started = performance.now();
  const days = dates.map((date) => {
    const dims = {
      kind: "day",
      period: date,
      tz: "UTC",
      host: "mbp",
      aliases: {},
      groups: {},
      tableDays: true,
    } as const;
    return rollup(shared, dims, { now: NOW });
  });
  const ms = performance.now() - started;
  console.log(`table-days: 60 dates over one inputs object in ${ms.toFixed(0)} ms`);
  assert.equal(days.length, 60);
  assert.ok(days.every((d) => d.days[0]?.rows.length === 9));
  const alone = dayOf(
    all.filter((r) => r.day === dates[30]),
    dates[30] as string,
    { tableDays: true },
  );
  assert.deepEqual(days[30]?.days, alone.days);
});
