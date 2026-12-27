import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { doctorCommand } from "../../src/cli/doctor.js";
import { main } from "../../src/cli/index.js";
import { ingest } from "../../src/cli/ingest.js";
import { reprice } from "../../src/cli/reprice.js";
import { restoreCommand } from "../../src/cli/restore.js";
import { syncCommand } from "../../src/cli/sync.js";
import { weeklyCopy } from "../../src/store/backup.js";
import { openStore, upsertRequests } from "../../src/store/index.js";
import { compareSummary } from "../../src/store/summary.js";
import { toFormat10 } from "../store/old-store.js";

// What looks after the summary and the old copy: the weekly look of a full sync, `ingest --rebuild-summary`, the lines of
// `meter doctor`, and that no run removes the copy made before the format changed.

interface Env {
  dir: string;
  db: string;
  backups: string;
  config: string;
}

function env(): Env {
  const dir = mkdtempSync(join(tmpdir(), "meter-upkeep-"));
  mkdirSync(join(dir, "claude", "projects"), { recursive: true });
  const config = join(dir, "config.json");
  writeFileSync(
    config,
    JSON.stringify({ timezone: "UTC", claudeDir: join(dir, "claude"), limits: { enabled: false } }),
  );
  return { dir, db: join(dir, "m.db"), backups: join(dir, "backups"), config };
}

async function run(e: Env, argv: string[], now: string) {
  let out = "";
  let err = "";
  const code = await main(
    [...argv, "--db", e.db, "--config", e.config],
    {
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
      env: { HOME: e.dir, METER_LOCK_DIR: e.dir, METER_STATUS: join(e.dir, "status.json"), METER_NOW: now },
    },
    [
      ingest,
      reprice,
      restoreCommand(),
      // no program is started: every run of the doctor here is a dry one
      doctorCommand({
        exec: async () => ({ stdout: "" }),
        uid: 501,
        applications: [],
        managedSettings: join(e.dir, "managed.json"),
      }),
      syncCommand({ uptimeSeconds: () => 86400, spoolSettle: async () => {} }),
    ],
  );
  return { code, out, err };
}

function seed(e: Env, count = 2): void {
  const store = openStore(e.db);
  upsertRequests(
    store,
    Array.from({ length: count }, (_, i) => ({
      tsUtc: `2026-10-0${i + 1}T10:00:00.000Z`,
      tool: "claude_code",
      sessionId: "s1",
      model: "claude-opus-5-5",
      messageId: `m${i}`,
      requestKey: `r${i}`,
      input: 5,
    })),
  );
  store.close();
}

const sql = (e: Env, statement: string): void => {
  const db = new DatabaseSync(e.db);
  db.exec(statement);
  db.close();
};

const differing = (e: Env): number => {
  const db = new DatabaseSync(e.db);
  const rows = compareSummary(db);
  db.close();
  return rows;
};

const spoil = (e: Env): void => sql(e, "UPDATE usage_quarters SET input = input + 1");

const value = (e: Env, query: string): unknown => {
  const db = new DatabaseSync(e.db);
  const row = db.prepare(query).get();
  db.close();
  return row === undefined ? null : Object.values(row)[0];
};

test("ingest --rebuild-summary says how many rows differed and mends them; a dry run only says it", async () => {
  const e = env();
  seed(e);
  spoil(e);
  const dry = await run(e, ["ingest", "--rebuild-summary", "--dry-run"], "2026-10-03T10:00:00Z");
  assert.deepEqual(
    [dry.code, dry.out],
    [0, "dry run: 2 rows of the totals do not agree with the requests\n"],
  );
  assert.equal(differing(e), 2);
  const real = await run(e, ["ingest", "--rebuild-summary"], "2026-10-03T10:00:00Z");
  assert.equal(real.code, 0, real.err);
  assert.match(real.out, /^the totals were made again: 2 rows did not agree with the requests\n/);
  assert.equal(differing(e), 0);
  const again = await run(e, ["ingest", "--rebuild-summary"], "2026-10-03T11:00:00Z");
  assert.match(again.out, /^the totals were made again: they agreed with the requests\n/);
});

test("doctor names totals that do not agree with their requests, with the command that mends them", async () => {
  const e = env();
  seed(e);
  spoil(e);
  const got = await run(e, ["doctor", "--dry-run"], "2026-10-03T10:00:00Z");
  assert.match(
    got.out,
    /! Reading them +the totals do not agree with the requests they are made of\n +Fix: meter ingest --rebuild-summary\n/,
  );
});

test("a full sync compares once a week, mends, says so, and doctor shows it for a week", async () => {
  const e = env();
  seed(e);
  const first = await run(e, ["sync", "--no-publish"], "2026-10-03T10:00:00Z");
  assert.equal(first.code, 0, first.err);
  assert.doesNotMatch(first.out, /summary:/);
  spoil(e);
  const within = await run(e, ["sync", "--no-publish"], "2026-10-09T10:00:00Z");
  assert.doesNotMatch(within.out, /summary:/);
  assert.equal(differing(e), 2);
  const week = await run(e, ["sync", "--no-publish"], "2026-10-10T10:00:01Z");
  assert.match(
    week.out,
    /^summary: 2 rows of the totals did not agree with the requests and were made again; please report it$/m,
  );
  assert.equal(differing(e), 0);
  const seen = await run(e, ["doctor", "--dry-run"], "2026-10-12T10:00:02Z");
  assert.match(
    seen.out,
    /The totals did not agree with the requests \(2 rows\) and were made again 2 days ago: please report it\n/,
  );
  const later = await run(e, ["doctor", "--dry-run"], "2026-10-18T10:00:00Z");
  assert.doesNotMatch(later.out, /please report it/);
});

test("reprice leaves the summary as it is", async () => {
  const e = env();
  seed(e);
  const rows = (): unknown =>
    value(e, "SELECT group_concat(quarter || ' ' || requests || ' ' || input, ';') FROM usage_quarters");
  const before = rows();
  const got = await run(e, ["reprice"], "2026-10-03T10:00:00Z");
  assert.equal(got.code, 0, got.err);
  assert.equal(rows(), before);
  assert.equal(differing(e), 0);
});

/** A store of format 10, brought up to date by a sync: the copy made first is the only place the old format is in. */
async function updated(e: Env): Promise<string> {
  seed(e);
  const db = new DatabaseSync(e.db);
  toFormat10(db);
  db.close();
  const got = await run(e, ["sync", "--no-publish"], "2026-10-03T10:00:00Z");
  assert.equal(got.code, 0, got.err);
  assert.equal(value(e, "SELECT value FROM meta WHERE key = 'schema_version'"), "11");
  return "m.db.schema-10-2026-10-03T10-00-00Z";
}

test("no run removes the copy made before the format changed; after a month doctor names it and the command", async () => {
  const e = env();
  const copy = await updated(e);
  for (const now of ["2026-10-11", "2026-10-19", "2026-10-27", "2026-11-04", "2026-11-12"]) {
    const got = await run(e, ["sync", "--no-publish"], `${now}T10:00:00Z`);
    assert.equal(got.code, 0, got.err);
  }
  assert.ok(readdirSync(e.backups).includes(copy), readdirSync(e.backups).join(" "));
  const early = await run(e, ["doctor", "--dry-run"], "2026-10-20T10:00:00Z");
  assert.doesNotMatch(early.out, /before the new format/);
  const late = await run(e, ["doctor", "--dry-run"], "2026-11-12T11:00:00Z");
  assert.match(
    late.out,
    new RegExp(
      `The copy from before the new format \\(\\d+ [KM]B, 2026-10-03\\) keeps what no newer one does, the raw usage of each request: rm '[^']*/backups/${copy}' removes it`,
    ),
  );
  assert.doesNotMatch(late.out, /! Copy of the history/);
});

test("a copy of format 10 that was put back is copied again and brought up to date by the next sync", async () => {
  const e = env();
  seed(e);
  const db = new DatabaseSync(e.db);
  toFormat10(db);
  db.close();
  const made = weeklyCopy(e.db, { dryRun: false, patient: false }, { now: () => "2026-10-02T10:00:00Z" });
  assert.equal(made.state, "made");
  rmSync(e.db);
  const back = await run(e, ["restore", "--yes"], "2026-10-03T09:00:00Z");
  assert.equal(back.code, 0, back.err);
  assert.equal(value(e, "SELECT value FROM meta WHERE key = 'schema_version'"), "10");
  const got = await run(e, ["sync", "--no-publish"], "2026-10-03T10:00:00Z");
  assert.equal(got.code, 0, got.err);
  assert.ok(readdirSync(e.backups).includes("m.db.schema-10-2026-10-03T10-00-00Z"));
  assert.equal(value(e, "SELECT value FROM meta WHERE key = 'schema_version'"), "11");
  assert.equal(differing(e), 0);
});

test("a full sync gives back the free pages when more than half of the file is free", async () => {
  const e = env();
  seed(e);
  sql(
    e,
    "CREATE TABLE ballast (x); WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000) INSERT INTO ballast SELECT randomblob(2000) FROM n; DROP TABLE ballast",
  );
  const free = (): number => Number(value(e, "PRAGMA freelist_count"));
  assert.ok(free() > Number(value(e, "PRAGMA page_count")) / 2);
  const got = await run(e, ["sync", "--no-publish"], "2026-10-03T10:00:00Z");
  assert.equal(got.code, 0, got.err);
  assert.equal(free(), 0);
});
