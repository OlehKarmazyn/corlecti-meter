import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { calibrationFactor, calibrationSource } from "../../src/pricing/calibration.js";
import { localDay } from "../../src/rules/day.js";
import {
  insertEvents,
  openStore,
  type RequestInput,
  type SessionInput,
  type Store,
  upsertRequests,
  upsertSession,
} from "../../src/store/index.js";
import { readSessionModelTokens, readSessionRows, readSessionsForCost } from "../../src/store/pricing.js";

function tempStore(): Store {
  return openStore(join(mkdtempSync(join(tmpdir(), "meter-pricing-")), "m.db"));
}

const sourceOf = (store: Store) =>
  calibrationSource(readSessionsForCost(store), readSessionModelTokens(store));

let counter = 0;
function request(
  fields: Partial<RequestInput> & Pick<RequestInput, "sessionId" | "model" | "tsUtc">,
): RequestInput {
  counter += 1;
  return { tool: "claude_code", messageId: `msg_${counter}`, requestKey: `req_${counter}`, ...fields };
}

function session(fields: Partial<SessionInput> & Pick<SessionInput, "sessionId">): SessionInput {
  return { tool: "claude_code", ...fields };
}

function continuedIn(store: Store, predecessor: string, successor: string): void {
  insertEvents(store, [
    {
      type: "continued_in",
      tsUtc: "2026-10-01T00:00:00.000Z",
      sessionId: predecessor,
      payload: { successorSessionId: successor },
    },
  ]);
}

test("readSessionRows folds requests to the local day, project and model", () => {
  const store = tempStore();
  upsertRequests(store, [
    request({
      sessionId: "s1",
      model: "claude-opus-5-5",
      tsUtc: "2026-10-01T10:00:10.000Z",
      projectRoot: "/p1",
      input: 100,
      output: 10,
    }),
    request({
      sessionId: "s1",
      model: "claude-opus-5-5",
      tsUtc: "2026-10-01T10:00:50.000Z",
      projectRoot: "/p1",
      input: 50,
      cacheRead: 7,
    }),
    // 22:30 UTC on Oct 1 is already Oct 2 in Kyiv (UTC+3)
    request({
      sessionId: "s1",
      model: "claude-opus-5-5",
      tsUtc: "2026-10-01T22:30:00.000Z",
      projectRoot: "/p1",
      input: 5,
    }),
    request({
      sessionId: "s1",
      model: "claude-haiku-4-5",
      tsUtc: "2026-10-01T10:00:00.000Z",
      projectRoot: "/p2",
      cacheW5m: 9,
    }),
    request({
      sessionId: "other",
      model: "claude-opus-5-5",
      tsUtc: "2026-10-01T10:00:00.000Z",
      projectRoot: "/p1",
      input: 1,
    }),
  ]);
  const dayOf = (ts: string) => localDay(ts, "Europe/Kyiv");
  const rows = readSessionRows(store, dayOf, ["s1"]);
  assert.deepEqual(
    rows.map((r) => ({ ...r })),
    [
      {
        sessionId: "s1",
        day: "2026-10-01",
        projectRoot: "/p1",
        model: "claude-opus-5-5",
        at: "",
        requests: 2,
        input: 150,
        output: 10,
        cacheRead: 7,
        cacheW5m: 0,
        cacheW1h: 0,
      },
      {
        sessionId: "s1",
        day: "2026-10-01",
        projectRoot: "/p2",
        model: "claude-haiku-4-5",
        at: "",
        requests: 1,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheW5m: 9,
        cacheW1h: 0,
      },
      {
        sessionId: "s1",
        day: "2026-10-02",
        projectRoot: "/p1",
        model: "claude-opus-5-5",
        at: "",
        requests: 1,
        input: 5,
        output: 0,
        cacheRead: 0,
        cacheW5m: 0,
        cacheW1h: 0,
      },
    ],
  );
  assert.equal(readSessionRows(store, dayOf).length, 4);
  store.close();
});

test("calibration: ignores sessions without cost-state and outside the window; byModel and cost-weighted overall", () => {
  const store = tempStore();
  const window = { from: "2026-09-01T00:00:00.000Z", to: "2026-10-01T00:00:00.000Z" };
  upsertSession(
    store,
    session({
      sessionId: "sA",
      lastTs: "2026-09-10T10:00:00.000Z",
      ccCostUsd: 6,
      ccModelUsage: '{"claude-opus-5-5":{"costUSD":6}}',
    }),
  );
  upsertSession(
    store,
    session({
      sessionId: "sB",
      lastTs: "2026-09-20T10:00:00.000Z",
      ccCostUsd: 5,
      ccModelUsage: '{"claude-haiku-4-5":{"costUSD":3},"claude-opus-5-5":{"costUSD":2}}',
    }),
  );
  upsertSession(store, session({ sessionId: "sC", lastTs: "2026-09-15T10:00:00.000Z" })); // no cost-state
  upsertSession(
    store,
    session({
      sessionId: "sD",
      lastTs: "2026-08-31T23:59:59.999Z",
      ccCostUsd: 100,
      ccModelUsage: '{"claude-opus-5-5":{"costUSD":100}}',
    }),
  );
  upsertSession(
    store,
    session({
      sessionId: "sE",
      lastTs: "2026-10-01T00:00:00.000Z",
      ccCostUsd: 100,
      ccModelUsage: '{"claude-opus-5-5":{"costUSD":100}}',
    }),
  );
  upsertRequests(store, [
    request({
      sessionId: "sA",
      model: "claude-opus-5-5",
      tsUtc: "2026-09-10T09:00:00.000Z",
      input: 1_000_000,
    }), // logged 4
    request({ sessionId: "sB", model: "claude-opus-5-5", tsUtc: "2026-09-20T09:00:00.000Z", input: 500_000 }), // logged 2
    request({
      sessionId: "sB",
      model: "claude-haiku-4-5",
      tsUtc: "2026-09-20T09:00:00.000Z",
      input: 1_000_000,
    }), // logged 1
    request({
      sessionId: "sC",
      model: "claude-opus-5-5",
      tsUtc: "2026-09-15T09:00:00.000Z",
      input: 9_000_000,
    }),
    request({
      sessionId: "sD",
      model: "claude-opus-5-5",
      tsUtc: "2026-08-31T09:00:00.000Z",
      input: 1_000_000,
    }),
    request({
      sessionId: "sE",
      model: "claude-opus-5-5",
      tsUtc: "2026-10-01T00:00:00.000Z",
      input: 1_000_000,
    }),
  ]);
  const result = calibrationFactor(sourceOf(store), window);
  assert.deepEqual(result.window, window);
  assert.ok(Math.abs((result.byModel["claude-opus-5-5"] ?? 0) - 8 / 6) < 1e-12);
  assert.ok(Math.abs((result.byModel["claude-haiku-4-5"] ?? 0) - 3) < 1e-12);
  assert.equal(Object.keys(result.byModel).length, 2);
  assert.ok(Math.abs((result.overall ?? 0) - 11 / 7) < 1e-12);
  store.close();
});

test("calibration: a pair whose cost-state is below half of its logged cost is left out of the factor", () => {
  const store = tempStore();
  upsertSession(
    store,
    session({
      sessionId: "sA",
      lastTs: "2026-09-10T10:00:00.000Z",
      ccCostUsd: 6,
      ccModelUsage: '{"claude-opus-5-5":{"costUSD":6}}',
    }),
  );
  upsertSession(
    store,
    session({
      sessionId: "sB",
      lastTs: "2026-09-20T10:00:00.000Z",
      ccCostUsd: 20,
      ccModelUsage: '{"claude-opus-5-5":{"costUSD":20}}',
    }),
  );
  upsertRequests(store, [
    request({
      sessionId: "sA",
      model: "claude-opus-5-5",
      tsUtc: "2026-09-10T09:00:00.000Z",
      input: 1_000_000,
    }), // logged 4, cost-state 6
    request({
      sessionId: "sB",
      model: "claude-opus-5-5",
      tsUtc: "2026-09-20T09:00:00.000Z",
      input: 100_000_000,
    }), // logged 400, cost-state 20: partial
  ]);
  const result = calibrationFactor(sourceOf(store), {
    from: "2026-09-01T00:00:00.000Z",
    to: "2026-10-01T00:00:00.000Z",
  });
  assert.ok(Math.abs((result.byModel["claude-opus-5-5"] ?? 0) - 6 / 4) < 1e-12);
  assert.ok(Math.abs((result.overall ?? 0) - 6 / 4) < 1e-12);
  store.close();
});

test("calibration: an empty window gives overall null and no models", () => {
  const store = tempStore();
  const result = calibrationFactor(sourceOf(store), {
    from: "2026-09-01T00:00:00.000Z",
    to: "2026-10-01T00:00:00.000Z",
  });
  assert.equal(result.overall, null);
  assert.deepEqual(result.byModel, {});
  store.close();
});

test("calibration: a model with cost-state but no priced logged cost has no factor (zero denominator)", () => {
  const store = tempStore();
  upsertSession(
    store,
    session({
      sessionId: "sA",
      lastTs: "2026-09-10T10:00:00.000Z",
      ccCostUsd: 4,
      ccModelUsage: '{"opus":{"costUSD":4}}',
    }),
  );
  upsertRequests(store, [
    request({ sessionId: "sA", model: "opus", tsUtc: "2026-09-10T09:00:00.000Z", input: 1000 }),
  ]);
  const result = calibrationFactor(sourceOf(store), {
    from: "2026-09-01T00:00:00.000Z",
    to: "2026-10-01T00:00:00.000Z",
  });
  assert.equal(result.overall, null);
  assert.deepEqual(result.byModel, {});
  store.close();
});

test("netting: a successor's cost-state is its own minus the predecessor's raw figure, also per model", () => {
  const store = tempStore();
  upsertSession(
    store,
    session({
      sessionId: "A",
      ccCostUsd: 10,
      ccModelUsage: '{"claude-opus-5-5":{"costUSD":8},"claude-haiku-4-5":{"costUSD":2}}',
    }),
  );
  upsertSession(
    store,
    session({
      sessionId: "B",
      ccCostUsd: 15,
      ccModelUsage:
        '{"claude-opus-5-5":{"costUSD":12},"claude-haiku-4-5":{"costUSD":2},"claude-sonnet-5":{"costUSD":1}}',
    }),
  );
  continuedIn(store, "A", "B");
  const sessions = readSessionsForCost(store);
  const a = sessions.find((s) => s.sessionId === "A");
  const b = sessions.find((s) => s.sessionId === "B");
  assert.equal(a?.ccCostUsd, 10);
  assert.equal(b?.ccCostUsd, 5);
  assert.deepEqual(b?.ccModelUsage, {
    "claude-opus-5-5": { costUSD: 4 },
    "claude-haiku-4-5": { costUSD: 0 },
    "claude-sonnet-5": { costUSD: 1 },
  });
  store.close();
});

test("netting: a chain A -> B -> C nets each against its immediate predecessor's raw figure", () => {
  const store = tempStore();
  upsertSession(
    store,
    session({ sessionId: "A", ccCostUsd: 10, ccModelUsage: '{"claude-opus-5-5":{"costUSD":10}}' }),
  );
  upsertSession(
    store,
    session({ sessionId: "B", ccCostUsd: 15, ccModelUsage: '{"claude-opus-5-5":{"costUSD":15}}' }),
  );
  upsertSession(
    store,
    session({ sessionId: "C", ccCostUsd: 22, ccModelUsage: '{"claude-opus-5-5":{"costUSD":22}}' }),
  );
  continuedIn(store, "A", "B");
  continuedIn(store, "B", "C");
  const byId = new Map(readSessionsForCost(store).map((s) => [s.sessionId, s]));
  assert.equal(byId.get("A")?.ccCostUsd, 10);
  assert.equal(byId.get("B")?.ccCostUsd, 5);
  assert.equal(byId.get("C")?.ccCostUsd, 7);
  assert.equal(byId.get("C")?.ccModelUsage["claude-opus-5-5"]?.costUSD, 7);
  store.close();
});

test("netting: a predecessor with no cost-state or no session row subtracts nothing", () => {
  const store = tempStore();
  upsertSession(store, session({ sessionId: "P", lastTs: "2026-10-01T10:00:00.000Z" }));
  upsertSession(
    store,
    session({ sessionId: "S", ccCostUsd: 8, ccModelUsage: '{"claude-opus-5-5":{"costUSD":8}}' }),
  );
  upsertSession(
    store,
    session({ sessionId: "T", ccCostUsd: 6, ccModelUsage: '{"claude-opus-5-5":{"costUSD":6}}' }),
  );
  continuedIn(store, "P", "S");
  continuedIn(store, "missing", "T");
  const byId = new Map(readSessionsForCost(store).map((s) => [s.sessionId, s]));
  assert.equal(byId.get("S")?.ccCostUsd, 8);
  assert.equal(byId.get("T")?.ccCostUsd, 6);
  store.close();
});

test("netting: the result is floored at 0", () => {
  const store = tempStore();
  upsertSession(
    store,
    session({ sessionId: "A", ccCostUsd: 20, ccModelUsage: '{"claude-opus-5-5":{"costUSD":20}}' }),
  );
  upsertSession(
    store,
    session({ sessionId: "B", ccCostUsd: 15, ccModelUsage: '{"claude-opus-5-5":{"costUSD":15}}' }),
  );
  continuedIn(store, "A", "B");
  const b = readSessionsForCost(store).find((s) => s.sessionId === "B");
  assert.equal(b?.ccCostUsd, 0);
  assert.equal(b?.ccModelUsage["claude-opus-5-5"]?.costUSD, 0);
  store.close();
});
