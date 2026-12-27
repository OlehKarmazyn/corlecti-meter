import assert from "node:assert/strict";
import { chmodSync, cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { openReader } from "../../src/store/sources.js";

const FIXTURES = resolve("tests/fixtures/claude-code");

async function run(argv: string[], dir: string, now?: string): Promise<number> {
  const io = {
    out: () => {},
    err: () => {},
    env: { HOME: dir, METER_LOCK_DIR: dir, ...(now === undefined ? {} : { METER_NOW: now }) },
  };
  return main(argv, io);
}

function lastIngestAt(db: string): string | null {
  const reader = openReader(db);
  try {
    const row = reader?.db.prepare("SELECT value FROM meta WHERE key = 'last_ingest_at'").get();
    return row === undefined ? null : String(row.value);
  } finally {
    reader?.close();
  }
}

test("a real ingest stamps meta.last_ingest_at with the run time", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-last-ingest-"));
  const db = join(dir, "m.db");
  assert.equal(await run(["ingest", "--root", FIXTURES, "--db", db], dir, "2026-10-09T12:00:00Z"), 0);
  assert.equal(lastIngestAt(db), "2026-10-09T12:00:00.000Z");
});

test("a quiet second ingest (no file changed) still moves last_ingest_at", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-last-ingest-"));
  const db = join(dir, "m.db");
  await run(["ingest", "--root", FIXTURES, "--db", db], dir, "2026-10-09T12:00:00Z");
  await run(["ingest", "--root", FIXTURES, "--db", db], dir, "2026-10-16T08:30:00Z");
  assert.equal(lastIngestAt(db), "2026-10-16T08:30:00.000Z");
});

test("a dry run does not touch last_ingest_at and does not create a store", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-last-ingest-"));
  const db = join(dir, "m.db");
  await run(["ingest", "--root", FIXTURES, "--db", db, "--dry-run"], dir, "2026-10-09T12:00:00Z");
  assert.equal(openReader(db), null);
  await run(["ingest", "--root", FIXTURES, "--db", db], dir, "2026-10-09T12:00:00Z");
  await run(["ingest", "--root", FIXTURES, "--db", db, "--dry-run"], dir, "2026-12-01T00:00:00Z");
  assert.equal(lastIngestAt(db), "2026-10-09T12:00:00.000Z");
});

test("an invalid METER_NOW fails the ingest instead of stamping a bad time", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-last-ingest-"));
  const db = join(dir, "m.db");
  assert.equal(await run(["ingest", "--root", FIXTURES, "--db", db], dir, "not-a-date"), 1);
  assert.equal(lastIngestAt(db), null);
});

test("a run that exits 1 over an unreadable file does not stamp last_ingest_at", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-last-ingest-"));
  const root = join(dir, "claude");
  cpSync(FIXTURES, root, { recursive: true });
  chmodSync(join(root, "history.jsonl"), 0o000);
  const db = join(dir, "m.db");
  assert.equal(await run(["ingest", "--root", root, "--db", db], dir, "2026-10-09T12:00:00Z"), 1);
  assert.equal(lastIngestAt(db), null);
});

test("a later failing run leaves the earlier last_ingest_at as it was", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-last-ingest-"));
  const root = join(dir, "claude");
  cpSync(FIXTURES, root, { recursive: true });
  const db = join(dir, "m.db");
  assert.equal(await run(["ingest", "--root", root, "--db", db], dir, "2026-10-09T12:00:00Z"), 0);
  const added = join(root, "projects", "-vanished-app", "later.jsonl");
  writeFileSync(added, "{}\n");
  chmodSync(added, 0o000);
  assert.equal(await run(["ingest", "--root", root, "--db", db], dir, "2026-10-16T08:00:00Z"), 1);
  assert.equal(lastIngestAt(db), "2026-10-09T12:00:00.000Z");
});
