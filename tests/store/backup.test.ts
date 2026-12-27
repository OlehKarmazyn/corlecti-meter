import assert from "node:assert/strict";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  type CopySeams,
  copyFiles,
  readCopies,
  readFailure,
  sizeText,
  type WeeklyOutcome,
  weeklyCopy,
} from "../../src/store/backup.js";
import { openStore, upsertRequests } from "../../src/store/index.js";
import {
  TABLES_V1,
  TABLES_V2,
  TABLES_V3,
  TABLES_V4,
  TABLES_V5,
  TABLES_V6,
  TABLES_V7,
  TABLES_V8,
  TABLES_V9,
} from "../../src/store/schema.js";
import { openReader } from "../../src/store/sources.js";

// The copies of the history on temp stores: when one is made, what proves it, which older one goes, and that a failure of any
// kind leaves the last good copy byte for byte as it was.

const folder = (): string => mkdtempSync(join(tmpdir(), "meter-backup-"));

/** A store with requests `r<from>` to `r<from + count - 1>`. */
function seed(db: string, count: number, from = 0): void {
  const store = openStore(db);
  upsertRequests(
    store,
    Array.from({ length: count }, (_, i) => ({
      tsUtc: "2026-12-01T10:00:00.000Z",
      tool: "claude_code",
      sessionId: "s1",
      model: "claude-opus-5-5",
      messageId: `m${from + i}`,
      requestKey: `r${from + i}`,
      input: 5,
    })),
  );
  store.close();
}

function weekly(db: string, now: string, seams: CopySeams = {}): WeeklyOutcome {
  return weeklyCopy(db, { dryRun: false, patient: false }, { now: () => now, ...seams });
}

const names = (dir: string): string[] => readdirSync(join(dir, "backups")).sort();

const rowsIn = (path: string): number => {
  const db = new DatabaseSync(path, { readOnly: true });
  const n = Number(db.prepare("SELECT count(*) AS n FROM requests").get()?.n);
  db.close();
  return n;
};

/** A store of format 9 as an older Meter left it, with one request. */
function oldStore(db: string): void {
  const made = new DatabaseSync(db);
  for (const statement of [
    ...TABLES_V1,
    ...TABLES_V2,
    ...TABLES_V3,
    ...TABLES_V4,
    ...TABLES_V5,
    ...TABLES_V6,
    ...TABLES_V7,
    ...TABLES_V8,
    ...TABLES_V9,
  ])
    made.exec(statement);
  made.exec("INSERT INTO meta (key, value) VALUES ('schema_version', '9'), ('host_id', 'old-mac')");
  made.exec(
    `INSERT INTO requests (host_id, ts_utc, tool, session_id, model, message_id, request_key)
     VALUES ('old-mac', '2026-12-01T10:00:00.000Z', 'claude_code', 's1', 'claude-opus-5-5', 'm0', 'r0')`,
  );
  made.close();
}

const formatOf = (path: string): string => {
  const db = new DatabaseSync(path, { readOnly: true });
  const value = String(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value);
  db.close();
  return value;
};

/** Overwrites the pages behind the first three with zeros. */
function damage(db: string): void {
  const size = statSync(db).size;
  const file = openSync(db, "r+");
  writeSync(file, Buffer.alloc(size - 3 * 4096, 0x5a), 0, size - 3 * 4096, 3 * 4096);
  closeSync(file);
}

test("a weekly copy holds the same rows, under its name, for the owner alone", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  seed(db, 3);
  const umask = process.umask(0o022);
  const made = weekly(db, "2026-12-24T20:50:12.345Z");
  process.umask(umask);
  assert.equal(made.state, "made");
  assert.deepEqual(names(dir), ["m.db.weekly-2026-12-24T20-50-12Z"]);
  const copy = join(dir, "backups", "m.db.weekly-2026-12-24T20-50-12Z");
  assert.equal(rowsIn(copy), 3);
  assert.equal(statSync(copy).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, "backups")).mode & 0o777, 0o700);
});

test("rows that are still in the -wal are in the copy", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  const open = openStore(db);
  open.db.exec("PRAGMA wal_autocheckpoint = 0");
  seed(db, 4);
  assert.equal(weekly(db, "2026-12-24T20:50:12Z").state, "made");
  open.close();
  assert.equal(rowsIn(join(dir, "backups", "m.db.weekly-2026-12-24T20-50-12Z")), 4);
});

test("the next one is due after 7 days, not after 6", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  seed(db, 1);
  weekly(db, "2026-12-01T10:00:00Z");
  assert.equal(weekly(db, "2026-12-07T10:00:00Z").state, "nothing due");
  assert.equal(weekly(db, "2026-12-08T10:00:00Z").state, "made");
  assert.equal(names(dir).length, 2);
});

test("the newest two weekly copies stay", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  seed(db, 1);
  for (const now of ["2026-12-01T10:00:00Z", "2026-12-08T10:00:00Z", "2026-12-15T10:00:00Z"]) weekly(db, now);
  assert.deepEqual(names(dir), ["m.db.weekly-2026-12-08T10-00-00Z", "m.db.weekly-2026-12-15T10-00-00Z"]);
});

test("a store without a request and without a limit reading is not copied; one limit reading is enough", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  openStore(db).close();
  assert.equal(weekly(db, "2026-12-24T20:50:12Z").state, "nothing due");
  assert.equal(existsSync(join(dir, "backups")), false);
  const store = openStore(db);
  store.db.exec(
    "INSERT INTO limit_snapshots (fetched_at, window, utilization) VALUES ('2026-12-01T10:00:00.000Z', 'five_hour', 4)",
  );
  store.close();
  assert.equal(weekly(db, "2026-12-24T20:50:12Z").state, "made");
});

for (const future of [["2027-03-01T10:00:00Z"], ["2027-03-01T10:00:00Z", "2027-04-01T10:00:00Z"]]) {
  test(`${future.length} copies stamped in the future: two syncs make one copy, and it is still there`, () => {
    const dir = folder();
    const db = join(dir, "m.db");
    seed(db, 1);
    weekly(db, "2026-12-01T10:00:00Z");
    const first = join(dir, "backups", "m.db.weekly-2026-12-01T10-00-00Z");
    const kept = readFileSync(first);
    for (const at of future)
      writeFileSync(join(dir, "backups", `m.db.weekly-${at.replaceAll(":", "-")}`), kept);
    assert.equal(weekly(db, "2026-12-24T10:00:00Z").state, "made");
    assert.equal(weekly(db, "2026-12-24T10:15:00Z").state, "nothing due");
    assert.ok(names(dir).includes("m.db.weekly-2026-12-24T10-00-00Z"), names(dir).join());
    assert.ok(names(dir).includes("m.db.weekly-2026-12-01T10-00-00Z"), names(dir).join());
  });
}

test("a folder that was there keeps its mode, and what is not Meter's stays", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  mkdirSync(join(dir, "backups"));
  chmodSync(join(dir, "backups"), 0o755);
  writeFileSync(join(dir, "backups", "m.db.weekly-mine"), "mine");
  seed(db, 1);
  for (const now of ["2026-12-01T10:00:00Z", "2026-12-08T10:00:00Z", "2026-12-15T10:00:00Z"]) weekly(db, now);
  assert.equal(statSync(join(dir, "backups")).mode & 0o777, 0o755);
  assert.equal(readFileSync(join(dir, "backups", "m.db.weekly-mine"), "utf8"), "mine");
});

test("too little free space: no byte is written, and the reason says both sizes", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  seed(db, 1);
  let written = 0;
  const result = weekly(db, "2026-12-24T20:50:12Z", {
    freeBytes: () => statSync(db).size * 2 - 1,
    write: () => {
      written++;
    },
  });
  assert.equal(result.state, "failed");
  assert.match(result.state === "failed" ? result.reason : "", /^needs \d+ KB free, \d+ KB is$/);
  assert.equal(written, 0);
  assert.deepEqual(names(dir), ["m.db.failed"]);
  assert.equal(sizeText(1_684_000_000), "1.7 GB");
  assert.equal(sizeText(817_000_000), "817 MB");
});

/** The ways a copy can break: each leaves the good one of a week before as it was, and no temp file. */
const BREAKS: [string, (db: DatabaseSync, target: string) => void, RegExp][] = [
  [
    "a disk that fills up after half the bytes: the last good copy stays byte for byte, and no temp file",
    (db, target) => {
      db.prepare("VACUUM INTO ?").run(target);
      truncateSync(target, statSync(target).size / 2);
      writeFileSync(`${target}-journal`, "half");
      throw new Error("database or disk is full");
    },
    /^database or disk is full$/,
  ],
  [
    "a copy that is cut short without a word: the last good copy stays byte for byte, and no temp file",
    (db, target) => {
      db.prepare("VACUUM INTO ?").run(target);
      truncateSync(target, Math.floor(statSync(target).size / 8192) * 4096);
    },
    /malformed|damaged/,
  ],
  [
    "an empty copy, whose integrity is ok: the last good copy stays byte for byte, and no temp file",
    () => {},
    /^the copy does not hold what the history holds$/,
  ],
  [
    "a copy with a row missing: the last good copy stays byte for byte, and no temp file",
    (db, target) => {
      db.prepare("VACUUM INTO ?").run(target);
      const copy = new DatabaseSync(target);
      copy.exec("DELETE FROM request_rows WHERE request_key = 'r0'");
      copy.close();
    },
    /^the copy does not hold what the history holds$/,
  ],
];
for (const [name, write, reason] of BREAKS) {
  test(name, () => {
    const dir = folder();
    const db = join(dir, "m.db");
    seed(db, 50);
    weekly(db, "2026-12-01T10:00:00Z");
    const good = join(dir, "backups", "m.db.weekly-2026-12-01T10-00-00Z");
    const before = readFileSync(good);
    const result = weekly(db, "2026-12-24T10:00:00Z", { write });
    assert.equal(result.state, "failed");
    assert.match(result.state === "failed" ? result.reason : "", reason);
    assert.deepEqual(readFileSync(good), before);
    assert.deepEqual(names(dir), ["m.db.failed", "m.db.weekly-2026-12-01T10-00-00Z"]);
    assert.equal(readFailure(db)?.kind, "weekly");
    assert.equal(readFailure(db)?.at, "2026-12-24T10:00:00Z");
    // the next success takes the note away
    assert.equal(weekly(db, "2026-12-24T10:15:00Z").state, "made");
    assert.equal(readFailure(db), null);
  });
}

test("a store with overwritten pages gives no copy, and the good one stays", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  seed(db, 200);
  weekly(db, "2026-12-01T10:00:00Z");
  const good = join(dir, "backups", "m.db.weekly-2026-12-01T10-00-00Z");
  const before = readFileSync(good);
  damage(db);
  const result = weekly(db, "2026-12-24T10:00:00Z");
  assert.equal(result.state, "failed");
  assert.deepEqual(readFileSync(good), before);
  assert.deepEqual(names(dir), ["m.db.failed", "m.db.weekly-2026-12-01T10-00-00Z"]);
});

test("what a run that was killed left goes at the next sync, due or not; a stranger's file stays", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  seed(db, 1);
  weekly(db, "2026-12-24T10:00:00Z");
  const left = join(dir, "backups", "m.db.weekly-2026-12-23T10-00-00Z.4711.tmp");
  writeFileSync(left, "half");
  writeFileSync(`${left}-journal`, "half");
  writeFileSync(join(dir, "backups", "notes.tmp"), "mine");
  assert.equal(weekly(db, "2026-12-24T10:15:00Z").state, "nothing due");
  assert.deepEqual(names(dir), ["m.db.weekly-2026-12-24T10-00-00Z", "notes.tmp"]);
});

test("a file that has the name already is never overwritten", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  seed(db, 1);
  const name = join(dir, "backups", "m.db.weekly-2026-12-24T10-00-00Z");
  const result = weekly(db, "2026-12-24T10:00:00Z", {
    write: (source, target) => {
      source.prepare("VACUUM INTO ?").run(target);
      writeFileSync(name, "somebody was faster");
    },
  });
  assert.equal(result.state, "failed");
  assert.equal(readFileSync(name, "utf8"), "somebody was faster");
});

/** Two full copies, then the store is replaced by one with `rows` requests; `keep`: under the same history's name. */
function replaced(rows: number, keep: boolean): { dir: string; db: string } {
  const dir = folder();
  const db = join(dir, "m.db");
  seed(db, 20);
  weekly(db, "2026-11-01T10:00:00Z");
  weekly(db, "2026-11-08T10:00:00Z");
  const old = openStore(db);
  const { hostId } = old;
  old.close();
  const other = join(dir, "new.db");
  seed(other, rows, 100);
  if (keep) {
    const store = openStore(other);
    store.db.prepare("UPDATE meta SET value = ? WHERE key = 'host_id'").run(hostId);
    store.close();
  }
  copyFileSync(other, db);
  return { dir, db };
}

for (const [name, rows, keep] of [
  ["a store that shrank pushes out neither full copy in three rounds, and says so each time", 5, true],
  [
    "a new history that outgrew the old one pushes out neither full copy in three rounds, and says so each time",
    90,
    false,
  ],
] as const) {
  test(name, () => {
    const { dir, db } = replaced(rows, keep);
    for (const now of ["2026-11-15T10:00:00Z", "2026-11-22T10:00:00Z", "2026-11-29T10:00:00Z"]) {
      const result = weekly(db, now);
      assert.equal(result.state === "made" && result.copy.odd, true);
    }
    const kept = names(dir);
    assert.ok(kept.includes("m.db.weekly-2026-11-01T10-00-00Z"), kept.join());
    assert.ok(kept.includes("m.db.weekly-2026-11-08T10-00-00Z"), kept.join());
    assert.ok(kept.includes("m.db.weekly-2026-11-29T10-00-00Z"), kept.join());
  });
}

test("a copy of another history does not count as the week's copy", () => {
  const { dir, db } = replaced(5, false);
  assert.equal(weekly(db, "2026-11-09T10:00:00Z").state, "made");
  assert.equal(names(dir).length, 3);
});

test("a newest copy that does not open does not count as the week's copy, and is not removed", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  seed(db, 1);
  mkdirSync(join(dir, "backups"));
  writeFileSync(join(dir, "backups", "m.db.weekly-2026-12-23T10-00-00Z"), "no database");
  assert.equal(weekly(db, "2026-12-24T10:00:00Z").state, "made");
  assert.equal(weekly(db, "2026-12-31T10:00:00Z").state, "made");
  assert.equal(weekly(db, "2027-01-07T10:00:00Z").state, "made");
  assert.ok(names(dir).includes("m.db.weekly-2026-12-23T10-00-00Z"));
  assert.deepEqual(readCopies(db, "2027-01-07T10:00:00Z").unopened, 1);
});

test("a.db and a.db.b in one folder never touch each other's copies", () => {
  const dir = folder();
  const a = join(dir, "a.db");
  const b = join(dir, "a.db.b");
  seed(a, 1);
  seed(b, 2);
  for (const now of ["2026-12-01T10:00:00Z", "2026-12-08T10:00:00Z", "2026-12-15T10:00:00Z"]) {
    weekly(a, now);
    weekly(b, now);
  }
  assert.deepEqual(names(dir), [
    "a.db.b.weekly-2026-12-08T10-00-00Z",
    "a.db.b.weekly-2026-12-15T10-00-00Z",
    "a.db.weekly-2026-12-08T10-00-00Z",
    "a.db.weekly-2026-12-15T10-00-00Z",
  ]);
  assert.equal(copyFiles(a).length, 2);
});

test("a backups folder that is a symbolic link: no copy, nothing behind it changes", () => {
  const dir = folder();
  const elsewhere = folder();
  const db = join(dir, "m.db");
  seed(db, 1);
  writeFileSync(join(elsewhere, "m.db.weekly-2026-12-01T10-00-00Z.1.tmp"), "theirs");
  symlinkSync(elsewhere, join(dir, "backups"));
  const result = weekly(db, "2026-12-24T10:00:00Z");
  assert.equal(result.state === "failed" && result.reason, `${join(dir, "backups")} is a symbolic link`);
  assert.deepEqual(readdirSync(elsewhere), ["m.db.weekly-2026-12-01T10-00-00Z.1.tmp"]);
  assert.equal(lstatSync(join(dir, "backups")).isSymbolicLink(), true);
});

test("the scheduled job leaves a weekly copy that failed alone for a day; a note from the future is an old one", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  seed(db, 1);
  weekly(db, "2026-12-24T10:00:00Z", { freeBytes: () => 0 });
  const patient = (now: string) => weeklyCopy(db, { dryRun: true, patient: true }, { now: () => now }).state;
  assert.equal(patient("2026-12-25T09:59:00Z"), "nothing due");
  assert.equal(patient("2026-12-25T10:00:00Z"), "would copy");
  assert.equal(patient("2026-12-24T09:00:00Z"), "would copy");
  assert.deepEqual(names(dir), ["m.db.failed"]);
});

test("a store of an older format is copied before it changes: the copy still says 9", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  oldStore(db);
  const store = openStore(db, { now: () => "2026-12-24T10:00:00Z" });
  store.close();
  assert.equal(formatOf(db), "11");
  assert.deepEqual(names(dir), ["m.db.schema-9-2026-12-24T10-00-00Z"]);
  const copy = join(dir, "backups", "m.db.schema-9-2026-12-24T10-00-00Z");
  assert.equal(formatOf(copy), "9");
  assert.equal(rowsIn(copy), 1);
});

test("no copy, no change of format: the store stays at 9, one attempt, and the words say what to do", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  oldStore(db);
  let attempts = 0;
  assert.throws(
    () =>
      openStore(db, {
        write: () => {
          attempts++;
          throw new Error("database is locked");
        },
      }),
    {
      name: "MigrationCopyError",
      message:
        "no copy of the history could be made before its format changes: database is locked. Nothing is changed. Put that right, then run `meter sync`",
    },
  );
  assert.equal(attempts, 1);
  assert.equal(formatOf(db), "9");
  assert.deepEqual(names(dir), ["m.db.failed"]);
  assert.equal(readFailure(db)?.kind, "schema");
});

test("a second attempt within a day uses the copy that is there; after a day a new one replaces it", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  oldStore(db);
  const before = readFileSync(db);
  openStore(db, { now: () => "2026-12-24T10:00:00Z" }).close();
  writeFileSync(db, before); // as if the change of format had failed
  openStore(db, { now: () => "2026-12-25T09:00:00Z" }).close();
  assert.deepEqual(names(dir), ["m.db.schema-9-2026-12-24T10-00-00Z"]);
  writeFileSync(db, before);
  openStore(db, { now: () => "2026-12-25T10:00:00Z" }).close();
  assert.deepEqual(names(dir), ["m.db.schema-9-2026-12-25T10-00-00Z"]);
});

test("a schema copy that holds less than the store has now is not used instead of a new one", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  oldStore(db);
  const before = readFileSync(db);
  openStore(db, { now: () => "2026-12-24T10:00:00Z" }).close();
  writeFileSync(db, before);
  const older = new DatabaseSync(db); // an older Meter went on writing
  older.exec(
    `INSERT INTO requests (host_id, ts_utc, tool, session_id, model, message_id, request_key)
     VALUES ('old-mac', '2026-12-24T11:00:00.000Z', 'claude_code', 's1', 'claude-opus-5-5', 'm1', 'r1')`,
  );
  older.close();
  openStore(db, { now: () => "2026-12-25T09:00:00Z" }).close();
  assert.deepEqual(names(dir), ["m.db.schema-9-2026-12-25T09-00-00Z"]);
  assert.equal(rowsIn(join(dir, "backups", "m.db.schema-9-2026-12-25T09-00-00Z")), 2);
});

test("a schema copy of another history is not used instead of a new one", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  oldStore(db);
  const other = readFileSync(db);
  openStore(db, { now: () => "2026-12-24T10:00:00Z" }).close();
  writeFileSync(db, other);
  const changed = new DatabaseSync(db);
  changed.exec("UPDATE meta SET value = 'other-mac' WHERE key = 'host_id'");
  changed.close();
  openStore(db, { now: () => "2026-12-24T11:00:00Z" }).close();
  assert.deepEqual(names(dir), ["m.db.schema-9-2026-12-24T10-00-00Z", "m.db.schema-9-2026-12-24T11-00-00Z"]);
});

test("a new store and a current one are opened without a copy", () => {
  const dir = folder();
  const db = join(dir, "m.db");
  openStore(db).close();
  openStore(db).close();
  assert.equal(existsSync(join(dir, "backups")), false);
});

const GONE: [string, "missing" | "empty", (db: string) => void][] = [
  [
    "a missing store with a copy beside it is refused by the writer and the reader, and nothing is made",
    "missing",
    () => {},
  ],
  [
    "a store of 0 bytes with a copy beside it is refused by the writer and the reader, and nothing is made",
    "empty",
    (db) => writeFileSync(db, ""),
  ],
  [
    "a store without a table with a copy beside it is refused by the writer and the reader, and nothing is made",
    "empty",
    (db) => {
      const made = new DatabaseSync(db);
      made.exec("PRAGMA journal_mode = WAL");
      made.close();
    },
  ],
];
for (const [name, state, make] of GONE) {
  test(name, () => {
    const dir = folder();
    const db = join(dir, "m.db");
    make(db);
    mkdirSync(join(dir, "backups"));
    // the name alone is enough: whether it opens is for `meter doctor` to say
    writeFileSync(join(dir, "backups", "m.db.weekly-2026-12-01T10-00-00Z"), "?");
    const before = existsSync(db) ? readFileSync(db) : null;
    const expected = {
      name: "StoreGoneError",
      message: `the history is gone: ${db} is ${state}, and 1 copy of it is in ${join(dir, "backups")}. Nothing is written. Run \`meter restore\`: it puts one back`,
    };
    assert.throws(() => openStore(db), expected);
    assert.throws(() => openReader(db), expected);
    assert.deepEqual(existsSync(db) ? readFileSync(db) : null, before);
    assert.deepEqual(readdirSync(dir).sort(), before === null ? ["backups"] : ["backups", "m.db"]);
  });

  test(`${name.replace(/ with a copy .*/, "")} without a copy is a first run, as before`, () => {
    const dir = folder();
    const db = join(dir, "m.db");
    make(db);
    assert.equal(openReader(db), null);
    openStore(db).close();
    assert.equal(formatOf(db), "11");
  });
}

test("the copies of another store in the folder do not make this one gone", () => {
  const dir = folder();
  mkdirSync(join(dir, "backups"));
  writeFileSync(join(dir, "backups", "a.db.b.weekly-2026-12-01T10-00-00Z"), "?");
  openStore(join(dir, "a.db")).close();
  assert.equal(existsSync(join(dir, "a.db")), true);
});
