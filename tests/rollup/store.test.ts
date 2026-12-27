import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { insertEvents, insertPrompts, openStore, setMeta, upsertRequests } from "../../src/store/index.js";
import {
  readLastIngestAt,
  readLastPublishAt,
  readProjectCwds,
  readPromptMinutes,
  readRateLimitHits,
  readRequestQuarters,
} from "../../src/store/rollup.js";

function tempStore() {
  return openStore(join(mkdtempSync(join(tmpdir(), "meter-rollup-store-")), "m.db"));
}

function request(n: number, fields: Record<string, unknown>) {
  return {
    tsUtc: "2026-10-01T10:00:00.000Z",
    tool: "claude_code",
    sessionId: "s1",
    model: "claude-opus-5-5",
    messageId: `msg_${n}`,
    requestKey: `req_${n}`,
    ...fields,
  };
}

test("request quarters count requests per quarter hour of UTC, oldest first", () => {
  const store = tempStore();
  upsertRequests(store, [
    request(1, { tsUtc: "2026-10-01T10:00:05.000Z" }),
    request(2, { tsUtc: "2026-10-01T10:00:59.999Z" }),
    request(3, { tsUtc: "2026-09-30T23:59:00.000Z" }),
  ]);
  assert.deepEqual(
    readRequestQuarters(store).map((r) => ({ ...r })),
    [
      { minute: "2026-09-30T23:45", requests: 1 },
      { minute: "2026-10-01T10:00", requests: 2 },
    ],
  );
  store.close();
});

test("prompt minutes leave out slash commands", () => {
  const store = tempStore();
  insertPrompts(store, [
    { tsUtc: "2026-10-01T10:00:01.000Z", tool: "claude_code", chars: 5, isSlashCommand: false },
    { tsUtc: "2026-10-01T10:00:02.000Z", tool: "claude_code", chars: 6, isSlashCommand: false },
    { tsUtc: "2026-10-01T10:00:03.000Z", tool: "claude_code", chars: 7, isSlashCommand: true },
  ]);
  assert.deepEqual(
    readPromptMinutes(store).map((r) => ({ ...r })),
    [{ minute: "2026-10-01T10:00", prompts: 2 }],
  );
  store.close();
});

test("rate limit hits are the 429 events with their announced reset, other events are ignored", () => {
  const store = tempStore();
  insertEvents(store, [
    {
      type: "rate_limit_429",
      tsUtc: "2026-10-02T10:00:00.000Z",
      sessionId: "s1",
      payload: { resetsAt: 1790000000 },
    },
    {
      type: "rate_limit_429",
      tsUtc: "2026-10-01T10:00:00.000Z",
      sessionId: "s1",
      payload: { resetsAt: null },
    },
    { type: "api_error", tsUtc: "2026-10-01T11:00:00.000Z", sessionId: "s1", payload: { status: 500 } },
  ]);
  assert.deepEqual(
    readRateLimitHits(store).map((r) => ({ ...r })),
    [
      { tsUtc: "2026-10-01T10:00:00.000Z", resetsAt: null },
      { tsUtc: "2026-10-02T10:00:00.000Z", resetsAt: 1790000000 },
    ],
  );
  store.close();
});

test("project cwds list only transcript-slug roots, counted per cwd", () => {
  const store = tempStore();
  upsertRequests(store, [
    request(1, { projectRoot: "-Users-you-gone", cwd: "/Users/you/gone" }),
    request(2, { projectRoot: "-Users-you-gone", cwd: "/Users/you/gone" }),
    request(3, { projectRoot: "-Users-you-gone", cwd: "/Users/you/gone/sub" }),
    request(4, { projectRoot: "/Users/you/kept", cwd: "/Users/you/kept" }),
    request(5, { projectRoot: "-Users-you-nocwd" }),
  ]);
  assert.deepEqual(
    readProjectCwds(store)
      .map((r) => ({ ...r }))
      .sort((a, b) => a.cwd.localeCompare(b.cwd)),
    [
      { root: "-Users-you-gone", cwd: "/Users/you/gone", count: 2 },
      { root: "-Users-you-gone", cwd: "/Users/you/gone/sub", count: 1 },
    ],
  );
  store.close();
});

test("last ingest comes from meta, last publish is the newest synced_at of the named sink; both null when unset", () => {
  const store = tempStore();
  assert.equal(readLastIngestAt(store), null);
  assert.equal(readLastPublishAt(store, "corlecti-map"), null);
  setMeta(store, "last_ingest_at", "2026-10-09T12:00:00.000Z");
  store.db
    .prepare("INSERT INTO sync_state (sink, period_key, synced_at) VALUES (?, ?, ?)")
    .run("corlecti-map", "2026-09", "2026-10-08T10:00:00.000Z");
  store.db
    .prepare("INSERT INTO sync_state (sink, period_key, synced_at) VALUES (?, ?, ?)")
    .run("corlecti-map", "2026-10", "2026-10-09T10:00:00.000Z");
  store.db.prepare("INSERT INTO sync_state (sink, period_key) VALUES (?, ?)").run("corlecti-map", "today");
  assert.equal(readLastIngestAt(store), "2026-10-09T12:00:00.000Z");
  assert.equal(readLastPublishAt(store, "corlecti-map"), "2026-10-09T10:00:00.000Z");
  assert.equal(readLastPublishAt(store, "corlecti-map:other"), null);
  store.close();
});
