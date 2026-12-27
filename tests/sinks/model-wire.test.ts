import assert from "node:assert/strict";
import { test } from "node:test";
import { openReader } from "../../src/store/sources.js";
import { ingestFixtures, seedProject } from "../cli/rollup-helpers.js";
import { common, mapEnv, registryFor, runWith } from "./cli-helpers.js";
import { FakeMap } from "./fake-map.js";

test("a transcript model id that is a file path never reaches the wire; an ordinary unknown id does, and the store stays raw", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  await ingestFixtures(env);
  seedProject(env, "site", {
    tsUtc: "2026-10-05T10:00:00.000Z",
    input: 1000,
    model: "/Users/you/models/X.gguf",
  });
  seedProject(env, "docs", { tsUtc: "2026-10-05T11:00:00.000Z", input: 1000, model: "mystery-model-9" });
  const registry = registryFor(fake);
  const init = await runWith(registry, ["map", "init", "--board-id", boardId, ...common(env)], env);
  assert.equal(init.code, 0, init.err);
  const published = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(published.code, 0, published.err);

  const wire = fake.wire.map((call) => call.bodyText).join("\n");
  assert.ok(wire.includes("mystery-model-9"), "control: an ordinary unknown id is on the wire");
  assert.ok(wire.includes("unknown-model"), "the guarded id is published under its stand-in");
  assert.ok(!wire.includes("X.gguf"));
  assert.ok(!wire.includes("/Users/you"));
  assert.ok(!(published.out + published.err).includes("X.gguf"));

  const reader = openReader(env.db);
  const stored = reader?.db.prepare("SELECT DISTINCT model FROM requests").all() ?? [];
  reader?.close();
  assert.ok(stored.some((r) => r.model === "/Users/you/models/X.gguf"));
});
