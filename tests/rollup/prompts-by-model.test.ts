import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readSnapshot, rollupInputs } from "../../src/rollup/read.js";
import { promptsByModel, type RollupInputs, rollup } from "../../src/rollup/rollup.js";
import { periodWindow } from "../../src/rollup/time.js";
import { insertPrompts, openStore, upsertRequests } from "../../src/store/index.js";
import { readPromptModelMinutes } from "../../src/store/rollup.js";
import { openReader } from "../../src/store/sources.js";
import { ingestFixtures, tempEnv } from "../cli/rollup-helpers.js";

const NOW = "2026-10-09T12:00:00.000Z";
const dims = { tz: "UTC", host: "mbp", aliases: {}, groups: {} } as const;

function inputs(fields: Partial<RollupInputs>): RollupInputs {
  return {
    rows: [],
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
    ...fields,
  };
}

test("the store gives a prompt the model of the first main-thread request of its session at or after it", () => {
  const store = openStore(join(mkdtempSync(join(tmpdir(), "meter-prompts-by-model-")), "m.db"));
  upsertRequests(store, [
    {
      tsUtc: "2026-10-01T10:00:05.000Z",
      tool: "claude_code",
      sessionId: "s1",
      model: "claude-opus-5-5",
      messageId: "m1",
      requestKey: "k1",
    },
    {
      tsUtc: "2026-10-01T10:00:06.000Z",
      tool: "claude_code",
      sessionId: "s1",
      model: "claude-haiku-5-5",
      messageId: "m2",
      requestKey: "k2",
    },
    {
      tsUtc: "2026-10-01T10:02:00.000Z",
      tool: "claude_code",
      sessionId: "s1",
      model: "claude-haiku-5-5",
      messageId: "m3",
      requestKey: "k3",
      agentId: "agent-1",
    },
    {
      tsUtc: "2026-10-01T10:03:00.000Z",
      tool: "claude_code",
      sessionId: "s1",
      model: "claude-sonnet-5-5",
      messageId: "m4",
      requestKey: "k4",
    },
  ]);
  insertPrompts(store, [
    {
      tsUtc: "2026-10-01T10:00:01.000Z",
      tool: "claude_code",
      sessionId: "s1",
      chars: 5,
      isSlashCommand: false,
    },
    {
      tsUtc: "2026-10-01T10:00:05.000Z",
      tool: "claude_code",
      sessionId: "s1",
      chars: 6,
      isSlashCommand: false,
    },
    {
      tsUtc: "2026-10-01T10:01:00.000Z",
      tool: "claude_code",
      sessionId: "s1",
      chars: 7,
      isSlashCommand: false,
    },
    {
      tsUtc: "2026-10-01T10:01:30.000Z",
      tool: "claude_code",
      sessionId: "s1",
      chars: 8,
      isSlashCommand: true,
    },
    {
      tsUtc: "2026-10-01T10:04:00.000Z",
      tool: "claude_code",
      sessionId: "s1",
      chars: 9,
      isSlashCommand: false,
    },
    {
      tsUtc: "2026-10-01T10:04:10.000Z",
      tool: "claude_code",
      sessionId: "s2",
      chars: 9,
      isSlashCommand: false,
    },
  ]);
  assert.deepEqual(
    readPromptModelMinutes(store).map((r) => ({ ...r })),
    [
      { minute: "2026-10-01T10:00", model: "claude-opus-5-5", prompts: 2 },
      { minute: "2026-10-01T10:01", model: "claude-sonnet-5-5", prompts: 1 },
      { minute: "2026-10-01T10:04", model: null, prompts: 2 },
    ],
  );
  store.close();
});

test("promptsByModel counts the prompts of the window per published model; a prompt without a reply is keyed ''", () => {
  const result = promptsByModel(
    inputs({
      promptModelMinutes: [
        { minute: "2026-10-09T10:00", model: "claude-opus-5-5", prompts: 2 },
        { minute: "2026-10-09T11:00", model: "claude-opus-5-5", prompts: 1 },
        { minute: "2026-10-09T11:00", model: "/Users/you/model", prompts: 3 },
        { minute: "2026-10-09T11:00", model: null, prompts: 4 },
      ],
    }),
    { ...dims, kind: "day", period: "2026-10-09" },
    { now: NOW },
  );
  assert.deepEqual(
    [...result],
    [
      ["claude-opus-5-5", 3],
      ["unknown-model", 3],
      ["", 4],
    ],
  );
});

test("promptsByModel leaves out prompts outside the window, by local day", () => {
  const result = promptsByModel(
    inputs({
      promptModelMinutes: [
        { minute: "2026-10-08T21:59", model: "claude-opus-5-5", prompts: 5 },
        { minute: "2026-10-08T22:00", model: "claude-opus-5-5", prompts: 3 },
        { minute: "2026-10-09T21:59", model: "claude-opus-5-5", prompts: 2 },
        { minute: "2026-10-09T22:00", model: "claude-opus-5-5", prompts: 7 },
      ],
    }),
    { ...dims, tz: "Europe/Warsaw", kind: "day", period: "2026-10-09" },
    { now: NOW },
  );
  assert.deepEqual([...result], [["claude-opus-5-5", 5]]);
});

test("on the fixture store the per-model prompts of every window sum to the window's totals.prompts", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const reader = openReader(env.db);
  assert.ok(reader);
  try {
    const snapshot = readSnapshot(reader, "UTC");
    const today = periodWindow({ kind: "today", tz: "UTC" }, NOW);
    const all = {
      ...rollupInputs(snapshot, today, "2026-08-01"),
      promptModelMinutes: readPromptModelMinutes(reader),
    };
    const windows = [
      { kind: "today" },
      { kind: "last7" },
      { kind: "last30" },
      { kind: "day", period: "2026-09-21" },
      { kind: "month", period: "2026-09" },
    ] as const;
    let seen = 0;
    for (const window of windows) {
      const d = { ...dims, ...window };
      const sum = [...promptsByModel(all, d, { now: NOW }).values()].reduce((a, b) => a + b, 0);
      assert.equal(sum, rollup(all, d, { now: NOW }).totals.prompts, JSON.stringify(window));
      seen += sum;
    }
    assert.ok(seen > 0, "the fixtures must carry prompts or this proves nothing");
  } finally {
    reader.close();
  }
});

test("the store finds a prompt's reply through the index by session and time, not by a scan of the session", () => {
  const store = openStore(join(mkdtempSync(join(tmpdir(), "meter-prompts-by-model-plan-")), "m.db"));
  const plan = store.db
    .prepare(
      `EXPLAIN QUERY PLAN SELECT r.model FROM requests r
       WHERE r.host_id = 'h' AND r.session_id = 's' AND r.ts_utc >= '2026-10-01' AND r.agent_id IS NULL
       ORDER BY r.ts_utc, r.id LIMIT 1`,
    )
    .all()
    .map((row) => String(row.detail));
  assert.ok(
    plan.some((detail) =>
      detail.includes("USING INDEX request_rows_session_ts (session_text=? AND ts_utc>?)"),
    ),
    plan.join("\n"),
  );
  store.close();
});
