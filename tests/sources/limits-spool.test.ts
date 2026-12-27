import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { countSpool, ingestSpool, spoolDir } from "../../src/sources/limits/spool.js";
import { spoolLine, spoolDir as statusLineSpoolDir } from "../../src/statusline/spool.js";
import { openStore, type Store } from "../../src/store/index.js";

// The status-line spool: every `limits-*.jsonl` is
// renamed before it is read, a torn last line is skipped, rows go in with INSERT OR IGNORE, and a renamed file is deleted
// only after the commit. The settle wait is injected so a test can act inside it.

const NOW = "2026-12-09T12:00:00.000Z";
const NO_PLAN = () => ({ tier: null, name: null, origin: null });
const NO_WAIT = async () => {};

function tempSpool(): { db: string; dir: string } {
  const root = mkdtempSync(join(tmpdir(), "meter-spool-"));
  const db = join(root, "m.db");
  const dir = join(root, "spool");
  mkdirSync(dir);
  return { db, dir };
}

function rows(store: Store): unknown[][] {
  return store.db
    .prepare(
      "SELECT fetched_at, window, utilization, resets_at, source FROM limit_snapshots ORDER BY fetched_at, window",
    )
    .all()
    .map((r) => [r.fetched_at, r.window, r.utilization, r.resets_at, r.source]);
}

test("chain: spool: the directory is spool beside the store", () => {
  assert.equal(spoolDir("/x/y/meter.db"), "/x/y/spool");
});

test("chain: spool: each file is renamed before it is read, and its lines are stored as status-line readings", async () => {
  const { db, dir } = tempSpool();
  writeFileSync(
    join(dir, "limits-2026-12-09.jsonl"),
    '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":1765357200}\n' +
      '{"at":"2026-12-09T10:00:00.000Z","window":"five_hour","used_pct":10.5,"resets_at":null}\n',
  );
  const store = openStore(db);
  let seenAtSettle: string[] = [];
  const result = await ingestSpool(store, dir, NO_PLAN, {
    now: NOW,
    settle: async () => {
      seenAtSettle = readdirSync(dir);
    },
  });
  assert.equal(seenAtSettle.length, 1);
  assert.match(seenAtSettle[0] ?? "", /^limits-2026-12-09\.jsonl\.\d+\.ingesting$/);
  assert.deepEqual(result, { files: 1, stored: 2, skipped: 0 });
  assert.deepEqual(rows(store), [
    ["2026-12-09T10:00:00.000Z", "five_hour", 10.5, null, "statusline"],
    ["2026-12-09T10:00:00.000Z", "seven_day", 42, "2025-12-10T09:00:00.000Z", "statusline"],
  ]);
  store.close();
});

test("chain: spool: a torn last line (no newline) is skipped and counted", async () => {
  const { db, dir } = tempSpool();
  writeFileSync(
    join(dir, "limits-2026-12-09.jsonl"),
    '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":null}\n{"at":"2026-12-09T10:05',
  );
  const store = openStore(db);
  const result = await ingestSpool(store, dir, NO_PLAN, { now: NOW, settle: NO_WAIT });
  assert.deepEqual(result, { files: 1, stored: 1, skipped: 1 });
  store.close();
});

test("chain: spool: the renamed file is deleted after the commit, and a second run inserts nothing", async () => {
  const { db, dir } = tempSpool();
  const line = '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":null}\n';
  writeFileSync(join(dir, "limits-2026-12-09.jsonl"), line);
  writeFileSync(join(dir, "last.json"), "{}");
  const store = openStore(db);
  await ingestSpool(store, dir, NO_PLAN, { now: NOW, settle: NO_WAIT });
  assert.deepEqual(readdirSync(dir), ["last.json"]);
  assert.deepEqual(await ingestSpool(store, dir, NO_PLAN, { now: NOW, settle: NO_WAIT }), {
    files: 0,
    stored: 0,
    skipped: 0,
  });
  writeFileSync(join(dir, "limits-2026-12-09.jsonl"), line);
  assert.deepEqual(await ingestSpool(store, dir, NO_PLAN, { now: NOW, settle: NO_WAIT }), {
    files: 1,
    stored: 0,
    skipped: 0,
  });
  assert.equal(rows(store).length, 1);
  assert.equal(readFileSync(join(dir, "last.json"), "utf8"), "{}");
  store.close();
});

test("chain: spool: a leftover .ingesting file of a crashed run is ingested and deleted", async () => {
  const { db, dir } = tempSpool();
  writeFileSync(
    join(dir, "limits-2026-12-08.jsonl.1765100000000.ingesting"),
    '{"at":"2026-12-08T23:00:00.000Z","window":"seven_day","used_pct":40,"resets_at":null}\n',
  );
  const store = openStore(db);
  const result = await ingestSpool(store, dir, NO_PLAN, { now: NOW, settle: NO_WAIT });
  assert.deepEqual(result, { files: 1, stored: 1, skipped: 0 });
  assert.deepEqual(readdirSync(dir), []);
  store.close();
});

test("chain: spool: a line appended by path after the rename lands in a new file that the next run reads", async () => {
  const { db, dir } = tempSpool();
  const path = join(dir, "limits-2026-12-09.jsonl");
  writeFileSync(
    path,
    '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":null}\n',
  );
  const store = openStore(db);
  await ingestSpool(store, dir, NO_PLAN, {
    now: NOW,
    settle: async () => {
      appendFileSync(
        path,
        '{"at":"2026-12-09T10:01:00.000Z","window":"seven_day","used_pct":43,"resets_at":null}\n',
      );
    },
  });
  assert.deepEqual(readdirSync(dir), ["limits-2026-12-09.jsonl"]);
  assert.equal(rows(store).length, 1);
  const next = await ingestSpool(store, dir, NO_PLAN, { now: "2026-12-09T12:10:00.000Z", settle: NO_WAIT });
  assert.deepEqual(next, { files: 1, stored: 1, skipped: 0 });
  assert.deepEqual(
    rows(store).map((r) => r[2]),
    [42, 43],
  );
  store.close();
});

test("chain: spool: a line appended to the renamed file within the settle wait is ingested", async () => {
  const { db, dir } = tempSpool();
  writeFileSync(
    join(dir, "limits-2026-12-09.jsonl"),
    '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":null}\n',
  );
  const store = openStore(db);
  const result = await ingestSpool(store, dir, NO_PLAN, {
    now: NOW,
    settle: async () => {
      // a writer that opened the old path just before the rename appends to the renamed file
      const [renamed] = readdirSync(dir);
      appendFileSync(
        join(dir, renamed ?? ""),
        '{"at":"2026-12-09T10:00:01.000Z","window":"five_hour","used_pct":9,"resets_at":null}\n',
      );
    },
  });
  assert.deepEqual(result, { files: 1, stored: 2, skipped: 0 });
  assert.deepEqual(readdirSync(dir), []);
  store.close();
});

test("chain: spool: the settle wait is 250 ms by default and only when a file was renamed", async () => {
  const { db, dir } = tempSpool();
  const store = openStore(db);
  const idle = Date.now();
  await ingestSpool(store, dir, NO_PLAN, { now: NOW });
  assert.ok(Date.now() - idle < 200, "no file: no wait");
  writeFileSync(
    join(dir, "limits-2026-12-09.jsonl"),
    '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":null}\n',
  );
  const started = Date.now();
  await ingestSpool(store, dir, NO_PLAN, { now: NOW });
  assert.ok(Date.now() - started >= 240, `waited ${Date.now() - started} ms`);
  store.close();
});

test("chain: spool: every line that is not the fixed shape is skipped and counted, the rest stored", async () => {
  const { db, dir } = tempSpool();
  writeFileSync(
    join(dir, "limits-2026-12-09.jsonl"),
    [
      "not json",
      "[1,2]",
      '{"at":"yesterday","window":"seven_day","used_pct":42,"resets_at":null}',
      '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day_opus","used_pct":42,"resets_at":null}',
      '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":101,"resets_at":null}',
      '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":-1,"resets_at":null}',
      '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":"42","resets_at":null}',
      '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":"2026-12-10T09:00:00Z"}',
      '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":42}',
      "",
      '{"at":"2026-12-09T10:00:00Z","window":"seven_day","used_pct":0,"resets_at":1765357200}',
      "",
    ].join("\n"),
  );
  const store = openStore(db);
  const result = await ingestSpool(store, dir, NO_PLAN, { now: NOW, settle: NO_WAIT });
  assert.deepEqual(result, { files: 1, stored: 1, skipped: 9 });
  assert.deepEqual(rows(store), [
    ["2026-12-09T10:00:00.000Z", "seven_day", 0, "2025-12-10T09:00:00.000Z", "statusline"],
  ]);
  store.close();
});

test("chain: spool: the plan is read only when there is something to store, and stamped on every row", async () => {
  const { db, dir } = tempSpool();
  const store = openStore(db);
  let reads = 0;
  const plan = () => {
    reads++;
    return { tier: null, name: "Max 5x", origin: "user" as const };
  };
  await ingestSpool(store, dir, plan, { now: NOW, settle: NO_WAIT });
  assert.equal(reads, 0);
  writeFileSync(
    join(dir, "limits-2026-12-09.jsonl"),
    '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":null}\n',
  );
  await ingestSpool(store, dir, plan, { now: NOW, settle: NO_WAIT });
  assert.equal(reads, 1);
  assert.deepEqual(
    store.db
      .prepare("SELECT plan, plan_name, plan_origin FROM limit_snapshots")
      .all()
      .map((r) => [r.plan, r.plan_name, r.plan_origin]),
    [[null, "Max 5x", "user"]],
  );
  store.close();
});

test("chain: spool: a dry run renames nothing and only counts", () => {
  const { dir } = tempSpool();
  writeFileSync(
    join(dir, "limits-2026-12-09.jsonl"),
    '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":42,"resets_at":null}\nbad\n{"at":"torn',
  );
  writeFileSync(
    join(dir, "limits-2026-12-08.jsonl.1765100000000.ingesting"),
    '{"at":"2026-12-08T23:00:00.000Z","window":"five_hour","used_pct":40,"resets_at":null}\n',
  );
  assert.deepEqual(countSpool(dir, NOW), { files: 2, readings: 2, skipped: 2 });
  assert.deepEqual(readdirSync(dir).sort(), [
    "limits-2026-12-08.jsonl.1765100000000.ingesting",
    "limits-2026-12-09.jsonl",
  ]);
});

test("chain: spool: no spool directory is nothing to do", async () => {
  const root = mkdtempSync(join(tmpdir(), "meter-spool-none-"));
  const store = openStore(join(root, "m.db"));
  assert.deepEqual(await ingestSpool(store, join(root, "spool"), NO_PLAN, { now: NOW }), {
    files: 0,
    stored: 0,
    skipped: 0,
  });
  assert.deepEqual(countSpool(join(root, "spool"), NOW), { files: 0, readings: 0, skipped: 0 });
  assert.equal(existsSync(join(root, "spool")), false);
  store.close();
});

test("chain: spool: the reader uses the status line's own path rule and reads its line as written", async () => {
  assert.equal(spoolDir, statusLineSpoolDir);
  const { db, dir } = tempSpool();
  writeFileSync(
    join(dir, "limits-2026-12-09.jsonl"),
    spoolLine({ at: "2026-12-09T10:00:00.000Z", window: "seven_day", used_pct: 42, resets_at: 1797066000 }),
  );
  const store = openStore(db);
  assert.deepEqual(await ingestSpool(store, dir, NO_PLAN, { now: NOW, settle: NO_WAIT }), {
    files: 1,
    stored: 1,
    skipped: 0,
  });
  store.close();
});

test("chain: spool: a reset that is no date costs its own line only: the readings after it go on", async () => {
  const { db, dir } = tempSpool();
  writeFileSync(
    join(dir, "limits-2026-12-09.jsonl"),
    '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":41,"resets_at":1e30}\n' +
      '{"at":"2026-12-09T10:10:00.000Z","window":"seven_day","used_pct":42,"resets_at":1796900400}\n',
  );
  const store = openStore(db);
  const result = await ingestSpool(store, dir, NO_PLAN, { now: NOW, settle: NO_WAIT });
  assert.deepEqual(result, { files: 1, stored: 1, skipped: 1 });
  assert.deepEqual(rows(store), [
    ["2026-12-09T10:10:00.000Z", "seven_day", 42, "2026-12-10T11:00:00.000Z", "statusline"],
  ]);
  assert.deepEqual(readdirSync(dir), []);
  store.close();
});

test("chain: spool: a figure that would stand for ever is skipped: a reset in milliseconds, weeks ahead or before 1970, a time ahead of the clock", async () => {
  const { db, dir } = tempSpool();
  writeFileSync(
    join(dir, "limits-2026-12-09.jsonl"),
    // milliseconds instead of seconds
    '{"at":"2026-12-09T10:00:00.000Z","window":"seven_day","used_pct":41,"resets_at":1796900400000}\n' +
      // 20 days ahead of the reading
      '{"at":"2026-12-09T10:00:01.000Z","window":"seven_day","used_pct":41,"resets_at":1798538400}\n' +
      '{"at":"2026-12-09T10:00:02.000Z","window":"seven_day","used_pct":41,"resets_at":-5}\n' +
      // the clock of the Mac was wrong when it was written
      '{"at":"2031-01-01T00:00:00.000Z","window":"seven_day","used_pct":41,"resets_at":null}\n' +
      '{"at":"2026-12-09T10:10:00.000Z","window":"seven_day","used_pct":42,"resets_at":1796900400}\n',
  );
  assert.deepEqual(countSpool(dir, NOW), { files: 1, readings: 1, skipped: 4 });
  const store = openStore(db);
  const result = await ingestSpool(store, dir, NO_PLAN, { now: NOW, settle: NO_WAIT });
  assert.deepEqual(result, { files: 1, stored: 1, skipped: 4 });
  assert.deepEqual(
    rows(store).map((r) => r[2]),
    [42],
  );
  store.close();
});

test("chain: spool: no line of any shape stops the run", async () => {
  const { db, dir } = tempSpool();
  const at = '"2026-12-09T10:00:00.000Z"';
  const odd = ["1e999", "-1e999", "8.65e12", "true", '""', '"NaN"', "[]", "{}", "null", "-0", "1e-320"];
  const lines = [
    ...odd.map((v) => `{"at":${v},"window":"seven_day","used_pct":1,"resets_at":null}`),
    ...odd.map((v) => `{"at":${at},"window":${v},"used_pct":1,"resets_at":null}`),
    ...odd.map((v) => `{"at":${at},"window":"seven_day","used_pct":${v},"resets_at":null}`),
    ...odd.map((v) => `{"at":${at},"window":"seven_day","used_pct":1,"resets_at":${v}}`),
    "null",
    "[]",
    "7",
    '{"at":"2026-12-09T10:10:00.000Z","window":"five_hour","used_pct":9,"resets_at":null}',
  ];
  writeFileSync(join(dir, "limits-2026-12-09.jsonl"), `${lines.join("\n")}\n`);
  const store = openStore(db);
  await ingestSpool(store, dir, NO_PLAN, { now: NOW, settle: NO_WAIT });
  assert.equal(rows(store).filter((r) => r[1] === "five_hour").length, 1);
  assert.deepEqual(readdirSync(dir), []);
  store.close();
});
