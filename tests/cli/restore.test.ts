import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, uptime } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { InputEnded } from "../../src/cli/ask.js";
import type { Check } from "../../src/cli/checks.js";
import { doctorCommand } from "../../src/cli/doctor.js";
import { main } from "../../src/cli/index.js";
import { type RestoreDeps, restoreCommand } from "../../src/cli/restore.js";
import { weeklyCopy } from "../../src/store/backup.js";
import { openStore, upsertRequests } from "../../src/store/index.js";
import { INSTANCE_LOCK, withLock } from "../../src/store/lock.js";
import { buildSummary } from "../../src/store/summary.js";
import { recorder } from "../service/helpers.js";

// `meter restore`: a copy of the history takes the place of the history, and every file that was there keeps a name. Temp
// folders with a space and a quote in the name, stores with made-up rows, a fixed clock.

interface Env {
  dir: string;
  store: string;
  db: string;
  config: string;
  backups: string;
  lock: string;
}

function tempEnv(): Env {
  const dir = mkdtempSync(join(tmpdir(), "meter-restore-"));
  const store = join(dir, "it's a store");
  mkdirSync(store);
  mkdirSync(join(dir, "lock"));
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ timezone: "UTC", claudeDir: join(dir, "none") }));
  const db = join(store, "m.db");
  return { dir, store, db, config, backups: join(store, "backups"), lock: join(dir, "lock", "meter.lock") };
}

/** Puts `requests` and `readings` rows into the store at `path`, which is made when it is not there. */
function add(path: string, requests: number, readings = 0): void {
  if (!existsSync(path)) openStore(path).close();
  const from = count(path);
  const store = openStore(path);
  upsertRequests(
    store,
    Array.from({ length: requests }, (_, i) => ({
      tsUtc: "2026-12-01T10:00:00.000Z",
      tool: "claude_code",
      sessionId: "s",
      model: "m",
      messageId: `m${from + i}`,
      requestKey: "r",
    })),
    "h",
  );
  store.close();
  const db = new DatabaseSync(path);
  const first = Number(db.prepare("SELECT count(*) AS n FROM limit_snapshots").get()?.n);
  for (let i = first; i < first + readings; i++)
    db.prepare(
      "INSERT INTO limit_snapshots (fetched_at, window, utilization) VALUES (?, 'five_hour', 4)",
    ).run(`2026-12-01T10:00:${String(i).padStart(2, "0")}.000Z`);
  db.close();
}

/** A statement by hand; one that takes requests away also makes the totals again, as every writer of the program does. */
function apply(db: DatabaseSync, sql: string): void {
  db.exec(sql);
  if (sql.includes("DELETE FROM request_rows")) buildSummary(db);
}

const change = (path: string, sql: string): void => {
  const db = new DatabaseSync(path);
  apply(db, sql);
  db.close();
};

/** One weekly copy of the store as it is now; its path. */
function copyAt(env: Env, now: string): string {
  const made = weeklyCopy(env.db, { dryRun: false, patient: false }, { now: () => now });
  assert.equal(made.state, "made");
  return join(env.backups, `m.db.weekly-${now.replaceAll(":", "-")}`);
}

/** Five requests in the copy of 1 December, `left` in the history. */
function shrunk(left = 2): Env & { copy: string } {
  const env = tempEnv();
  add(env.db, 5);
  const copy = copyAt(env, "2026-12-01T10:00:00Z");
  change(env.db, `DELETE FROM request_rows WHERE rowid > ${left}`);
  return { ...env, copy };
}

/** What a run that was killed leaves: `sql` is in the `-wal` alone, the file itself does not know of it. */
function killedWriter(path: string, sql: string): void {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA wal_autocheckpoint = 0");
  apply(db, sql);
  const kept = [path, `${path}-wal`, `${path}-shm`].map((file) => [file, readFileSync(file)] as const);
  db.close();
  for (const [file, bytes] of kept) writeFileSync(file, bytes);
}

const count = (path: string, table = "requests"): number => {
  const db = new DatabaseSync(path);
  assert.equal(db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
  const n = Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
  db.close();
  return n;
};

const names = (env: Env): string[] => readdirSync(env.store).sort();

/** Every file below the folder of the store with its bytes. */
const bytesOf = (env: Env): Record<string, string> =>
  Object.fromEntries(
    readdirSync(env.store, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path) => [path, readFileSync(path).toString("base64")]),
  );

const NOW = "2026-12-24T12:00:00Z";
const OLD = "m.db.old-2026-12-24T12-00-00Z";

async function run(argv: string[], env: Env, deps: RestoreDeps = {}, now = NOW) {
  let out = "";
  let err = "";
  const code = await main(
    [...argv, "--db", env.db, "--config", env.config],
    {
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
      env: { HOME: env.dir, METER_LOCK_DIR: join(env.dir, "lock"), METER_NOW: now },
    },
    [
      restoreCommand(deps),
      doctorCommand({
        exec: recorder().exec,
        uid: 501,
        applications: [],
        managedSettings: join(env.dir, "managed.json"),
      }),
    ],
  );
  return { code, out, err };
}

const restore = (env: Env, now = NOW) => run(["restore", "--yes"], env, {}, now);

async function doctor(env: Env): Promise<{ reading: Check; copy: Check }> {
  const { checks } = JSON.parse((await run(["doctor", "--json"], env)).out) as { checks: Check[] };
  const find = (id: string) => checks.find((check) => check.id === id) as Check;
  return { reading: find("reading"), copy: find("history-copy") };
}

const LOST = [
  ["gone", (db: string) => rmSync(db)],
  ["empty", (db: string) => writeFileSync(db, "")],
  [
    "damaged",
    (db: string) => {
      const bytes = readFileSync(db);
      bytes.fill(0xff, 100);
      writeFileSync(db, bytes);
    },
  ],
  [
    "without its first bytes",
    (db: string) => {
      const bytes = readFileSync(db);
      bytes.fill(0, 0, 100);
      writeFileSync(db, bytes);
    },
  ],
] as const;

for (const [name, spoil] of LOST) {
  test(`a history that is ${name}, with a -wal left: doctor names the command, it puts the copy back, the old files stay`, async () => {
    const env = shrunk(5);
    killedWriter(env.db, "DELETE FROM request_rows");
    spoil(env.db);
    const wal = readFileSync(`${env.db}-wal`);
    const store = existsSync(env.db) ? readFileSync(env.db) : null;
    assert.equal((await doctor(env)).reading.fix, "meter restore");

    const done = await restore(env);
    assert.equal(done.code, 0, done.err);
    assert.equal(statSync(env.db).mode & 0o777, 0o600);
    assert.equal(existsSync(`${env.db}-wal`), false);
    assert.deepEqual(readFileSync(join(env.store, `${OLD}-wal`)), wal);
    if (store !== null) assert.deepEqual(readFileSync(join(env.store, OLD)), store);
    assert.equal(count(env.db), 5);
    assert.equal(existsSync(env.copy), true);
    assert.equal((await doctor(env)).copy.state, "ok");
  });
}

test("a history that holds less than its copy: what it says, what it did, and doctor offers nothing after it", async () => {
  const env = shrunk();
  const found = await doctor(env);
  assert.equal(found.copy.fix, "meter restore");
  const done = await restore(env);
  assert.deepEqual([done.code, done.err], [0, ""]);
  assert.equal(
    done.out,
    `This will put back the copy of the history made 23 days ago, with 5 requests and 0 limit readings:

  from  ${env.copy}
  to    ${env.db}

The history there now holds 2 requests and 0 limit readings. It is moved aside, nothing is deleted.
What the copy does not hold goes aside with it, all that was recorded after 2026-12-01 10:00 UTC included: meter sync reads again what the logs still hold; limit readings are in no log, so it does not bring them back.

Put back: ${env.db}
Moved aside: ${join(env.store, OLD)}
Next: meter sync. It reads again what Claude Code's logs still hold. The limit readings recorded after 2026-12-01 10:00 UTC are only in the files moved aside: keep those as long as you may want them.
`,
  );
  assert.deepEqual(names(env), ["backups", "m.db", OLD]);
  assert.equal(count(join(env.store, OLD)), 2);
  assert.equal(existsSync(env.lock), false);
  const after = await doctor(env);
  assert.deepEqual([after.copy.state, after.copy.fix], ["ok", null]);
  const again = await restore(env);
  assert.deepEqual([again.code, again.err], [0, ""]);
  assert.match(again.out, /^Nothing to put back: no copy holds more than the history\./);
});

test("a dry run says the same and writes nothing", async () => {
  const env = shrunk();
  const before = bytesOf(env);
  const dry = await run(["restore", "--dry-run"], env, {
    ask: () => assert.fail("a dry run asks nothing"),
  });
  assert.equal(dry.code, 0, dry.err);
  assert.match(dry.out, /^This would put back the copy of the history made 23 days ago/);
  assert.match(dry.out, /\nThis was a dry run: nothing is changed\.\n$/);
  assert.deepEqual(bytesOf(env), before);
  assert.deepEqual(readdirSync(join(env.dir, "lock")), []);
});

test("it asks for one yes: n, Enter and the end of the input change nothing", async () => {
  const env = shrunk();
  const before = bytesOf(env);
  const no = await run(["restore"], env, { ask: async () => "n" });
  assert.equal(no.code, 0);
  assert.match(no.out, /\nNothing is changed\.\n$/);

  const typed = ["", "no"];
  const enter = await run(["restore"], env, { ask: async () => typed.shift() as string });
  assert.match(enter.out, /Type y or n\.\n/);
  assert.deepEqual(typed, []);

  const ended = await run(["restore"], env, {
    ask: async () => {
      throw new InputEnded();
    },
  });
  assert.equal(ended.code, 2);
  assert.match(ended.err, /^restore: the input ended before an answer\. Nothing is changed\./);
  assert.deepEqual(bytesOf(env), before);

  assert.equal((await run(["restore"], env, { ask: async () => "y" })).code, 0);
  assert.equal(count(env.db), 5);
});

test("a history that a run wrote while the question stood there: nothing is moved, and the answer is asked for again", async () => {
  const env = shrunk();
  const late = await run(["restore"], env, {
    ask: async () => {
      add(env.db, 1);
      return "y";
    },
  });
  assert.equal(late.code, 1);
  assert.match(
    late.err,
    /^restore: the history changed since the question\. Nothing is changed\. Run meter restore again\n$/,
  );
  assert.equal(count(env.db), 3);
  assert.deepEqual(names(env), ["backups", "m.db"]);
});

test("a copy with more limit readings and fewer requests is named with all four numbers and never offered", async () => {
  const env = tempEnv();
  add(env.db, 2, 3);
  copyAt(env, "2026-12-01T10:00:00Z");
  change(env.db, "DELETE FROM limit_snapshots");
  add(env.db, 4, 1);
  const { copy } = await doctor(env);
  assert.deepEqual([copy.state, copy.fix], ["info", null]);
  assert.match(copy.line, /holds 2 requests and 3 limit readings, the history 6 and 1\./);
  const before = bytesOf(env);
  const none = await restore(env);
  assert.equal(none.code, 0);
  assert.match(none.out, /^Nothing to put back/);
  assert.match(none.out, /holds 2 requests and 3 limit readings, the history 6 and 1\./);
  assert.deepEqual(bytesOf(env), before);
});

test("the better copy is damaged: the one with more limit readings alone does not take its place", async () => {
  const env = tempEnv();
  add(env.db, 2, 3);
  copyAt(env, "2026-12-01T10:00:00Z");
  add(env.db, 6);
  const better = copyAt(env, "2026-12-10T10:00:00Z");
  change(env.db, "DELETE FROM request_rows WHERE rowid > 4; DELETE FROM limit_snapshots");
  // a page that counting the rows does not read
  const look = new DatabaseSync(better, { readOnly: true });
  const page = Number(
    look.prepare("SELECT rootpage FROM sqlite_master WHERE name = 'events'").get()?.rootpage,
  );
  look.close();
  const bytes = readFileSync(better);
  bytes.fill(0xff, (page - 1) * 4096, page * 4096);
  writeFileSync(better, bytes);
  // the damage must be one that opening alone does not find
  const { copy } = await doctor(env);
  assert.equal(copy.fix, `open -R '${env.backups.replace("'", "'\\''")}'`);
  const none = await restore(env);
  assert.equal(none.code, 1);
  assert.match(none.err, /m\.db\.weekly-2026-12-10T10-00-00Z is damaged/);
  assert.equal(count(env.db), 4);
});

test("a copy with more requests and fewer limit readings is offered, and the line says that those readings go aside", async () => {
  const env = shrunk();
  add(env.db, 0, 3);
  const said = /goes aside with it \(at least 3 limit readings\)/;
  assert.match((await doctor(env)).copy.line, said);
  const done = await restore(env);
  assert.equal(done.code, 0, done.err);
  assert.match(done.out, said);
  assert.equal(count(join(env.store, OLD), "limit_snapshots"), 3);
  assert.equal((await doctor(env)).copy.fix, null);
});

test("--from puts back a poorer copy after saying what is lost, and refuses what is no copy of this history's", async () => {
  const env = tempEnv();
  add(env.db, 2);
  const poorer = copyAt(env, "2026-12-01T10:00:00Z");
  add(env.db, 4, 2);
  const elsewhere = join(env.dir, "other.db");
  add(elsewhere, 9);
  for (const path of [elsewhere, env.db, join(env.backups, "nothing")]) {
    const refused = await run(["restore", "--yes", "--from", path], env);
    assert.equal(refused.code, 2, path);
    assert.match(refused.err, /is not one of the copies in .*backups\. Nothing is changed\./);
  }
  const done = await run(["restore", "--yes", "--from", poorer], env);
  assert.equal(done.code, 0, done.err);
  assert.match(done.out, /goes aside with it \(at least 4 requests and 2 limit readings\)/);
  assert.equal(count(env.db), 2);
  assert.equal(count(join(env.store, OLD)), 6);
});

test("a copy that is damaged, or of a newer format than this program knows, moves nothing", async () => {
  const env = shrunk();
  change(env.copy, "PRAGMA journal_mode = DELETE; UPDATE meta SET value = '99' WHERE key = 'schema_version'");
  const newer = await run(["restore", "--yes", "--from", env.copy], env);
  assert.equal(newer.code, 1);
  assert.match(newer.err, /made by a newer version of Meter/);
  assert.match((await restore(env)).out, /^Nothing to put back/);

  const bytes = readFileSync(env.copy);
  bytes.fill(0xff, 5000);
  writeFileSync(env.copy, bytes);
  const damaged = await run(["restore", "--yes", "--from", env.copy], env);
  assert.equal(damaged.code, 1);
  assert.match(damaged.err, /is damaged\. Nothing is changed\n$/);
  assert.deepEqual(names(env), ["backups", "m.db"]);
  assert.equal(count(env.db), 2);
});

test("only copies of a newer format beside a history that is gone: doctor names the update", async () => {
  const env = shrunk();
  change(env.copy, "PRAGMA journal_mode = DELETE; UPDATE meta SET value = '99' WHERE key = 'schema_version'");
  rmSync(env.db);
  const { reading } = await doctor(env);
  assert.match(reading.line, /Its copies were made by a newer version than this one/);
  assert.equal(reading.fix, "npm i -g corlecti-meter@latest");
  assert.equal((await restore(env)).code, 1);
});

test("a run that holds the lock is respected and not waited for", async () => {
  const env = shrunk();
  const before = bytesOf(env);
  await withLock(
    INSTANCE_LOCK,
    async () => {
      const held = readFileSync(env.lock, "utf8");
      for (const argv of [
        ["restore", "--yes"],
        ["restore", "--dry-run"],
      ]) {
        const refused = await run(argv, env);
        assert.equal(refused.code, 1);
        assert.equal(
          refused.err,
          "restore: another meter run is in progress. Nothing is changed. Run meter restore again when it has ended\n",
        );
      }
      assert.equal(readFileSync(env.lock, "utf8"), held);
    },
    { dir: join(env.dir, "lock") },
  );
  assert.deepEqual(bytesOf(env), before);
});

test("a run that takes the lock while the question stands there is respected too", async () => {
  const env = shrunk();
  const before = bytesOf(env);
  // a process of another user, which may not be signalled, is alive: number 1
  const token = `1 ${Math.round((Date.now() / 1000 - uptime()) / 60)}`;
  const refused = await run(["restore"], env, {
    ask: async () => {
      writeFileSync(env.lock, token);
      return "y";
    },
  });
  assert.equal(refused.code, 1);
  assert.match(refused.err, /another meter run is in progress/);
  assert.equal(readFileSync(env.lock, "utf8"), token);
  assert.deepEqual(bytesOf(env), before);
});

test("a lock from before a restart whose number lives again does not stop it", async () => {
  const env = shrunk();
  rmSync(env.db);
  writeFileSync(env.lock, `${process.pid} 1000`);
  const done = await restore(env);
  assert.equal(done.code, 0, done.err);
  assert.equal(count(env.db), 5);
  assert.equal(existsSync(env.lock), false);
});

test("the folder of the lock is not there: it is made", async () => {
  const env = shrunk();
  rmSync(env.db);
  rmSync(join(env.dir, "lock"), { recursive: true });
  const done = await restore(env);
  assert.equal(done.code, 0, done.err);
  assert.equal(count(env.db), 5);
});

test("a disk that fills up in the middle of the copy: nothing is moved and no half copy stays", async () => {
  const env = shrunk();
  const before = bytesOf(env);
  const full = await run(["restore", "--yes"], env, {
    seams: {
      copy: (_, to) => {
        writeFileSync(to, "half");
        throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      },
    },
  });
  assert.equal(full.code, 1);
  assert.equal(full.err, "restore: ENOSPC: no space left on device. Nothing is changed\n");
  assert.deepEqual(bytesOf(env), before);
});

test("a copy that comes out other than it went in is not put in place", async () => {
  const env = shrunk();
  const before = bytesOf(env);
  const wrong = await run(["restore", "--yes"], env, {
    seams: { copy: (_, to) => add(to, 1) },
  });
  assert.equal(wrong.code, 1);
  assert.match(wrong.err, /does not hold what .* Nothing is changed\n$/);
  assert.deepEqual(bytesOf(env), before);
});

test("a step that fails after the history was moved: where every file is, and the next run ends it", async () => {
  const env = shrunk();
  const failed = await run(["restore", "--yes"], env, {
    seams: {
      step: (name) => {
        if (name === "store aside") throw new Error("EIO: i/o error");
      },
    },
  });
  assert.equal(failed.code, 1);
  assert.equal(
    failed.err,
    `restore: EIO: i/o error. The copy is not put back yet, and nothing is lost: ${join(env.store, OLD)}. Run meter restore again\n`,
  );
  assert.equal((await doctor(env)).reading.fix, "meter restore");
  const done = await restore(env, "2026-12-24T12:05:00Z");
  assert.equal(done.code, 0, done.err);
  assert.equal(count(env.db), 5);
  assert.equal(count(join(env.store, OLD)), 2);
});

test("names that are taken are left alone: the old files get the next free one", async () => {
  const env = shrunk();
  writeFileSync(join(env.store, `${OLD}-wal`), "mine");
  writeFileSync(`${env.db}.new`, "mine too");
  const done = await restore(env);
  assert.equal(done.code, 0, done.err);
  assert.equal(readFileSync(join(env.store, `${OLD}-wal`), "utf8"), "mine");
  assert.equal(readFileSync(join(env.store, "m.db.old-2026-12-24T12-00-01Z-new"), "utf8"), "mine too");
  assert.equal(count(join(env.store, "m.db.old-2026-12-24T12-00-01Z")), 2);
});

const RESTORE = pathToFileURL(resolve("build/test/src/store/restore.js")).href;
const STEPS = ["copied", "proven", "wal kept", "store aside", "wal aside", "shm aside", "in place"];

for (const step of STEPS) {
  test(`killed at the step "${step}": nothing is lost, the next command goes on, and the old history keeps its last writes`, async () => {
    const env = shrunk(5);
    killedWriter(env.db, "DELETE FROM request_rows WHERE rowid > 2");
    const before = [env.db, `${env.db}-wal`].map((path) => readFileSync(path).toString("base64"));
    const child = spawnSync(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        "--input-type=module",
        "-e",
        `import { putBack } from ${JSON.stringify(RESTORE)};
         const [db, copy, at] = process.argv.slice(1);
         putBack(db, copy, ${JSON.stringify(NOW)}, { step: (name) => { if (name === at) process.kill(process.pid, "SIGKILL"); } });`,
        env.db,
        env.copy,
        step,
      ],
      { encoding: "utf8" },
    );
    assert.equal(child.signal, "SIGKILL", child.stderr);
    const left = Object.values(bytesOf(env));
    for (const bytes of before) assert.ok(left.includes(bytes));

    const found = await doctor(env);
    if (step === "in place") assert.equal(found.copy.state, "ok");
    else assert.equal(found.reading.fix ?? found.copy.fix, "meter restore");
    const done = await restore(env, "2026-12-24T12:05:00Z");
    assert.equal(done.code, 0, done.err);
    assert.equal(count(env.db), 5);
    const old = names(env).filter((name) => /\.old-[^-]+-\d\d-\d\dT[\d-]+Z$/.test(name));
    assert.equal(old.length, 1, names(env).join(" "));
    assert.equal(count(join(env.store, old[0] as string)), 2);
  });
}

test("two at once: one puts the copy back, and the store is there at the end", async () => {
  const env = shrunk();
  const started = [1, 2, 3].map(
    () =>
      new Promise<number | null>((done) => {
        spawn(
          process.execPath,
          [
            "--disable-warning=ExperimentalWarning",
            resolve("build/test/src/cli.js"),
            "restore",
            "--yes",
            "--db",
            env.db,
            "--config",
            env.config,
          ],
          {
            env: { HOME: env.dir, METER_LOCK_DIR: join(env.dir, "lock"), PATH: "/usr/bin:/bin" },
            stdio: "ignore",
          },
        ).on("close", done);
      }),
  );
  const codes = await Promise.all(started);
  assert.ok(codes.includes(0), codes.join(" "));
  assert.equal(count(env.db), 5);
  assert.equal(names(env).filter((name) => name.includes(".old-")).length, 1, names(env).join(" "));
});

test("killed with copies behind a link: the next sync or reader begins no new history", async () => {
  const env = shrunk();
  renameSync(env.backups, join(env.dir, "elsewhere"));
  symlinkSync(join(env.dir, "elsewhere"), env.backups);
  renameSync(env.db, join(env.store, OLD));
  writeFileSync(`${env.db}.new`, "half");
  assert.throws(() => openStore(env.db), /the history is gone/);
  assert.equal((await restore(env)).code, 0);
  assert.equal(count(env.db), 5);
});

test("the program itself: no input is no yes, and the page of help names the flags", () => {
  const env = shrunk();
  const before = bytesOf(env);
  const meter = (...argv: string[]) =>
    spawnSync(
      process.execPath,
      [resolve("build/test/src/cli.js"), ...argv, "--db", env.db, "--config", env.config],
      { env: { HOME: env.dir, METER_LOCK_DIR: join(env.dir, "lock") }, input: "", encoding: "utf8" },
    );
  const ended = meter("restore");
  assert.equal(ended.status, 2, ended.stderr);
  assert.match(ended.stderr, /the input ended before an answer/);
  assert.equal(meter("restore", "--json").status, 2);
  assert.match(meter("restore", "--help").stdout, /flags: --from <value> {2}--yes/);
  assert.deepEqual(bytesOf(env), before);
});

test("copies behind a link can be put back, and a folder that cannot be listed is said", async () => {
  const env = shrunk();
  const real = join(env.dir, "elsewhere");
  renameSync(env.backups, real);
  symlinkSync(real, env.backups);
  assert.equal((await restore(env)).code, 0);
  assert.equal(count(env.db), 5);

  const shut = shrunk();
  chmodSync(shut.backups, 0);
  try {
    const refused = await restore(shut);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /^restore: .*backups cannot be opened by this user\. Nothing is changed\n$/);
  } finally {
    chmodSync(shut.backups, 0o700);
  }
});

test("no history and no copy: there is nothing to put back, and no file is made", async () => {
  const env = tempEnv();
  const none = await restore(env);
  assert.equal(none.code, 1);
  assert.match(none.err, /^restore: there is no copy of the history in .*backups\. Nothing is changed\n$/);
  assert.deepEqual(names(env), []);
});

const NO_LOG =
  /meter sync reads again what the logs still hold; limit readings are in no log, so it does not bring them back/;

test("a new history that an older Meter began: its limit readings go aside, and doctor and restore say so before", async () => {
  const env = tempEnv();
  add(env.db, 5, 3);
  copyAt(env, "2026-12-01T10:00:00Z");
  rmSync(env.db);
  // another name of a history, as an older Meter makes it beside the copies
  add(join(env.dir, "new.db"), 2, 2);
  renameSync(join(env.dir, "new.db"), env.db);
  const dry = await run(["restore", "--dry-run"], env);
  const { copy } = await doctor(env);
  assert.equal(copy.fix, "meter restore");
  for (const said of [dry.out, copy.line]) {
    assert.match(said, /another history than the copy's, so all of it goes aside/);
    assert.match(said, NO_LOG);
  }
  const done = await restore(env);
  assert.match(
    done.out,
    /limit readings recorded after 2026-12-01 10:00 UTC are only in the files moved aside/,
  );
  assert.doesNotMatch(done.out, /delete the files/);
});

test("the same history went on after the copy, and lost more than it gained: what is newer goes aside", async () => {
  const env = tempEnv();
  add(env.db, 5, 3);
  copyAt(env, "2026-12-01T10:00:00Z");
  change(env.db, "DELETE FROM request_rows; DELETE FROM limit_snapshots");
  add(env.db, 2, 2);
  const dry = await run(["restore", "--dry-run"], env);
  for (const said of [dry.out, (await doctor(env)).copy.line]) {
    assert.match(said, /all that was recorded after 2026-12-01 10:00 UTC included/);
    assert.match(said, NO_LOG);
  }
});

/** Overwrites the first page of a table; opening the store and counting other tables still works. */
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

test("a damaged history whose rows can still be counted: both numbers, what goes aside, and the first run does it", async () => {
  const env = tempEnv();
  add(env.db, 5, 1);
  copyAt(env, "2026-12-01T10:00:00Z");
  add(env.db, 6, 3);
  breakTable(env.db, "sessions");
  // the note a sync leaves that met the damage
  writeFileSync(
    join(env.backups, "m.db.failed"),
    '{"at":"2026-12-24T11:00:00Z","kind":"damage","reason":"the history is damaged","damaged":true}',
  );
  assert.equal(existsSync(`${env.db}-wal`), false);
  // no doctor and no dry run before: either would leave a -wal of 0 bytes
  const done = await restore(env);
  assert.deepEqual([done.code, done.err], [0, ""]);
  assert.match(done.out, /is damaged; 11 requests and 4 limit readings in it can still be counted\./);
  assert.match(done.out, /\(at least 6 requests and 3 limit readings\)/);
  assert.match(done.out, NO_LOG);
  assert.equal(count(env.db), 5);
});

test("a -wal of 0 bytes that appears after the look is no change of the history", async () => {
  const env = shrunk();
  const done = await run(["restore"], env, {
    ask: async () => {
      writeFileSync(`${env.db}-wal`, "");
      return "y";
    },
  });
  assert.equal(done.code, 0, done.err);
  assert.equal(count(env.db), 5);
});

test("a history this user may not open is not called damaged: nothing is moved, and no copy is offered", async () => {
  const env = tempEnv();
  add(env.db, 2);
  copyAt(env, "2026-12-01T10:00:00Z");
  add(env.db, 7);
  chmodSync(env.db, 0);
  const refused = await restore(env);
  const { reading, copy } = await doctor(env);
  chmodSync(env.db, 0o600);
  assert.equal(refused.code, 1);
  assert.match(
    refused.err,
    /^restore: this user may not open .*m\.db, which may be whole\. It belongs to you/,
  );
  assert.match(refused.err, /chmod 600 '.*m\.db'\. Nothing is changed\n$/);
  assert.doesNotMatch(refused.err + reading.line, /damaged/);
  assert.match(reading.fix ?? "", /^open -R '/);
  assert.equal(copy.fix, null);
  assert.deepEqual(names(env), ["backups", "m.db"]);
  assert.equal(count(env.db), 9);
});

test("a history that is a link to a disk that is not connected: restore refuses, and nothing begins a new one through it", async () => {
  const env = shrunk();
  const disk = join(env.dir, "disk");
  mkdirSync(disk);
  renameSync(env.db, join(disk, "far.db"));
  symlinkSync(join(disk, "far.db"), env.db);
  assert.equal(count(env.db), 2);
  renameSync(join(disk, "far.db"), join(env.dir, "unplugged.db"));

  const refused = await restore(env);
  assert.equal(refused.code, 1);
  assert.match(
    refused.err,
    /is a link to .*far\.db, which is not there\. Connect that disk, or remove the link\. Nothing is changed\n$/,
  );
  assert.match((await doctor(env)).reading.fix ?? "", /^open -R '/);
  assert.throws(() => openStore(env.db), /is a link to .*far\.db, which is not there/);
  rmSync(env.backups, { recursive: true });
  assert.throws(() => openStore(env.db), /is a link to .*far\.db, which is not there/);
  assert.equal(lstatSync(env.db).isSymbolicLink(), true);
  assert.deepEqual(readdirSync(disk), []);
});

test("while the last copy could not be made, doctor still says that a copy holds more", async () => {
  const env = shrunk();
  writeFileSync(
    join(env.backups, "m.db.failed"),
    '{"at":"2026-12-24T11:00:00Z","kind":"weekly","reason":"needs 3 GB free, 1 GB is"}',
  );
  const { copy } = await doctor(env);
  assert.match(copy.line, /^could not be made: needs 3 GB free, 1 GB is; /);
  assert.match(
    copy.line,
    /holds 5 requests and 0 limit readings, the history 2 and 0: meter restore puts it back/,
  );
  assert.equal(copy.fix, "meter sync");
});
