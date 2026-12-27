import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { FIXTURES, ingestFixtures } from "../cli/rollup-helpers.js";
import { common, mapEnv, registryFor, runWith } from "./cli-helpers.js";
import { FakeMap } from "./fake-map.js";

// The background job reads the logs every `service.intervalSeconds` and publishes every `service.publishSeconds`.

async function board(extra: Record<string, unknown> = {}) {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId, extra);
  await ingestFixtures(env);
  const registry = registryFor(fake);
  await runWith(registry, ["map", "init", "--board-id", boardId, ...common(env)], env);
  const sync = (now: string, ...flags: string[]) =>
    runWith(registry, ["sync", ...flags, "--root", FIXTURES, ...common(env)], env, { now });
  return { env, sync };
}

test("a reading a quarter of an hour after a publish reads and writes the page, and publishes nothing", async () => {
  const { env, sync } = await board();
  await sync("2026-10-09T12:00:00Z", "--scheduled");
  const result = await sync("2026-10-09T12:15:00Z", "--scheduled");
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^ingest: /m);
  assert.doesNotMatch(result.out, / publish /);
  assert.match(readFileSync(join(env.dir, "dashboard.html"), "utf8"), /data-ago="2026-10-09T12:15:00.000Z"/);
});

test("the first reading an hour after a publish publishes again", async () => {
  const { sync } = await board();
  await sync("2026-10-09T12:00:00Z", "--scheduled");
  await sync("2026-10-09T12:45:00Z", "--scheduled");
  const result = await sync("2026-10-09T13:00:00Z", "--scheduled");
  assert.match(result.out, / · publish \d/);
});

test("service.publishSeconds sets how often the job publishes", async () => {
  const { sync } = await board({ service: { publishSeconds: 900 } });
  await sync("2026-10-09T12:00:00Z", "--scheduled");
  const result = await sync("2026-10-09T12:15:00Z", "--scheduled");
  assert.match(result.out, / · publish \d/);
});

test("Sync now publishes at once", async () => {
  const { env, sync } = await board();
  await sync("2026-10-09T12:00:00Z", "--scheduled");
  writeFileSync(join(env.dir, "sync-now"), "");
  const result = await sync("2026-10-09T12:05:00Z", "--scheduled");
  assert.match(result.out, / · publish \d/);
});

test("a sync typed by hand always publishes, and --no-publish never does", async () => {
  const { sync } = await board();
  await sync("2026-10-09T12:00:00Z");
  assert.match((await sync("2026-10-09T12:05:00Z")).out, / · publish \d/);
  assert.doesNotMatch((await sync("2026-10-09T14:00:00Z", "--no-publish")).out, / publish /);
});
