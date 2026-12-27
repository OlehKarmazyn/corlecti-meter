import assert from "node:assert/strict";
import { test } from "node:test";
import type { AllocatedRow } from "../../src/pricing/allocate.js";
import { sessionsStartedByDay } from "../../src/rollup/rollup.js";

const at = (sessionId: string, day: string): AllocatedRow => ({ sessionId, day }) as AllocatedRow;

test("a session spanning two days counts once, on its first day", () => {
  const started = sessionsStartedByDay({
    rows: [at("s1", "2026-12-02"), at("s1", "2026-12-01"), at("s1", "2026-12-03"), at("s2", "2026-12-02")],
  });
  assert.deepEqual([...started].sort(), [
    ["2026-12-01", 1],
    ["2026-12-02", 1],
  ]);
});

test("no rows, no sessions", () => {
  assert.equal(sessionsStartedByDay({ rows: [] }).size, 0);
});
