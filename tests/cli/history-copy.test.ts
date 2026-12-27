import assert from "node:assert/strict";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { Check } from "../../src/cli/checks.js";
import { doctorCommand } from "../../src/cli/doctor.js";
import { main } from "../../src/cli/index.js";
import { limitsCommand } from "../../src/cli/limits.js";
import { publishCommand } from "../../src/cli/publish.js";
import { restoreCommand } from "../../src/cli/restore.js";
import { status } from "../../src/cli/status.js";
import { readForPage, SYNC_REQUEST_FILE, syncCommand } from "../../src/cli/sync.js";
import { loadConfig } from "../../src/config/index.js";
import type { CopySeams } from "../../src/store/backup.js";
import { openStore } from "../../src/store/index.js";
import { INSTANCE_LOCK, withLock } from "../../src/store/lock.js";
import { recorder } from "../service/helpers.js";
import { toFormat10 } from "../store/old-store.js";

// The copies of the history as the commands make them: the last thing of a full sync, before a change of format, and what every
// command says when the store is gone. Temp folders, the synthetic logs, a fixed clock.

const LOGS = resolve("tests/fixtures/claude-code");

interface Env {
  dir: string;
  db: string;
  config: string;
  status: string;
  page: string;
  backups: string;
}

function tempEnv(config: Record<string, unknown> = {}): Env {
  const dir = mkdtempSync(join(tmpdir(), "meter-history-copy-"));
  const file = join(dir, "config.json");
  writeFileSync(
    file,
    JSON.stringify({ timezone: "UTC", claudeDir: LOGS, limits: { enabled: false }, ...config }),
  );
  mkdirSync(join(dir, "store"));
  return {
    dir,
    db: join(dir, "store", "m.db"),
    config: file,
    status: join(dir, "status.json"),
    page: join(dir, "dashboard.html"),
    backups: join(dir, "store", "backups"),
  };
}

async function run(argv: string[], env: Env, now: string, backup: CopySeams = {}) {
  let out = "";
  let err = "";
  const deps = { uptimeSeconds: () => 86400, backup };
  const code = await main(
    [...argv, "--db", env.db, "--config", env.config],
    {
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
      env: { HOME: env.dir, METER_LOCK_DIR: env.dir, METER_STATUS: env.status, METER_NOW: now },
    },
    [syncCommand(deps), publishCommand(deps), limitsCommand(), status],
  );
  return { code, out, err };
}

const copies = (env: Env): string[] => (existsSync(env.backups) ? readdirSync(env.backups).sort() : []);

/** The store after a sync, brought back to format 9: `source` and `plan_origin` are what format 10 added. */
function makeOld(env: Env): void {
  rmSync(env.backups, { recursive: true, force: true });
  const db = new DatabaseSync(env.db);
  toFormat10(db);
  db.exec("ALTER TABLE limit_snapshots DROP COLUMN source");
  db.exec("ALTER TABLE limit_snapshots DROP COLUMN plan_origin");
  db.exec("UPDATE meta SET value = '9' WHERE key = 'schema_version'");
  db.close();
}

const formatOf = (path: string): string => {
  const db = new DatabaseSync(path, { readOnly: true });
  const value = String(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value);
  db.close();
  return value;
};

/** A copying step that fails and counts how often it was tried. */
function failing(): { seams: CopySeams; tries: () => number } {
  let count = 0;
  return {
    tries: () => count,
    seams: {
      write: () => {
        count++;
        throw new Error("database or disk is full");
      },
    },
  };
}

const lines = (text: string): string[] => text.split("\n").filter((line) => line !== "");

test("two syncs make one copy, said on a line of its own before the last one", async () => {
  const env = tempEnv();
  const first = await run(["sync"], env, "2026-12-24T10:00:00Z");
  assert.equal(first.code, 0, first.err);
  assert.equal(first.err, "");
  const [said, last] = lines(first.out).slice(-2);
  assert.match(
    said ?? "",
    /^copied the history: .*\/backups\/m\.db\.weekly-2026-12-24T10-00-00Z \(\d+ [KM]B, \d+\.\d s\)$/,
  );
  assert.match(last ?? "", /^sync: started .*: ingest [\d.]+ s · page [\d.]+ s · status [\d.]+ s$/);
  const second = await run(["sync"], env, "2026-12-24T10:15:00Z");
  assert.doesNotMatch(second.out, /copied the history/);
  assert.deepEqual(copies(env), ["m.db.weekly-2026-12-24T10-00-00Z"]);
});

test("a dry run says where the copy would go, and makes no folder", async () => {
  const env = tempEnv();
  await run(["sync"], env, "2026-12-24T10:00:00Z");
  rmSync(env.backups, { recursive: true });
  const dry = await run(["sync", "--dry-run"], env, "2026-12-24T10:15:00Z");
  assert.equal(dry.code, 0, dry.err);
  assert.ok(
    dry.out.includes(`would copy the history to ${env.backups}/m.db.weekly-2026-12-24T10-15-00Z\n`),
    dry.out,
  );
  assert.equal(existsSync(env.backups), false);
});

test("the scheduled job between two full syncs makes no copy", async () => {
  const env = tempEnv();
  await run(["sync"], env, "2026-12-24T10:00:00Z");
  rmSync(env.backups, { recursive: true });
  const tick = await run(["sync", "--scheduled"], env, "2026-12-24T10:05:00Z");
  assert.deepEqual([tick.code, tick.out, tick.err], [0, "", ""]);
  assert.deepEqual(copies(env), []);
});

test("the reading behind Open dashboard makes one", async () => {
  const env = tempEnv();
  const io = {
    out: () => {},
    err: () => {},
    env: {
      HOME: env.dir,
      METER_LOCK_DIR: env.dir,
      METER_STATUS: env.status,
      METER_NOW: "2026-12-24T10:00:00Z",
    },
  };
  const config = loadConfig({ path: env.config, env: io.env, flags: { db: env.db } });
  assert.equal(await readForPage({ flags: { config: env.config }, args: [], config, io }), 0);
  assert.deepEqual(copies(env), ["m.db.weekly-2026-12-24T10-00-00Z"]);
});

test("a weekly copy that fails: one line, exit 1, status.json fresh; the job is silent for a day, a sync by hand tries", async () => {
  const env = tempEnv();
  await run(["sync"], env, "2026-12-01T10:00:00Z");
  const good = readFileSync(join(env.backups, "m.db.weekly-2026-12-01T10-00-00Z"));
  const broken = failing();
  const failed = await run(["sync"], env, "2026-12-24T10:00:00Z", broken.seams);
  assert.equal(failed.code, 1);
  assert.equal(failed.err, "copy of the history: database or disk is full; the last good copy stays\n");
  assert.equal(JSON.parse(readFileSync(env.status, "utf8")).generatedAt, "2026-12-24T10:00:00.000Z");
  assert.deepEqual(copies(env), ["m.db.failed", "m.db.weekly-2026-12-01T10-00-00Z"]);
  assert.deepEqual(readFileSync(join(env.backups, "m.db.weekly-2026-12-01T10-00-00Z")), good);

  const later = await run(["sync", "--scheduled"], env, "2026-12-24T11:00:00Z", broken.seams);
  assert.deepEqual([later.code, later.err, broken.tries()], [0, "", 1]);
  const byHand = await run(["sync"], env, "2026-12-24T11:15:00Z", broken.seams);
  assert.deepEqual([byHand.code, broken.tries()], [1, 2]);
  const nextDay = await run(["sync", "--scheduled"], env, "2026-12-25T11:30:00Z");
  assert.equal(nextDay.code, 0, nextDay.err);
  assert.deepEqual(copies(env), ["m.db.weekly-2026-12-01T10-00-00Z", "m.db.weekly-2026-12-25T11-30-00Z"]);
});

test("the first copy that fails does not speak of a good one", async () => {
  const env = tempEnv();
  const failed = await run(["sync"], env, "2026-12-24T10:00:00Z", failing().seams);
  assert.equal(failed.err, "copy of the history: database or disk is full; there is no copy yet\n");
});

test("a copy made beside one that holds more says so on one line, and that is no failure", async () => {
  const env = tempEnv();
  await run(["sync"], env, "2026-12-01T10:00:00Z");
  const db = new DatabaseSync(env.db);
  db.exec("DELETE FROM request_rows WHERE rowid IN (SELECT rowid FROM request_rows LIMIT 1)");
  db.close();
  writeFileSync(
    env.config,
    '{"timezone":"UTC","limits":{"enabled":false},"sources":{"claudeCode":{"enabled":false}}}',
  );
  const result = await run(["sync"], env, "2026-12-24T10:00:00Z");
  assert.equal(result.code, 0);
  assert.equal(
    result.err,
    "copy of the history: an older copy holds more, or is of another history: run `meter doctor`\n",
  );
  assert.equal(copies(env).length, 2);
});

test("an older store is copied, then brought up to date, and the run goes on", async () => {
  const env = tempEnv();
  await run(["sync"], env, "2026-12-24T10:00:00Z");
  makeOld(env);
  const result = await run(["sync"], env, "2026-12-24T12:00:00Z");
  assert.equal(result.code, 0, result.err);
  assert.equal(formatOf(env.db), "11");
  assert.deepEqual(copies(env), ["m.db.schema-9-2026-12-24T12-00-00Z", "m.db.weekly-2026-12-24T12-00-00Z"]);
  assert.equal(formatOf(join(env.backups, "m.db.schema-9-2026-12-24T12-00-00Z")), "9");
});

test("a dry run on an older store names the copy that would come first and changes nothing", async () => {
  const env = tempEnv();
  await run(["sync"], env, "2026-12-24T10:00:00Z");
  makeOld(env);
  const dry = await run(["sync", "--dry-run"], env, "2026-12-24T12:00:00Z");
  assert.ok(
    dry.out.includes(`would copy the history to ${env.backups}/m.db.schema-9-2026-12-24T12-00-00Z\n`),
    dry.out,
  );
  assert.equal(formatOf(env.db), "9");
  assert.equal(existsSync(env.backups), false);
});

test("an older store that cannot be copied: one attempt, one line, exit 1, nothing else is done; silent for an hour", async () => {
  const env = tempEnv();
  await run(["sync"], env, "2026-12-24T10:00:00Z");
  makeOld(env);
  const before = [readFileSync(env.status, "utf8"), readFileSync(env.page, "utf8")];
  const broken = failing();
  const said =
    "sync: no copy of the history could be made before its format changes: database or disk is full. Nothing is changed. Put that right, then run `meter sync`\n";

  const refused = await run(["sync", "--scheduled"], env, "2026-12-24T12:00:00Z", broken.seams);
  assert.deepEqual([refused.code, refused.out, refused.err, broken.tries()], [1, "", said, 1]);
  assert.deepEqual([readFileSync(env.status, "utf8"), readFileSync(env.page, "utf8")], before);
  assert.equal(formatOf(env.db), "9");

  const tick = await run(["sync", "--scheduled"], env, "2026-12-24T12:55:00Z", broken.seams);
  assert.deepEqual([tick.code, tick.out, tick.err, broken.tries()], [1, "", "", 1]);

  const byHand = await run(["sync"], env, "2026-12-24T12:56:00Z", broken.seams);
  assert.deepEqual([byHand.code, byHand.err, broken.tries()], [1, said, 2]);

  // "Sync now" is answered by one attempt, not by one at every tick from then on
  writeFileSync(join(env.dir, SYNC_REQUEST_FILE), "");
  await run(["sync", "--scheduled"], env, "2026-12-24T12:57:00Z", broken.seams);
  await run(["sync", "--scheduled"], env, "2026-12-24T13:02:00Z", broken.seams);
  assert.equal(broken.tries(), 3);

  const hourLater = await run(["sync", "--scheduled"], env, "2026-12-24T13:57:00Z");
  assert.equal(hourLater.code, 0, hourLater.err);
  assert.equal(formatOf(env.db), "11");
  assert.equal(copies(env).includes("m.db.failed"), false);
});

test("the limits-only run of the job brings an older store up to date first, with its copy", async () => {
  const env = tempEnv({ limits: { enabled: true } });
  await run(["sync"], env, "2026-12-24T10:00:00Z");
  makeOld(env);
  const refused = await run(["sync", "--scheduled"], env, "2026-12-24T10:05:00Z", failing().seams);
  assert.equal(refused.code, 1);
  const tick = await run(["sync", "--scheduled"], env, "2026-12-24T11:06:00Z");
  assert.equal(tick.code, 0, tick.err);
  assert.equal(formatOf(env.db), "11");
});

test("publish on an older store that cannot be copied: one attempt and one line for two targets", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-history-targets-"));
  const env = tempEnv({
    publish: [
      { name: "one", kind: "file", dir: join(dir, "one") },
      { name: "two", kind: "file", dir: join(dir, "two") },
    ],
  });
  await run(["sync", "--no-publish"], env, "2026-12-24T10:00:00Z");
  makeOld(env);
  const broken = failing();
  const refused = await run(["publish"], env, "2026-12-24T12:00:00Z", broken.seams);
  assert.equal(refused.code, 1);
  assert.equal(broken.tries(), 1);
  assert.equal(lines(refused.err).length, 1);
  assert.match(refused.err, /^publish: no copy of the history could be made before its format changes: /);
  assert.deepEqual(readdirSync(dir), []);
  const sync = await run(["sync"], env, "2026-12-24T12:01:00Z", broken.seams);
  assert.deepEqual([sync.code, broken.tries(), lines(sync.err).length], [1, 2, 1]);
});

test("a backups folder that is a link refuses the change of format, at every tick", async () => {
  const env = tempEnv();
  await run(["sync"], env, "2026-12-24T10:00:00Z");
  makeOld(env);
  symlinkSync(env.dir, env.backups);
  for (const now of ["2026-12-24T12:00:00Z", "2026-12-24T12:05:00Z"]) {
    const refused = await run(["sync", "--scheduled"], env, now);
    assert.match(refused.err, /changes: .*\/backups is a symbolic link\. Nothing is changed\./);
  }
  assert.equal(formatOf(env.db), "9");
});

for (const zone of ["UTC", undefined]) {
  for (const [state, make] of [
    ["missing", (db: string) => unlinkSync(db)],
    ["empty", (db: string) => writeFileSync(db, "")],
  ] as const) {
    test(`a store that is ${state} with a copy beside it: one line each, nothing written (${zone ?? "no"} zone in the config)`, async () => {
      const folder = mkdtempSync(join(tmpdir(), "meter-history-gone-"));
      const env = tempEnv({ timezone: zone, publish: { kind: "file", dir: join(folder, "out") } });
      await run(["sync", "--no-publish"], env, "2026-12-24T10:00:00Z");
      make(env.db);
      const before = [readFileSync(env.status, "utf8"), readFileSync(env.page, "utf8")];
      for (const argv of [
        ["sync"],
        ["sync", "--scheduled"],
        ["sync", "--dry-run"],
        ["publish"],
        ["publish", "--dry-run"],
        ["status"],
      ]) {
        const result = await run(argv, env, "2026-12-24T12:00:00Z");
        assert.equal(result.code, 1, argv.join(" "));
        assert.equal(result.out, "", argv.join(" "));
        assert.equal(lines(result.err).length, 1, result.err);
        assert.ok(
          result.err.includes(
            `the history is gone: ${env.db} is ${state}, and 1 copy of it is in ${env.backups}. Nothing is written. Run \`meter restore\``,
          ),
          result.err,
        );
      }
      assert.deepEqual([readFileSync(env.status, "utf8"), readFileSync(env.page, "utf8")], before);
      assert.equal(existsSync(env.db), state === "empty");
      if (state === "empty") assert.equal(statSync(env.db).size, 0);
      assert.deepEqual(readdirSync(folder), []);
    });
  }
}

test("a limit reading typed while the store is gone says that it is gone", async () => {
  const env = tempEnv({ limits: { enabled: true } });
  await run(["sync"], env, "2026-12-24T10:00:00Z");
  unlinkSync(env.db);
  let err = "";
  const code = await main(
    ["limits", "record", "40", "--window", "five_hour", "--db", env.db, "--config", env.config],
    {
      out: () => {},
      err: (text) => {
        err += text;
      },
      env: { HOME: env.dir, METER_LOCK_DIR: env.dir, METER_NOW: "2026-12-24T12:00:00Z" },
    },
  );
  assert.equal(code, 1);
  assert.match(err, /^error: the history is gone: /);
  assert.equal(existsSync(env.db), false);
});

test("a store put back by hand from its copy goes on where the copy ends", async () => {
  const env = tempEnv();
  await run(["sync"], env, "2026-12-24T10:00:00Z");
  unlinkSync(env.db);
  copyFileSync(join(env.backups, "m.db.weekly-2026-12-24T10-00-00Z"), env.db);
  const result = await run(["sync"], env, "2026-12-24T12:00:00Z");
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(copies(env), ["m.db.weekly-2026-12-24T10-00-00Z"]);
});

/** What `meter doctor` says about the history, and its exit code. */
async function doctor(env: Env, now: string) {
  let out = "";
  const code = await main(
    ["doctor", "--json", "--db", env.db, "--config", env.config],
    {
      out: (text) => {
        out += text;
      },
      err: () => {},
      env: { HOME: env.dir, METER_LOCK_DIR: env.dir, METER_STATUS: env.status, METER_NOW: now },
    },
    [
      doctorCommand({
        exec: recorder().exec,
        uid: 501,
        applications: [],
        managedSettings: join(env.dir, "managed.json"),
      }),
    ],
  );
  const { checks } = JSON.parse(out) as { checks: Check[] };
  const find = (id: string) => checks.find((check) => check.id === id) as Check;
  return { code, reading: find("reading"), copy: find("history-copy") };
}

/** `meter restore`, answered beforehand; its exit code. */
const restore = (env: Env, now: string): Promise<number> =>
  main(
    ["restore", "--yes", "--db", env.db, "--config", env.config],
    { out: () => {}, err: () => {}, env: { HOME: env.dir, METER_LOCK_DIR: env.dir, METER_NOW: now } },
    [restoreCommand()],
  );

const requestsIn = (path: string): number => {
  const db = new DatabaseSync(path, { readOnly: true });
  const n = Number(db.prepare("SELECT count(*) AS n FROM requests").get()?.n);
  db.close();
  return n;
};

/** Everything below the store's folder with its bytes. */
const bytesOf = (env: Env): Record<string, string> =>
  Object.fromEntries(
    readdirSync(join(env.dir, "store"), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path) => [path, readFileSync(path).toString("base64")]),
  );

test("doctor on a store that is gone writes nothing, and gives no command while a run holds the lock", async () => {
  const env = tempEnv();
  await run(["sync"], env, "2026-12-24T10:00:00Z");
  unlinkSync(env.db);
  const before = bytesOf(env);
  assert.equal((await doctor(env, "2026-12-24T12:00:00Z")).reading.fix, "meter restore");
  const held = await withLock(INSTANCE_LOCK, () => doctor(env, "2026-12-24T12:00:00Z"), { dir: env.dir });
  assert.equal(held.reading.fix, null);
  assert.equal(held.code, 1);
  assert.deepEqual(bytesOf(env), before);
});

test("doctor when no copy opens shows the folder", async () => {
  const env = tempEnv();
  mkdirSync(env.backups);
  writeFileSync(join(env.backups, "m.db.weekly-2026-12-01T10-00-00Z"), "no database");
  const found = await doctor(env, "2026-12-24T12:00:00Z");
  assert.equal(found.reading.fix, `open -R '${env.backups}'`);
});

test("an older Meter began an empty history: doctor offers the full copy, and is content after it was put back", async () => {
  const env = tempEnv();
  await run(["sync"], env, "2026-12-01T10:00:00Z");
  const rows = requestsIn(env.db);
  // what an older Meter does: it makes a new store and takes no notice of the copies
  rmSync(env.db);
  const aside = join(env.dir, "aside");
  renameSync(env.backups, aside);
  openStore(env.db).close();
  renameSync(aside, env.backups);
  const found = await doctor(env, "2026-12-02T12:00:00Z");
  assert.equal(found.copy.state, "fix");
  assert.match(
    found.copy.line,
    new RegExp(`holds ${rows} requests and 0 limit readings, the history 0 and 0\\.`),
  );
  assert.equal(found.copy.fix, "meter restore");
  assert.equal(await restore(env, "2026-12-02T12:00:30Z"), 0);
  assert.equal(requestsIn(env.db), rows);
  assert.equal((await doctor(env, "2026-12-02T12:01:00Z")).copy.state, "ok");
});

/** Fills the root page of a table with bytes that are none of SQLite's; the header and the other tables stay as they were. */
function breakTable(path: string, table: string): void {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const root = Number(db.prepare("SELECT rootpage FROM sqlite_master WHERE name = ?").get(table)?.rootpage);
  const size = Number(db.prepare("PRAGMA page_size").get()?.page_size);
  db.close();
  const bytes = readFileSync(path);
  bytes.fill(0xff, (root - 1) * size, root * size);
  writeFileSync(path, bytes);
}

test("a backups folder that cannot be listed never stops a healthy store: one line, exit 1, status.json fresh", async () => {
  const env = tempEnv();
  await run(["sync"], env, "2026-12-24T10:00:00Z");
  chmodSync(env.backups, 0);
  try {
    openStore(env.db).close();
    assert.equal((await run(["status"], env, "2026-12-24T11:00:00Z")).code, 0);
    const result = await run(["sync"], env, "2026-12-24T12:00:00Z");
    assert.equal(result.code, 1);
    assert.equal(lines(result.err).length, 1, result.err);
    assert.match(result.err, /^copy of the history: EACCES/);
    assert.doesNotMatch(result.err, /there is no copy yet/);
    assert.equal(JSON.parse(readFileSync(env.status, "utf8")).generatedAt, "2026-12-24T12:00:00.000Z");
    assert.equal((await doctor(env, "2026-12-24T12:01:00Z")).copy.fix, `open -R '${env.backups}'`);
  } finally {
    chmodSync(env.backups, 0o700);
  }
});

test("a store that is gone beside a folder that cannot be listed is still not replaced by an empty one", async () => {
  const env = tempEnv();
  await run(["sync"], env, "2026-12-24T10:00:00Z");
  unlinkSync(env.db);
  chmodSync(env.backups, 0);
  try {
    const result = await run(["sync"], env, "2026-12-24T12:00:00Z");
    assert.equal(result.code, 1);
    assert.match(result.err, /the history is gone: .* is missing, and its copies in .* cannot be listed\./);
    assert.equal(existsSync(env.db), false);
  } finally {
    chmodSync(env.backups, 0o700);
  }
});

test("a store with damaged pages gets the command that puts the copy back, not meter sync, also while no copy is due", async () => {
  const env = tempEnv();
  await run(["sync"], env, "2026-12-24T10:00:00Z");
  const rows = requestsIn(env.db);
  breakTable(env.db, "sessions");
  const failed = await run(["sync"], env, "2026-12-24T12:00:00Z");
  assert.equal(failed.code, 1);
  assert.match(failed.err, /malformed/);
  const found = await doctor(env, "2026-12-24T12:05:00Z");
  assert.match(found.reading.line, /^the history at .* is damaged/);
  assert.equal(found.reading.fix, "meter restore");
  assert.notEqual(found.copy.fix, "meter sync");
  assert.equal(await restore(env, "2026-12-24T12:06:00Z"), 0);
  assert.equal(requestsIn(env.db), rows);
  const synced = await run(["sync"], env, "2026-12-24T12:10:00Z");
  assert.equal(synced.code, 0, synced.err);
  assert.equal((await doctor(env, "2026-12-24T12:11:00Z")).copy.state, "ok");
});

test("of two equal copies the newer, broken on the disk, is named as damaged and the older one is offered", async () => {
  const env = tempEnv();
  await run(["sync"], env, "2026-12-10T10:00:00Z");
  await run(["sync"], env, "2026-12-24T10:00:00Z");
  const newer = join(env.backups, "m.db.weekly-2026-12-24T10-00-00Z");
  breakTable(newer, "sessions");
  unlinkSync(env.db);
  const { reading } = await doctor(env, "2026-12-24T12:00:00Z");
  assert.equal(reading.fix, "meter restore");
  assert.match(reading.line, /copy made 14 days ago.*m\.db\.weekly-2026-12-24T10-00-00Z is damaged/);
  assert.equal(await restore(env, "2026-12-24T12:01:00Z"), 0);
  assert.ok(requestsIn(env.db) > 0);
});

test("a copy that holds one limit reading more is a finding with both numbers of both", async () => {
  const env = tempEnv();
  await run(["sync"], env, "2026-12-24T10:00:00Z");
  const copy = new DatabaseSync(join(env.backups, "m.db.weekly-2026-12-24T10-00-00Z"));
  copy.exec(
    "INSERT INTO limit_snapshots (fetched_at, window, utilization) VALUES ('2026-12-01T10:00:00.000Z', 'five_hour', 4)",
  );
  copy.close();
  const rows = requestsIn(env.db);
  const found = await doctor(env, "2026-12-24T12:00:00Z");
  assert.equal(found.copy.state, "fix");
  assert.match(
    found.copy.line,
    new RegExp(`holds ${rows} requests and 1 limit reading, the history ${rows} and 0\\.`),
  );
  assert.equal(found.copy.fix, "meter restore");
});

test("a copy that fails for damaged pages of its own, beside a whole history, is still told as a copy that failed", async () => {
  const env = tempEnv();
  const write = (): never => {
    throw Object.assign(new Error("database disk image is malformed"), { errcode: 11 });
  };
  assert.equal((await run(["sync"], env, "2026-12-24T10:00:00Z", { write })).code, 1);
  const found = await doctor(env, "2026-12-24T10:05:00Z");
  assert.doesNotMatch(found.reading.line, /damaged/);
  assert.match(found.copy.line, /^could not be made: database disk image is malformed; there is none/);
  assert.equal(found.copy.fix, "meter sync");
});

test("a copy of the old format that is used again ends the note of the refusal before it", async () => {
  const env = tempEnv();
  await run(["sync"], env, "2026-12-24T10:00:00Z");
  makeOld(env);
  const old = readFileSync(env.db);
  await run(["sync"], env, "2026-12-24T11:00:00Z");
  writeFileSync(env.db, old);
  writeFileSync(
    join(env.backups, "m.db.failed"),
    '{"at":"2026-12-24T11:30:00Z","kind":"schema","reason":"database disk image is malformed"}',
  );
  assert.equal((await run(["sync"], env, "2026-12-24T12:00:00Z")).code, 0);
  assert.equal((await doctor(env, "2026-12-24T12:01:00Z")).copy.state, "ok");
});
