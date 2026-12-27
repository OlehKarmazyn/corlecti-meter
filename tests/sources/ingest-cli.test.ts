import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { INSTANCE_LOCK, withLock } from "../../src/store/lock.js";

const FIXTURES = resolve("tests/fixtures/claude-code");

interface Result {
  code: number;
  out: string;
  err: string;
}

async function run(argv: string[], dir: string): Promise<Result> {
  let out = "";
  let err = "";
  const io = {
    out: (text: string) => {
      out += text;
    },
    err: (text: string) => {
      err += text;
    },
    env: { HOME: dir, METER_LOCK_DIR: dir },
  };
  const code = await main(argv, io);
  return { code, out, err };
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "meter-ingest-cli-"));
}

function rows(dbPath: string, table: string): number {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const n = Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
  db.close();
  return n;
}

test("ingest is listed in the usage text", async () => {
  const result = await run(["--help"], tempDir());
  assert.match(result.out, /meter ingest/);
});

test("ingest --json prints the sorted summary and the first run inserts the fixture requests", async () => {
  const dir = tempDir();
  const db = join(dir, "m.db");
  const result = await run(["ingest", "--root", FIXTURES, "--db", db, "--json"], dir);
  assert.equal(result.code, 0, result.err);
  const summary = JSON.parse(result.out);
  assert.deepEqual(Object.keys(summary), ["durationMs", "files", "inserted", "skippedLines", "updated"]);
  assert.equal(summary.files, 6);
  assert.equal(summary.inserted, 6);
  assert.equal(summary.updated, 0);
  assert.equal(summary.skippedLines, 4);
  assert.equal(typeof summary.durationMs, "number");
  assert.equal(rows(db, "requests"), 6);
});

test("a second ingest --json run reports inserted 0 and reads no file", async () => {
  const dir = tempDir();
  const db = join(dir, "m.db");
  await run(["ingest", "--root", FIXTURES, "--db", db, "--json"], dir);
  const second = await run(["ingest", "--root", FIXTURES, "--db", db, "--json"], dir);
  assert.equal(second.code, 0, second.err);
  assert.match(second.out, /"inserted":0/);
  assert.match(second.out, /"files":0/);
});

test("ingest without --root reads claudeDir from the config (HOME/.claude)", async () => {
  const dir = tempDir();
  mkdirSync(join(dir, ".claude"));
  cpSync(FIXTURES, join(dir, ".claude"), { recursive: true });
  const db = join(dir, "m.db");
  const result = await run(["ingest", "--db", db, "--json"], dir);
  assert.equal(result.code, 0, result.err);
  assert.equal(JSON.parse(result.out).files, 6);
});

test("ingest --dry-run prints counts and creates no database file", async () => {
  const dir = tempDir();
  const db = join(dir, "m.db");
  const result = await run(["ingest", "--root", FIXTURES, "--db", db, "--dry-run", "--json"], dir);
  assert.equal(result.code, 0, result.err);
  assert.equal(JSON.parse(result.out).inserted, 6);
  assert.equal(existsSync(db), false);
});

test("ingest --dry-run leaves an existing store unchanged and counts against its skip-list", async () => {
  const dir = tempDir();
  const db = join(dir, "m.db");
  await run(["ingest", "--root", FIXTURES, "--db", db, "--json"], dir);
  const dry = await run(["ingest", "--root", FIXTURES, "--db", db, "--dry-run", "--json"], dir);
  assert.equal(dry.code, 0, dry.err);
  assert.equal(JSON.parse(dry.out).files, 0);
  assert.equal(rows(db, "requests"), 6);
  assert.equal(rows(db, "files"), 6);
});

test("ingest --json output is deterministic apart from durationMs", async () => {
  const dir = tempDir();
  const db = join(dir, "m.db");
  const first = JSON.parse(
    (await run(["ingest", "--root", FIXTURES, "--db", db, "--dry-run", "--json"], dir)).out,
  );
  const second = JSON.parse(
    (await run(["ingest", "--root", FIXTURES, "--db", db, "--dry-run", "--json"], dir)).out,
  );
  assert.deepEqual({ ...first, durationMs: 0 }, { ...second, durationMs: 0 });
});

test("ingest prints a readable summary without --json", async () => {
  const dir = tempDir();
  const result = await run(["ingest", "--root", FIXTURES, "--db", join(dir, "m.db")], dir);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /inserted 6/);
});

test("ingest exits 1 and names the lock when another run holds it", async () => {
  const dir = tempDir();
  const result = await withLock(
    INSTANCE_LOCK,
    () => run(["ingest", "--root", FIXTURES, "--db", join(dir, "m.db")], dir),
    { dir },
  );
  assert.equal(result.code, 1);
  assert.match(result.err, /lock "meter"/);
});

test("ingest --dry-run takes no lock", async () => {
  const dir = tempDir();
  const result = await withLock(
    INSTANCE_LOCK,
    () => run(["ingest", "--root", FIXTURES, "--db", join(dir, "m.db"), "--dry-run"], dir),
    { dir },
  );
  assert.equal(result.code, 0, result.err);
});

test("ingest with a root that does not exist exits 2", async () => {
  const dir = tempDir();
  const result = await run(["ingest", "--root", join(dir, "nope"), "--db", join(dir, "m.db")], dir);
  assert.equal(result.code, 2);
  assert.match(result.err, /nope/);
});

test("ingest refuses a database that is not a corlecti-meter store (exit 1)", async () => {
  const dir = tempDir();
  const db = join(dir, "foreign.db");
  const foreign = new DatabaseSync(db);
  foreign.exec("CREATE TABLE other (x INTEGER)");
  foreign.close();
  const result = await run(["ingest", "--root", FIXTURES, "--db", db], dir);
  assert.equal(result.code, 1);
  assert.match(result.err, /not a corlecti-meter store/);
});

test("ingest does nothing and exits 0 when the claude-code source is disabled in the config", async () => {
  const dir = tempDir();
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ sources: { claudeCode: { enabled: false } } }));
  mkdirSync(join(dir, ".claude"));
  cpSync(FIXTURES, join(dir, ".claude"), { recursive: true });
  const db = join(dir, "m.db");
  const result = await run(["ingest", "--config", config, "--db", db, "--json"], dir);
  assert.equal(result.code, 0, result.err);
  assert.equal(JSON.parse(result.out).files, 0);
  assert.equal(existsSync(db), false);
});
