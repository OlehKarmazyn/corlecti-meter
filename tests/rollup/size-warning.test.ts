import assert from "node:assert/strict";
import { test } from "node:test";
import { rollup } from "../../src/rollup/rollup.js";

// The size of a map block is measured once, by the publish guard, on the rendered body (`MAX_BLOCK_BYTES`). The period
// object is not a block: a month of 400 rows is over 64 KB as JSON yet renders to a body the map accepts, so the rollup
// says nothing about size.
test("a period object over 64 KB of JSON carries no size warning: only the publish guard measures a block", () => {
  const rows = Array.from({ length: 400 }, (_, i) => ({
    sessionId: `s${i}`,
    day: "2026-10-05",
    projectRoot: `/work/project-with-a-long-name-${i}`,
    model: "claude-opus-5-5",
    at: "",
    requests: 1,
    input: 1,
    output: 1,
    cacheRead: 1,
    cacheW5m: 1,
    cacheW1h: 0,
    costUsd: 0.01,
    costBasis: "cc_allocated" as const,
    unpricedTokens: 0,
  }));
  const result = rollup(
    {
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
    },
    { kind: "month", period: "2026-10", tz: "UTC", host: "mbp", aliases: {}, groups: {} },
    { now: "2026-10-09T12:00:00.000Z" },
  );
  assert.ok(Buffer.byteLength(JSON.stringify(result)) > 65_536, "the object itself is over 64 KB");
  const warnings = result.warnings ?? [];
  assert.ok(!warnings.some((w) => /bytes|64 KB/.test(w)), warnings.join(" | "));
});
