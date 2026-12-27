import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readSnapshot, rollupInputs } from "../../src/rollup/read.js";
import { promptsByProject, type RollupInputs, rollup } from "../../src/rollup/rollup.js";
import { periodWindow } from "../../src/rollup/time.js";
import { insertPrompts, openStore } from "../../src/store/index.js";
import { readPromptRootMinutes } from "../../src/store/rollup.js";
import { openReader } from "../../src/store/sources.js";
import { FIXTURES, ingestFixtures, tempEnv } from "../cli/rollup-helpers.js";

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

test("the store gives prompts per minute and project root, slash commands left out", () => {
  const store = openStore(join(mkdtempSync(join(tmpdir(), "meter-prompts-by-root-")), "m.db"));
  insertPrompts(store, [
    {
      tsUtc: "2026-10-01T10:00:01.000Z",
      tool: "claude_code",
      chars: 5,
      projectRoot: "/w/a",
      isSlashCommand: false,
    },
    {
      tsUtc: "2026-10-01T10:00:02.000Z",
      tool: "claude_code",
      chars: 6,
      projectRoot: "/w/a",
      isSlashCommand: false,
    },
    {
      tsUtc: "2026-10-01T10:00:03.000Z",
      tool: "claude_code",
      chars: 7,
      projectRoot: "/w/a",
      isSlashCommand: true,
    },
    {
      tsUtc: "2026-10-01T10:00:04.000Z",
      tool: "claude_code",
      chars: 8,
      projectRoot: "/w/b",
      isSlashCommand: false,
    },
    {
      tsUtc: "2026-10-01T10:01:00.000Z",
      tool: "claude_code",
      chars: 9,
      projectRoot: null,
      isSlashCommand: false,
    },
  ]);
  assert.deepEqual(
    readPromptRootMinutes(store).map((r) => ({ ...r })),
    [
      { minute: "2026-10-01T10:00", root: "/w/a", prompts: 2 },
      { minute: "2026-10-01T10:00", root: "/w/b", prompts: 1 },
      { minute: "2026-10-01T10:01", root: null, prompts: 1 },
    ],
  );
  store.close();
});

test("promptsByProject counts the prompts of the window per display name, a null root is unknown", () => {
  const result = promptsByProject(
    inputs({
      promptRootMinutes: [
        { minute: "2026-10-09T10:00", root: "/w/alpha", prompts: 2 },
        { minute: "2026-10-09T11:00", root: "/w/alpha", prompts: 1 },
        { minute: "2026-10-09T11:00", root: null, prompts: 4 },
      ],
    }),
    { ...dims, kind: "day", period: "2026-10-09" },
    { now: NOW },
  );
  assert.deepEqual(
    [...result],
    [
      ["alpha", 3],
      ["unknown", 4],
    ],
  );
});

test("promptsByProject leaves out prompts outside the window, by local day", () => {
  const result = promptsByProject(
    inputs({
      promptRootMinutes: [
        { minute: "2026-10-08T21:59", root: "/w/alpha", prompts: 5 },
        { minute: "2026-10-08T22:00", root: "/w/alpha", prompts: 3 },
        { minute: "2026-10-09T21:59", root: "/w/alpha", prompts: 2 },
        { minute: "2026-10-09T22:00", root: "/w/alpha", prompts: 7 },
      ],
    }),
    { ...dims, tz: "Europe/Warsaw", kind: "day", period: "2026-10-09" },
    { now: NOW },
  );
  assert.deepEqual([...result], [["alpha", 5]]);
});

test("promptsByProject sums roots that share a display name, and names a root that has only prompts", () => {
  const result = promptsByProject(
    inputs({
      promptRootMinutes: [
        { minute: "2026-10-09T10:00", root: "/a/app", prompts: 2 },
        { minute: "2026-10-09T10:00", root: "/b/app", prompts: 3 },
        { minute: "2026-10-09T10:00", root: "-slug-gone", prompts: 1 },
      ],
      projectCwds: [{ root: "-slug-gone", cwd: "/old/place/legacy", count: 4 }],
    }),
    { ...dims, kind: "day", period: "2026-10-09" },
    { now: NOW },
  );
  assert.equal(result.get("app"), 5);
  assert.equal(result.get("legacy"), 1);
  assert.equal(result.size, 2);
});

test("promptsByProject without prompt roots is empty", () => {
  const result = promptsByProject(inputs({}), { ...dims, kind: "last30" }, { now: NOW });
  assert.equal(result.size, 0);
});

test("on the fixture store the per-project prompts of every window sum to the window's totals.prompts", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const reader = openReader(env.db);
  assert.ok(reader);
  try {
    const snapshot = readSnapshot(reader, "UTC");
    const today = periodWindow({ kind: "today", tz: "UTC" }, NOW);
    const all = rollupInputs(snapshot, today, "2026-08-01");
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
      const sum = [...promptsByProject(all, d, { now: NOW }).values()].reduce((a, b) => a + b, 0);
      assert.equal(sum, rollup(all, d, { now: NOW }).totals.prompts, JSON.stringify(window));
      seen += sum;
    }
    assert.ok(seen > 0, "the fixtures must carry prompts or this proves nothing");
  } finally {
    reader.close();
  }
  assert.ok(FIXTURES.length > 0);
});
