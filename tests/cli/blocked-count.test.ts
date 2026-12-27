import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { pathSlug } from "../../src/sources/claude-code/project.js";

// The requests of a file that was left unread because a folder it names may not be read are in no total. The ingest run leaves
// the number of such files in the store, `meter status` says so in `status.json.warnings` and `meter doctor` prints it.
// A folder that may not be read is simulated with chmod 000 on a temp "Docs" folder, restored in a `finally`.

const LINE = (n: number): string =>
  `${n} source ${n === 1 ? "file or folder was" : "files or folders were"} left unread (no access); usage totals may be incomplete — see troubleshooting`;

interface World {
  top: string;
  docs: string;
  claude: string;
  db: string;
}

function world(files: number): World {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "meter-blocked-count-")));
  const docs = join(top, "Docs");
  const claude = join(top, "claude");
  for (let i = 0; i < files; i++) {
    const cwd = join(docs, `proj${i}`);
    mkdirSync(cwd, { recursive: true });
    const dir = join(claude, "projects", pathSlug(cwd));
    mkdirSync(dir, { recursive: true });
    const line = {
      type: "assistant",
      uuid: `u${i}`,
      timestamp: "2026-10-01T10:00:00.000Z",
      sessionId: `s${i}`,
      cwd,
      message: {
        id: `msg_${i}`,
        model: "claude-opus-5",
        role: "assistant",
        usage: {
          input_tokens: 100,
          output_tokens: 5,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
      requestId: `req_${i}`,
    };
    writeFileSync(join(dir, `s${i}.jsonl`), `${JSON.stringify(line)}\n`);
  }
  return { top, docs, claude, db: join(top, "m.db") };
}

async function run(argv: string[], w: World): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await main(argv, {
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    env: { HOME: w.top, METER_LOCK_DIR: w.top, METER_NOW: "2026-10-09T12:00:00Z" },
  });
  return { code, out, err };
}

async function warningsOf(w: World): Promise<string[]> {
  const result = await run(["status", "--dry-run", "--db", w.db], w);
  assert.equal(result.code, 0, result.err);
  return (JSON.parse(result.out) as { warnings: string[] }).warnings;
}

async function doctorOf(w: World): Promise<{ blockedFiles: number; text: string }> {
  const json = await run(["doctor", "--dry-run", "--json", "--db", w.db], w);
  const text = await run(["doctor", "--all", "--dry-run", "--db", w.db], w);
  return { blockedFiles: (JSON.parse(json.out) as { blockedFiles: number }).blockedFiles, text: text.out };
}

async function ingestLocked(w: World, extra: string[] = []): Promise<void> {
  chmodSync(w.docs, 0o000);
  try {
    await run(["ingest", "--root", w.claude, "--db", w.db, ...extra], w);
  } finally {
    chmodSync(w.docs, 0o755);
  }
}

function metaRows(w: World): number {
  const db = new DatabaseSync(w.db, { readOnly: true });
  const n = Number(db.prepare("SELECT count(*) AS n FROM meta WHERE key = 'blocked_files'").get()?.n);
  db.close();
  return n;
}

test("an ingest that leaves two files unread: status warns once with the count, doctor prints it", async () => {
  const w = world(2);
  await ingestLocked(w);
  assert.deepEqual(await warningsOf(w), [LINE(2)]);
  const doctor = await doctorOf(w);
  assert.equal(doctor.blockedFiles, 2);
  assert.match(doctor.text, /^unread source files: 2$/m);
});

test("the warning says one source file or folder was left unread for a single file", async () => {
  const w = world(1);
  await ingestLocked(w);
  assert.deepEqual(await warningsOf(w), [LINE(1)]);
});

test("the warning carries no path", async () => {
  const w = world(2);
  await ingestLocked(w);
  const status = await run(["status", "--dry-run", "--db", w.db], w);
  assert.ok(status.out.includes("left unread"), "control: the warning is there");
  assert.ok(!status.out.includes(w.top), status.out);
  assert.ok(!status.out.includes("proj0"), status.out);
});

test("the count is overwritten by every run, not added up", async () => {
  const w = world(2);
  await ingestLocked(w);
  await ingestLocked(w);
  assert.deepEqual(await warningsOf(w), [LINE(2)]);
  assert.equal((await doctorOf(w)).blockedFiles, 2);
});

test("a run that can read everything clears it: no warning, doctor says 0, no row is left", async () => {
  const w = world(2);
  await ingestLocked(w);
  assert.equal(metaRows(w), 1);
  const healed = await run(["ingest", "--root", w.claude, "--db", w.db], w);
  assert.equal(healed.code, 0, healed.err);
  assert.deepEqual(await warningsOf(w), []);
  const doctor = await doctorOf(w);
  assert.equal(doctor.blockedFiles, 0);
  assert.match(doctor.text, /^unread source files: 0$/m);
  assert.equal(metaRows(w), 0);
});

test("a dry run leaves the stored count as it was", async () => {
  const w = world(2);
  await ingestLocked(w);
  const dry = await run(["ingest", "--root", w.claude, "--db", w.db, "--dry-run"], w);
  assert.equal(dry.code, 0, dry.err);
  assert.deepEqual(await warningsOf(w), [LINE(2)]);
});

test("meter sync stores the count and its own status stage already carries the warning", async () => {
  const w = world(2);
  chmodSync(w.docs, 0o000);
  try {
    const result = await run(["sync", "--root", w.claude, "--db", w.db], w);
    assert.equal(result.code, 1);
  } finally {
    chmodSync(w.docs, 0o755);
  }
  const written = JSON.parse(readFileSync(join(w.top, "status.json"), "utf8")) as { warnings: string[] };
  assert.deepEqual(written.warnings, [LINE(2)]);
  assert.equal((await doctorOf(w)).blockedFiles, 2);
});

test("with no count the status is what it was: a 0, or no row, adds no warning and no key", async () => {
  const w = world(1);
  const clean = await run(["ingest", "--root", w.claude, "--db", w.db], w);
  assert.equal(clean.code, 0, clean.err);
  const before = await run(["status", "--dry-run", "--db", w.db], w);
  const db = new DatabaseSync(w.db);
  db.prepare("INSERT INTO meta (key, value) VALUES ('blocked_files', '0')").run();
  const withZero = await run(["status", "--dry-run", "--db", w.db], w);
  assert.equal(withZero.out, before.out);
  db.prepare("UPDATE meta SET value = '3' WHERE key = 'blocked_files'").run();
  const withThree = JSON.parse((await run(["status", "--dry-run", "--db", w.db], w)).out) as Record<
    string,
    unknown
  >;
  assert.deepEqual(Object.keys(withThree), Object.keys(JSON.parse(before.out)));
  assert.deepEqual(withThree.warnings, [LINE(3)]);
  db.prepare("DELETE FROM meta WHERE key = 'blocked_files'").run();
  db.close();
  const after = await run(["status", "--dry-run", "--db", w.db], w);
  assert.equal(after.out, before.out);
});

test("doctor --dry-run on no store says 0 and creates nothing", async () => {
  const w = world(0);
  const doctor = await doctorOf(w);
  assert.equal(doctor.blockedFiles, 0);
  assert.equal(existsSync(w.db), false);
});

test("a damaged value is no count: not a number, negative, fractional", async () => {
  const w = world(1);
  const clean = await run(["ingest", "--root", w.claude, "--db", w.db], w);
  assert.equal(clean.code, 0, clean.err);
  const before = await run(["status", "--dry-run", "--db", w.db], w);
  const db = new DatabaseSync(w.db);
  db.prepare("INSERT INTO meta (key, value) VALUES ('blocked_files', 'abc')").run();
  for (const value of ["abc", "-2", "1.5", ""]) {
    db.prepare("UPDATE meta SET value = ? WHERE key = 'blocked_files'").run(value);
    const shown = await run(["status", "--dry-run", "--db", w.db], w);
    assert.equal(shown.out, before.out, JSON.stringify(value));
    assert.equal((await doctorOf(w)).blockedFiles, 0, JSON.stringify(value));
  }
  db.close();
});
