import assert from "node:assert/strict";
import { chmodSync, existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openStore } from "../../src/store/index.js";
import { ingestFixtures, run, tempEnv } from "./rollup-helpers.js";

// The history, `status.json` and the page say what a person works on: they are for the owner of the Mac account alone.

const modeOf = (path: string): number => statSync(path).mode & 0o777;

test("a new store and the files SQLite keeps beside it are readable by the owner alone", () => {
  const env = tempEnv();
  const store = openStore(env.db);
  assert.equal(modeOf(env.db), 0o600);
  assert.equal(modeOf(`${env.db}-wal`), 0o600);
  assert.equal(modeOf(`${env.db}-shm`), 0o600);
  store.close();
});

test("a store an older version left readable by others is closed to them when it is next written", () => {
  const env = tempEnv();
  openStore(env.db).close();
  chmodSync(env.db, 0o644);
  const store = openStore(env.db);
  assert.equal(modeOf(env.db), 0o600);
  assert.equal(modeOf(`${env.db}-wal`), 0o600);
  assert.equal(modeOf(`${env.db}-shm`), 0o600);
  store.close();
});

test("a database that is not the meter's keeps its mode", () => {
  const env = tempEnv();
  const db = new DatabaseSync(env.db);
  db.exec("CREATE TABLE theirs (a)");
  db.close();
  chmodSync(env.db, 0o644);
  assert.throws(() => openStore(env.db));
  assert.equal(modeOf(env.db), 0o644);
});

test("status.json and the page are readable by the owner alone, also in place of a file others could read", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const status = join(env.dir, "status.json");
  const page = join(env.dir, "page.html");
  for (const path of [status, page]) writeFileSync(path, "old", { mode: 0o644 });
  const shared = ["--db", env.db, "--config", env.config];
  assert.equal((await run(["status", "--out", status, ...shared], env)).code, 0);
  assert.equal((await run(["dashboard", "--out", page, ...shared], env)).code, 0);
  assert.equal(modeOf(status), 0o600);
  assert.equal(modeOf(page), 0o600);
  assert.ok(existsSync(env.db));
});
