import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { openStore, setMeta, upsertRequests } from "../../src/store/index.js";
import { INSTANCE_LOCK, withLock } from "../../src/store/lock.js";
import { recordFile } from "../../src/store/sources.js";
import { toFormat10 } from "../store/old-store.js";

// A history of an older format, met before a run that writes has brought it up to date: a command that shows a figure says what
// to do, a dry run of a sync says what would come first, and nothing is changed.

interface Env {
  dir: string;
  db: string;
  config: string;
}

/** A store of format 10 with one request, and a Claude Code folder with no logs in it. */
function older(): Env {
  const dir = mkdtempSync(join(tmpdir(), "meter-older-"));
  mkdirSync(join(dir, "claude", "projects"), { recursive: true });
  const config = join(dir, "config.json");
  writeFileSync(
    config,
    JSON.stringify({
      timezone: "UTC",
      claudeDir: join(dir, "claude"),
      publish: [{ name: "folder", kind: "file", dir: join(dir, "folder"), projects: "all" }],
    }),
  );
  const path = join(dir, "m.db");
  const store = openStore(path);
  ensurePricingVersion(store);
  setMeta(store, "last_ingest_at", "2026-10-01T11:00:00.000Z");
  recordFile(store, { path: "/logs/s1.jsonl", size: 1, mtime: 1 });
  upsertRequests(store, [
    {
      tsUtc: "2026-10-01T10:00:00.000Z",
      tool: "claude_code",
      sessionId: "s1",
      model: "claude-opus-5-5",
      messageId: "m1",
      requestKey: "r1",
      input: 5,
    },
  ]);
  store.close();
  const db = new DatabaseSync(path);
  toFormat10(db);
  db.close();
  return { dir, db: path, config };
}

async function run(env: Env, argv: string[]) {
  let out = "";
  let err = "";
  const code = await main([...argv, "--db", env.db, "--config", env.config], {
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    env: {
      HOME: env.dir,
      METER_LOCK_DIR: env.dir,
      METER_STATUS: join(env.dir, "status.json"),
      METER_NOW: "2026-10-02T10:00:00Z",
    },
  });
  return { code, out, err };
}

const SENTENCE =
  "the history has the format of an older version of Meter. Run `meter sync` once: it makes a copy of it first, then brings it up to date";

const formatOf = (path: string): unknown => {
  const db = new DatabaseSync(path, { readOnly: true });
  const value = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value;
  db.close();
  return value;
};

test("a command that shows figures refuses an older history in words, exit 1, and changes nothing", async () => {
  const env = older();
  const before = readFileSync(env.db);
  for (const argv of [
    ["query"],
    ["query", "--by", "folder"],
    ["report"],
    ["projects"],
    ["session", "abcdefgh"],
    ["status", "--dry-run"],
    ["dashboard", "--out", join(env.dir, "page.html"), "--dry-run"],
  ]) {
    const got = await run(env, argv);
    assert.equal(got.code, 1, `${argv.join(" ")}: ${got.out}${got.err}`);
    assert.ok(got.err.includes(SENTENCE), `${argv.join(" ")}: ${got.err}`);
    assert.doesNotMatch(got.out + got.err, /no such table/);
  }
  const publish = await run(env, ["publish", "--dry-run"]);
  assert.deepEqual([publish.code, publish.err], [1, `publish: ${SENTENCE}\n`]);
  assert.deepEqual(readFileSync(env.db), before);
});

test("while another run brings it up to date, the refusal says to wait", async () => {
  const env = older();
  const got = await withLock(INSTANCE_LOCK, () => run(env, ["query"]), { dir: env.dir });
  assert.deepEqual(
    [got.code, got.err],
    [1, "error: the history is being brought up to date. Run this again in a minute\n"],
  );
});

test("a dry run of a sync reads the logs, says that the new format comes first, and plans nothing after it", async () => {
  const env = older();
  const got = await run(env, ["sync", "--dry-run"]);
  assert.equal(got.code, 0, got.err);
  assert.equal(got.err, "");
  assert.match(
    got.out,
    /^would copy the history to .*\/backups\/m\.db\.schema-10-2026-10-02T10-00-00Z\nNo Claude Code logs found at [^\n]*\nwould bring the history to the new format first; what follows can be told after that\n$/,
  );
  assert.equal(formatOf(env.db), "10");
  assert.equal(existsSync(join(env.dir, "backups")), false);
});

test("a doctor reads an older history without an error of SQL", async () => {
  const env = older();
  const got = await run(env, ["doctor", "--all", "--dry-run"]);
  assert.doesNotMatch(got.out + got.err, /no such table/);
  assert.match(got.out, /^schema version: 10$/m);
  assert.match(got.out, /^ {2}requests: 1 rows$/m);
});
