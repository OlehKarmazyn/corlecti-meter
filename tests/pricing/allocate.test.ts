import assert from "node:assert/strict";
import { test } from "node:test";
import { allocateSessionCost, type CostSession } from "../../src/pricing/allocate.js";
import type { SessionRow } from "../../src/store/pricing.js";

const none = { input: 0, output: 0, cacheRead: 0, cacheW5m: 0, cacheW1h: 0 };

function row(fields: Partial<SessionRow> & Pick<SessionRow, "model">): SessionRow {
  return { sessionId: "s1", day: "2026-10-01", projectRoot: "/p1", at: "", requests: 1, ...none, ...fields };
}

function session(fields: Partial<CostSession>): CostSession {
  return {
    sessionId: "s1",
    ccCostUsd: null,
    ccModelUsage: {},
    lastTs: "2026-10-01T12:00:00.000Z",
    projectRoot: "/p1",
    ...fields,
  };
}

function sum(costs: number[]): number {
  return costs.reduce((a, b) => a + b, 0);
}

test("allocation: three rows of two models reconcile to cost-state, split by logged weight inside each model", () => {
  const rows = [
    row({ model: "claude-opus-5-5", day: "2026-10-01", projectRoot: "/p1", input: 1_000_000 }), // logged 4
    row({ model: "claude-opus-5-5", day: "2026-10-02", projectRoot: "/p2", input: 500_000 }), // logged 2
    row({ model: "claude-haiku-4-5", day: "2026-10-01", projectRoot: "/p1", input: 1_000_000 }), // logged 1
  ];
  const { rows: out } = allocateSessionCost(
    session({
      ccCostUsd: 9,
      ccModelUsage: { "claude-opus-5-5": { costUSD: 6 }, "claude-haiku-4-5": { costUSD: 3 } },
    }),
    rows,
    { timezone: "UTC" },
  );
  assert.deepEqual(
    out.map((r) => r.costUsd),
    [4, 2, 3],
  );
  assert.ok(Math.abs(sum(out.map((r) => r.costUsd)) - 9) < 1e-9);
  assert.deepEqual(
    out.map((r) => r.costBasis),
    ["cc_allocated", "cc_allocated", "cc_allocated"],
  );
  assert.deepEqual(
    out.map((r) => [r.day, r.projectRoot]),
    [
      ["2026-10-01", "/p1"],
      ["2026-10-02", "/p2"],
      ["2026-10-01", "/p1"],
    ],
  );
});

test("allocation: an unpriced model's share stays on its own rows, split by tokens, with a warning", () => {
  const rows = [
    row({ model: "claude-opus-5-5", input: 1_000_000 }),
    row({ model: "sonnet", day: "2026-10-01", input: 300 }),
    row({ model: "sonnet", day: "2026-10-02", output: 100 }),
  ];
  const { rows: out, warnings } = allocateSessionCost(
    session({
      ccCostUsd: 13,
      ccModelUsage: { "claude-opus-5-5": { costUSD: 5 }, sonnet: { costUSD: 8 } },
    }),
    rows,
    { timezone: "UTC" },
  );
  assert.deepEqual(
    out.map((r) => r.costUsd),
    [5, 6, 2],
  );
  assert.deepEqual(
    out.map((r) => r.unpricedTokens),
    [0, 300, 100],
  );
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? "", /sonnet/);
});

test("allocation: a model key with no rows and a row with no key share the remainder by logged weight", () => {
  const rows = [
    row({ model: "claude-opus-5-5", input: 1_000_000 }), // logged 4
    row({ model: "claude-haiku-4-5", input: 1_000_000 }), // logged 1, no key
  ];
  const { rows: out } = allocateSessionCost(
    session({
      ccCostUsd: 10,
      ccModelUsage: { "claude-opus-5-5": { costUSD: 3 }, "claude-fable-5-1": { costUSD: 2 } },
    }),
    rows,
    { timezone: "UTC" },
  );
  // opus 3 by its key; remainder 10 - 3 = 7 over both rows 4:1 -> 5.6 and 1.4
  assert.ok(Math.abs((out[0]?.costUsd ?? 0) - 8.6) < 1e-9);
  assert.ok(Math.abs((out[1]?.costUsd ?? 0) - 1.4) < 1e-9);
  assert.ok(Math.abs(sum(out.map((r) => r.costUsd)) - 10) < 1e-9);
});

test("allocation: zero logged weight splits the session figure by request count", () => {
  const rows = [
    row({ model: "claude-opus-5-5", requests: 1 }),
    row({ model: "claude-opus-5-5", requests: 3 }),
  ];
  const { rows: out } = allocateSessionCost(session({ ccCostUsd: 8 }), rows, { timezone: "UTC" });
  assert.deepEqual(
    out.map((r) => r.costUsd),
    [2, 6],
  );
});

test("allocation: a cost-state session with zero rows gets one 'unplaced' row on the local day of lastTs", () => {
  const { rows } = allocateSessionCost(
    session({ ccCostUsd: 5, lastTs: "2026-10-02T23:30:00.000Z", projectRoot: "/p9" }),
    [],
    { timezone: "Europe/Kyiv" },
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.model, "unplaced");
  assert.equal(rows[0]?.day, "2026-10-03");
  assert.equal(rows[0]?.projectRoot, "/p9");
  assert.equal(rows[0]?.costUsd, 5);
  assert.equal(rows[0]?.costBasis, "cc_allocated");
  assert.equal(rows[0]?.requests, 0);
});

test("allocation: model costs above the session figure never give a negative row; the session figure wins", () => {
  const rows = [
    row({ model: "claude-opus-5-5", input: 1_000_000 }),
    row({ model: "claude-haiku-4-5", input: 1_000_000 }),
  ];
  const { rows: out } = allocateSessionCost(
    session({
      ccCostUsd: 4,
      ccModelUsage: { "claude-opus-5-5": { costUSD: 5 }, "claude-haiku-4-5": { costUSD: 2 } },
    }),
    rows,
    { timezone: "UTC" },
  );
  assert.ok(out.every((r) => r.costUsd >= 0));
  assert.ok(Math.abs(sum(out.map((r) => r.costUsd)) - 4) < 1e-9);
});

test("allocation: a session with no cost-state and no rows yields nothing", () => {
  const { rows } = allocateSessionCost(session({ ccCostUsd: null }), [], { timezone: "UTC" });
  assert.deepEqual(rows, []);
});

test("basis: a null cost-state is never cc_allocated; factor 1.4 gives logged_calibrated", () => {
  const rows = [row({ model: "claude-opus-5-5", input: 1_000_000 })];
  const { rows: out } = allocateSessionCost(session({ ccCostUsd: null }), rows, {
    timezone: "UTC",
    calibration: { byModel: { "claude-opus-5-5": 1.4 } },
  });
  assert.ok(Math.abs((out[0]?.costUsd ?? 0) - 5.6) < 1e-9);
  assert.equal(out[0]?.costBasis, "logged_calibrated");
});

test("basis: no calibration gives logged at x1, never logged_calibrated", () => {
  const rows = [row({ model: "claude-opus-5-5", input: 1_000_000 })];
  const none = allocateSessionCost(session({ ccCostUsd: null }), rows, {
    timezone: "UTC",
    calibration: null,
  });
  assert.equal(none.rows[0]?.costUsd, 4);
  assert.equal(none.rows[0]?.costBasis, "logged");
  const otherModel = allocateSessionCost(session({ ccCostUsd: null }), rows, {
    timezone: "UTC",
    calibration: { byModel: { "claude-haiku-4-5": 2 } },
  });
  assert.equal(otherModel.rows[0]?.costUsd, 4);
  assert.equal(otherModel.rows[0]?.costBasis, "logged");
});

test("basis: an unpriced model without cost-state costs 0, reports its tokens and warns", () => {
  const rows = [row({ model: "opus", input: 10, output: 5 })];
  const { rows: out, warnings } = allocateSessionCost(session({ ccCostUsd: null }), rows, {
    timezone: "UTC",
    calibration: { byModel: { "claude-opus-5-5": 1.4 } },
  });
  assert.equal(out[0]?.costUsd, 0);
  assert.equal(out[0]?.unpricedTokens, 15);
  assert.equal(out[0]?.costBasis, "logged");
  assert.equal(warnings.length, 1);
});

test("basis: a cost-state of exactly 0 on a row without tokens is still cc_allocated", () => {
  const rows = [row({ model: "claude-opus-5-5" })];
  const { rows: out } = allocateSessionCost(session({ ccCostUsd: 0 }), rows, { timezone: "UTC" });
  assert.equal(out[0]?.costUsd, 0);
  assert.equal(out[0]?.costBasis, "cc_allocated");
});

test("partial cost-state: a figure below half of the logged cost is dropped; logged cost at x1 with a warning", () => {
  const rows = [row({ model: "claude-opus-5-5", input: 100_000_000 })]; // logged 400
  const { rows: out, warnings } = allocateSessionCost(
    session({ ccCostUsd: 20, ccModelUsage: { "claude-opus-5-5": { costUSD: 20 } } }),
    rows,
    { timezone: "UTC" },
  );
  assert.equal(out[0]?.costUsd, 400);
  assert.equal(out[0]?.costBasis, "logged");
  assert.equal(warnings.length, 1);
});

test("partial cost-state: the dropped figure is replaced by the calibrated logged cost when a factor exists", () => {
  const rows = [row({ model: "claude-opus-5-5", input: 100_000_000 })]; // logged 400
  const { rows: out } = allocateSessionCost(
    session({ ccCostUsd: 20, ccModelUsage: { "claude-opus-5-5": { costUSD: 20 } } }),
    rows,
    { timezone: "UTC", calibration: { byModel: { "claude-opus-5-5": 1.25 } } },
  );
  assert.equal(out[0]?.costUsd, 500);
  assert.equal(out[0]?.costBasis, "logged_calibrated");
});

test("partial cost-state: a figure of exactly half of the logged cost is kept", () => {
  const rows = [row({ model: "claude-opus-5-5", input: 100_000_000 })]; // logged 400
  const { rows: out, warnings } = allocateSessionCost(
    session({ ccCostUsd: 200, ccModelUsage: { "claude-opus-5-5": { costUSD: 200 } } }),
    rows,
    { timezone: "UTC" },
  );
  assert.equal(out[0]?.costUsd, 200);
  assert.equal(out[0]?.costBasis, "cc_allocated");
  assert.deepEqual(warnings, []);
});

test("partial cost-state: a cost-state of 0 on a row with priced tokens is dropped too (Claude Code did not price it)", () => {
  const rows = [row({ model: "claude-opus-5-5", input: 1_000_000 })]; // logged 4
  const { rows: out } = allocateSessionCost(session({ ccCostUsd: 0 }), rows, { timezone: "UTC" });
  assert.equal(out[0]?.costUsd, 4);
  assert.equal(out[0]?.costBasis, "logged");
});

test("amounts under a dollar: each model's figure is split inside the model by logged cents, not equally", () => {
  const rows = [
    row({ model: "claude-opus-5-5", day: "2026-10-01", input: 50_000 }), // logged 0.20
    row({ model: "claude-opus-5-5", day: "2026-10-02", input: 25_000 }), // logged 0.10
    row({ model: "claude-haiku-4-5", input: 50_000 }), // logged 0.05
  ];
  const { rows: out } = allocateSessionCost(
    session({
      ccCostUsd: 0.6,
      ccModelUsage: { "claude-opus-5-5": { costUSD: 0.45 }, "claude-haiku-4-5": { costUSD: 0.15 } },
    }),
    rows,
    { timezone: "UTC" },
  );
  assert.deepEqual(
    out.map((r) => r.costUsd.toFixed(6)),
    ["0.300000", "0.150000", "0.150000"],
  );
});

test("amounts under a dollar: a cost-state below half of a logged 40 cents is partial, exactly half is kept", () => {
  const rows = [row({ model: "claude-opus-5-5", input: 100_000 })]; // logged 0.40
  const of = (ccCostUsd: number) =>
    allocateSessionCost(session({ ccCostUsd }), rows, { timezone: "UTC" }).rows[0];
  assert.deepEqual([of(0.19)?.costUsd, of(0.19)?.costBasis], [0.4, "logged"]);
  assert.deepEqual([of(0.2)?.costUsd, of(0.2)?.costBasis], [0.2, "cc_allocated"]);
});
