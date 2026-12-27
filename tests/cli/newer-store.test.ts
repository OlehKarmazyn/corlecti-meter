import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { syncCommand } from "../../src/cli/sync.js";
import { SCHEMA_VERSION } from "../../src/store/schema.js";
import { type Env, ingestFixtures, run, tempEnv } from "./rollup-helpers.js";

// After an update the new program brings the history up to its own schema, and until `meter install` the background job still
// runs the old copy. This program is that old copy here: the store says one schema more than it knows. It must write nothing,
// `status.json` above all: a fresh time on old figures would hide that nothing is read any more.

const SAID = `the history was made by a newer version of Meter (schema ${SCHEMA_VERSION + 1}, this one knows ${SCHEMA_VERSION}). Run \`npm i -g corlecti-meter@latest\`, then \`meter install\``;

function outgrow(env: Env): void {
  const db = new DatabaseSync(env.db);
  db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION + 1));
  db.close();
}

// the zone of the config: without one the run ends before the command, with one each stage meets the store itself
for (const zone of ["UTC", undefined]) {
  test(`the old copy's sync leaves status.json as it was (${zone ?? "no"} zone in the config)`, async () => {
    const env = tempEnv({ timezone: zone });
    mkdirSync(join(env.dir, ".claude", "projects"), { recursive: true });
    await ingestFixtures(env);
    const flags = ["--db", env.db, "--config", env.config];
    assert.equal((await run(["status", ...flags], env, "2026-10-09T12:00:00Z")).code, 0);
    const before = readFileSync(join(env.dir, "status.json"), "utf8");
    outgrow(env);

    // long after boot, whatever machine runs the test: a job just after boot reads nothing and says nothing
    const registry = [syncCommand({ uptimeSeconds: () => 86400 })];
    const result = await run(["sync", "--scheduled", ...flags], env, "2026-10-09T18:00:00Z", registry);

    assert.equal(result.code, 1);
    assert.ok(result.err.trimEnd().endsWith(SAID), result.err);
    assert.equal(readFileSync(join(env.dir, "status.json"), "utf8"), before);
  });
}

for (const argv of [
  ["status"],
  ["status", "--dry-run"],
  ["ingest", "--dry-run"],
  ["sync", "--dry-run"],
  ["publish", "--dry-run"],
  ["reprice", "--dry-run"],
  ["limits", "--dry-run"],
  ["query"],
  ["report"],
  ["projects"],
  ["dashboard", "--dry-run"],
]) {
  test(`meter ${argv.join(" ")} on a newer history: one clear sentence, exit 1, nothing written`, async () => {
    const env = tempEnv({ publish: { kind: "file", dir: "~/out" } });
    mkdirSync(join(env.dir, ".claude", "projects"), { recursive: true });
    writeFileSync(join(env.dir, ".claude", "history.jsonl"), "");
    await ingestFixtures(env);
    outgrow(env);
    const result = await run([...argv, "--db", env.db, "--config", env.config], env);
    assert.equal(result.code, 1, result.out + result.err);
    assert.ok(result.err.includes(SAID), result.err);
    assert.doesNotMatch(result.err, /\n\s+at /);
    assert.equal(existsSync(join(env.dir, "status.json")), false);
  });
}

test("meter doctor on a newer history still explains it as a check", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  outgrow(env);
  const result = await run(["doctor", "--dry-run", "--db", env.db, "--config", env.config], env);
  assert.equal(result.code, 0, result.err);
  assert.match(
    result.out,
    /! Reading them {9}the history was made by a newer version than this one\n +Fix: npm i -g corlecti-meter@latest\n/,
  );
});
