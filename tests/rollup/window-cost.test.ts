import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { readSnapshot, windowCost } from "../../src/rollup/read.js";
import { openStore, type Store, upsertRequests, upsertSession } from "../../src/store/index.js";

// The API-equivalent cost of a window bounded by timestamps (the week's split starts mid-day), on the read path that every
// other cost takes: sessions with cost-state are allocated over all their rows, then only the rows inside the window count.
// 1 000 000 input tokens of claude-opus-5-5 cost $4.00 at list price.

const FROM = "2026-11-25T20:00:00.222Z";
const TO = "2026-12-01T15:37:34.236Z";

function freshStore(): Store {
  const store = openStore(join(mkdtempSync(join(tmpdir(), "meter-window-cost-")), "m.db"));
  ensurePricingVersion(store);
  return store;
}

function request(sessionId: string, tsUtc: string, input: number, model = "claude-opus-5-5") {
  return {
    tsUtc,
    tool: "claude_code",
    sessionId,
    model,
    messageId: `msg_${sessionId}_${tsUtc}`,
    requestKey: `req_${sessionId}_${tsUtc}`,
    input,
    output: 0,
    projectRoot: "/work/example",
  };
}

test("window cost counts the requests inside the timestamps only, to the minute", () => {
  const store = freshStore();
  upsertRequests(store, [
    request("s-before", "2026-11-25T19:58:00.000Z", 1_000_000),
    request("s-start", "2026-11-25T20:00:30.000Z", 1_000_000),
    request("s-mid", "2026-11-28T12:00:00.000Z", 2_000_000),
    request("s-end", "2026-12-01T15:37:50.000Z", 1_000_000),
    request("s-after", "2026-12-01T15:39:00.000Z", 1_000_000),
  ]);
  const cost = windowCost(store, readSnapshot(store, "UTC"), { from: FROM, to: TO });
  assert.equal(cost.costUsd.toFixed(2), "16.00");
  assert.equal(cost.firstRequestAt, "2026-11-25T19:58:00.000Z");
  assert.equal(cost.unpricedTokens, 0);
  store.close();
});

test("window cost: a session's cost-state is allocated over all its rows first; only its rows inside count", () => {
  const store = freshStore();
  upsertRequests(store, [
    request("s-long", "2026-11-25T08:00:00.000Z", 1_000_000),
    request("s-long", "2026-11-26T08:00:00.000Z", 1_000_000),
  ]);
  upsertSession(store, {
    sessionId: "s-long",
    tool: "claude_code",
    projectRoot: "/work/example",
    firstTs: "2026-11-25T08:00:00.000Z",
    lastTs: "2026-11-26T08:00:00.000Z",
    ccCostUsd: 10,
    ccModelUsage: JSON.stringify({ "claude-opus-5-5": { costUSD: 10 } }),
  });
  const cost = windowCost(store, readSnapshot(store, "UTC"), { from: FROM, to: TO });
  assert.equal(cost.costUsd.toFixed(2), "5.00");
  store.close();
});

test("window cost counts every host: a pulled remote's requests are in it", () => {
  const store = freshStore();
  upsertRequests(store, [request("s-mac", "2026-11-28T12:00:00.000Z", 1_000_000)]);
  upsertRequests(store, [request("s-pc", "2026-11-29T12:00:00.000Z", 1_000_000)], "remote:pc");
  const cost = windowCost(store, readSnapshot(store, "UTC"), { from: FROM, to: TO });
  assert.equal(cost.costUsd.toFixed(2), "8.00");
  store.close();
});

test("window cost names the tokens of a model without a price inside the window", () => {
  const store = freshStore();
  upsertRequests(store, [
    request("s-known", "2026-11-28T12:00:00.000Z", 1_000_000),
    request("s-unknown", "2026-11-28T13:00:00.000Z", 3000, "claude-imaginary-9"),
  ]);
  const cost = windowCost(store, readSnapshot(store, "UTC"), { from: FROM, to: TO });
  assert.equal(cost.costUsd.toFixed(2), "4.00");
  assert.equal(cost.unpricedTokens, 3000);
  store.close();
});

test("window cost of an empty store is zero with no first request", () => {
  const store = freshStore();
  const cost = windowCost(store, readSnapshot(store, "UTC"), { from: FROM, to: TO });
  assert.deepEqual(cost, { costUsd: 0, firstRequestAt: null, unpricedTokens: 0 });
  store.close();
});
