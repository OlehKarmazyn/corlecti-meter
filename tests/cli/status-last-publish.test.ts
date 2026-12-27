import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { StatusObject } from "../../src/contract/status.js";
import { openStore } from "../../src/store/index.js";
import { putSyncRow } from "../../src/store/sync-state.js";
import { ingestFixtures, run, tempEnv } from "./rollup-helpers.js";

function publishedAt(dbPath: string, boardId: string, at: string): void {
  const store = openStore(dbPath);
  putSyncRow(store, `corlecti-map:${boardId}`, "2026-10", { remoteId: "r1", payloadHash: "h1" }, at);
  store.close();
}

async function lastPublishAt(env: ReturnType<typeof tempEnv>, config: string): Promise<string | null> {
  const result = await run(["status", "--dry-run", "--db", env.db, "--config", config], env);
  assert.equal(result.code, 0, result.err);
  return (JSON.parse(result.out) as StatusObject).lastPublishAt;
}

test("status.lastPublishAt is the newest publish to the configured board", async () => {
  const env = tempEnv({ publish: { boardId: "board-a" } });
  await ingestFixtures(env);
  publishedAt(env.db, "board-a", "2026-10-09T10:00:00.000Z");
  assert.equal(await lastPublishAt(env, env.config), "2026-10-09T10:00:00.000Z");
});

test("status.lastPublishAt is null after the config moves to a board that was never published", async () => {
  const env = tempEnv({ publish: { boardId: "board-a" } });
  await ingestFixtures(env);
  publishedAt(env.db, "board-a", "2026-10-09T10:00:00.000Z");
  const other = join(env.dir, "board-b.json");
  writeFileSync(
    other,
    JSON.stringify({ timezone: "UTC", hostLabel: "testhost", publish: { boardId: "board-b" } }),
  );
  assert.equal(await lastPublishAt(env, other), null);
});

test("status.lastPublishAt is null when no board is configured, even if a board was published before", async () => {
  const env = tempEnv({ publish: { boardId: "board-a" } });
  await ingestFixtures(env);
  publishedAt(env.db, "board-a", "2026-10-09T10:00:00.000Z");
  const none = join(env.dir, "no-board.json");
  writeFileSync(none, JSON.stringify({ timezone: "UTC", hostLabel: "testhost" }));
  assert.equal(await lastPublishAt(env, none), null);
});
