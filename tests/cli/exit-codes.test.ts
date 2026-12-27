import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { StatusObject } from "../../src/contract/status.js";
import { run, tempEnv } from "./rollup-helpers.js";

// A store that does not exist is a refusal before any work (exit 2), like publish and sync; `status` is the exception
// the menu bar relies on: it still writes zeros and exits 0.

test("query with no store exits 2 and prints nothing on stdout", async () => {
  const env = tempEnv();
  mkdirSync(join(env.dir, ".claude", "projects", "-work-a"), { recursive: true });
  writeFileSync(join(env.dir, ".claude", "projects", "-work-a", "s.jsonl"), "");
  const result = await run(["query", "--db", env.db, "--config", env.config], env);
  assert.equal(result.code, 2);
  assert.match(result.err, /logs are not read yet/);
  assert.equal(result.out, "");
  assert.equal(existsSync(env.db), false, "a read command creates no store");
});

test("report with no store exits 2 and prints nothing on stdout", async () => {
  const env = tempEnv();
  mkdirSync(join(env.dir, ".claude", "projects", "-work-a"), { recursive: true });
  writeFileSync(join(env.dir, ".claude", "projects", "-work-a", "s.jsonl"), "");
  const result = await run(["report", "--db", env.db, "--config", env.config], env);
  assert.equal(result.code, 2);
  assert.match(result.err, /logs are not read yet/);
  assert.equal(result.out, "");
  assert.equal(existsSync(env.db), false, "a read command creates no store");
});

test("status with no store keeps exit 0 and writes zeros with the warning no store", async () => {
  const env = tempEnv();
  const out = join(env.dir, "status.json");
  const result = await run(["status", "--db", env.db, "--config", env.config, "--out", out], env);
  assert.equal(result.code, 0, result.err);
  const status: StatusObject = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual(status.warnings, ["no store"]);
});

test("sync with a --root that is not a directory exits 2 like ingest, dry run and real", async () => {
  const env = tempEnv();
  const missing = join(env.dir, "no-such-folder");
  const args = ["--root", missing, "--db", env.db, "--config", env.config];
  const ingest = await run(["ingest", ...args], env);
  const dry = await run(["sync", "--dry-run", ...args], env);
  const real = await run(["sync", ...args], env);
  assert.equal(ingest.code, 2, ingest.err);
  assert.equal(dry.code, 2, dry.err);
  assert.equal(real.code, 2, real.err);
  assert.match(real.err, /is not a directory/);
});
