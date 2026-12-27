import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore, type SessionInput, upsertSession } from "../../src/store/index.js";

function stored(order: SessionInput[]): Record<string, unknown> {
  const store = openStore(join(mkdtempSync(join(tmpdir(), "meter-sess-")), "m.db"));
  for (const row of order) upsertSession(store, row);
  const row = store.db.prepare("SELECT * FROM sessions").get();
  delete row?.host_id; // differs per store
  store.close();
  return { ...row };
}

const bigger: SessionInput = {
  sessionId: "s3",
  tool: "claude_code",
  firstTs: "2026-10-02T09:00:00.000Z",
  lastTs: "2026-10-02T09:30:00.000Z",
  ccCostUsd: 9,
  ccModelUsage: '{"claude-opus-5":{"costUSD":9}}',
  linesAdded: 90,
  linesRemoved: 9,
  apiMs: 9000,
  toolMs: 900,
};
const smaller: SessionInput = {
  sessionId: "s3",
  tool: "claude_code",
  firstTs: "2026-10-02T11:00:00.000Z",
  lastTs: "2026-10-02T11:30:00.000Z",
  ccCostUsd: 3,
  ccModelUsage: '{"claude-opus-5":{"costUSD":3}}',
  linesAdded: 30,
  linesRemoved: 3,
  apiMs: 3000,
  toolMs: 300,
};

test("session figure: the greatest cost wins when the greater copy is read first", () => {
  const row = stored([bigger, smaller]);
  assert.equal(row.cc_cost_usd, 9);
  assert.equal(row.lines_added, 90);
  assert.equal(row.api_ms, 9000);
  assert.equal(row.cc_model_usage, '{"claude-opus-5":{"costUSD":9}}');
});

test("session figure: the greatest cost wins when the greater copy is read last", () => {
  const row = stored([smaller, bigger]);
  assert.equal(row.cc_cost_usd, 9);
  assert.equal(row.lines_added, 90);
  assert.equal(row.api_ms, 9000);
  assert.equal(row.cc_model_usage, '{"claude-opus-5":{"costUSD":9}}');
});

test("session figure: both read orders store the identical row, time range widened", () => {
  const forward = stored([bigger, smaller]);
  const backward = stored([smaller, bigger]);
  assert.deepEqual(forward, backward);
  assert.equal(forward.first_ts, "2026-10-02T09:00:00.000Z");
  assert.equal(forward.last_ts, "2026-10-02T11:30:00.000Z");
});

test("session figure: equal costs resolve the same way in both orders", () => {
  const first: SessionInput = { ...bigger, apiMs: 100, linesAdded: 1 };
  const second: SessionInput = { ...bigger, apiMs: 200, linesAdded: 2 };
  assert.deepEqual(stored([first, second]), stored([second, first]));
  assert.equal(stored([first, second]).lines_added, 2);
});

test("session figure: a row without a cost changes the time range only", () => {
  const row = stored([bigger, { sessionId: "s3", tool: "claude_code", lastTs: "2026-10-02T12:00:00.000Z" }]);
  assert.equal(row.cc_cost_usd, 9);
  assert.equal(row.lines_added, 90);
  assert.equal(row.last_ts, "2026-10-02T12:00:00.000Z");
});

test("session figure: a first row without a cost lets the later cost fill it in", () => {
  const row = stored([{ sessionId: "s3", tool: "claude_code", projectRoot: "-slug" }, smaller]);
  assert.equal(row.cc_cost_usd, 3);
  assert.equal(row.project_root, "-slug");
});

test("session project_root: a git-resolved root is never replaced by a slug fallback, in either order", () => {
  const git: SessionInput = { sessionId: "s4", tool: "claude_code", projectRoot: "/work/repo" };
  const slug: SessionInput = { sessionId: "s4", tool: "claude_code", projectRoot: "-work-repo" };
  assert.equal(stored([git, slug]).project_root, "/work/repo");
  assert.equal(stored([slug, git]).project_root, "/work/repo");
});

test("session project_root: a null root never erases the stored one", () => {
  const known: SessionInput = { sessionId: "s4", tool: "claude_code", projectRoot: "/work/repo" };
  const none: SessionInput = { sessionId: "s4", tool: "claude_code", projectRoot: null };
  assert.equal(stored([known, none]).project_root, "/work/repo");
  assert.equal(stored([none, known]).project_root, "/work/repo");
});

test("session project_root: two roots of the same kind resolve the same way in both orders", () => {
  const a: SessionInput = { sessionId: "s4", tool: "claude_code", projectRoot: "/work/a" };
  const b: SessionInput = { sessionId: "s4", tool: "claude_code", projectRoot: "/work/b" };
  assert.equal(stored([a, b]).project_root, stored([b, a]).project_root);
  const x: SessionInput = { sessionId: "s4", tool: "claude_code", projectRoot: "-slug-x" };
  const y: SessionInput = { sessionId: "s4", tool: "claude_code", projectRoot: "-slug-y" };
  assert.equal(stored([x, y]).project_root, stored([y, x]).project_root);
});
