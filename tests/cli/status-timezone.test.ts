import assert from "node:assert/strict";
import { test } from "node:test";
import { run, tempEnv } from "./rollup-helpers.js";

test("status.json carries the configured zone as timezone", async () => {
  const env = tempEnv({ timezone: "Europe/Kyiv" });
  const result = await run(["status", "--dry-run", "--db", env.db, "--config", env.config], env);
  assert.equal(result.code, 0, result.err);
  assert.equal((JSON.parse(result.out) as { timezone: string }).timezone, "Europe/Kyiv");
});
