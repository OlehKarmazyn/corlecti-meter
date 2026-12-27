import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PricingVersionMismatchError } from "../../src/pricing/version.js";
import { openStore } from "../../src/store/index.js";
import { ingestFixtures, run, staleStorePrices, tempEnv } from "./rollup-helpers.js";

// A store that no ingest has filled (`meter limits` alone made it) has no price version yet: the first `meter ingest` stamps it. `meter reprice` is for a
// store that is stamped with an older table (and it flags a republish), so it is the wrong thing to tell a new store.

test("the error of an unstamped store names meter ingest, not meter reprice", () => {
  const message = new PricingVersionMismatchError("2026-10-08", null).message;
  assert.match(message, /store prices are version \(none\) but this build embeds 2026-10-08/);
  assert.match(message, /run `meter ingest`/);
  assert.ok(!message.includes("meter reprice"), message);
});

test("the error of a store stamped with an older table still names meter reprice", () => {
  const message = new PricingVersionMismatchError("2026-10-08", "1999-01-01").message;
  assert.match(message, /store prices are version 1999-01-01 but this build embeds 2026-10-08/);
  assert.match(message, /run `meter reprice`/);
  assert.ok(!message.includes("meter ingest"), message);
});

// Nothing was read into such a store, so there is nothing to price: these two take it as no store instead of refusing.
for (const argv of [["projects"], ["status"]]) {
  test(`meter ${argv[0]} on a store that no ingest has filled does not refuse over its prices`, async () => {
    const env = tempEnv();
    mkdirSync(join(env.dir, ".claude", "projects", "-work-a"), { recursive: true });
    writeFileSync(join(env.dir, ".claude", "projects", "-work-a", "s.jsonl"), "");
    openStore(env.db).close();
    const result = await run([...argv, "--db", env.db, "--config", env.config], env);
    assert.equal(result.code, 0, result.err);
    assert.doesNotMatch(result.err, /store prices are version/);
  });
}

test("meter query on a store stamped with an older table says meter reprice", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  staleStorePrices(env);
  const result = await run(["query", "--db", env.db, "--config", env.config], env);
  assert.notEqual(result.code, 0, result.out);
  assert.match(result.err, /run `meter reprice`/);
  assert.ok(!result.err.includes("meter ingest"), result.err);
});
