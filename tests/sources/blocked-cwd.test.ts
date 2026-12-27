import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { createClaudeCodeSource } from "../../src/sources/claude-code/index.js";
import { pathSlug } from "../../src/sources/claude-code/project.js";
import { runIngest } from "../../src/sources/ingest.js";
import { openStore, type Store } from "../../src/store/index.js";

// The hourly launchd job may not be allowed into ~/Documents (macOS privacy protection). The simulation is a temp
// folder `Docs` that is chmod 000 while the ingest runs and restored in a `finally`: stat then fails with EACCES, the
// same class of error as the EPERM of the real protection. Nothing here touches the real home.

interface World {
  top: string;
  docs: string;
  repo: string;
  cwd: string;
  claude: string;
}

function world(): World {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "meter-blocked-")));
  const repo = join(top, "Docs", "proj");
  mkdirSync(join(repo, "sub"), { recursive: true });
  execFileSync("git", ["-C", repo, "init", "-q"], { stdio: "ignore" });
  return { top, docs: join(top, "Docs"), repo, cwd: join(repo, "sub"), claude: join(top, "claude") };
}

function transcript(w: World, name: string, cwd: string): void {
  const slug = pathSlug(cwd);
  mkdirSync(join(w.claude, "projects", slug), { recursive: true });
  const line = {
    type: "assistant",
    uuid: `u-${name}`,
    timestamp: "2026-10-01T10:00:00.000Z",
    sessionId: `session-${name}`,
    cwd,
    message: {
      id: `msg_${name}`,
      model: "claude-opus-5",
      role: "assistant",
      usage: {
        input_tokens: 100,
        output_tokens: 5,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
    requestId: `req_${name}`,
  };
  writeFileSync(join(w.claude, "projects", slug, `${name}.jsonl`), `${JSON.stringify(line)}\n`);
}

function lockOut(path: string): () => void {
  chmodSync(path, 0o000);
  return () => chmodSync(path, 0o755);
}

function ingest(store: Store, root: string) {
  return runIngest(createClaudeCodeSource(), root, { reader: store, writer: store });
}

function count(store: Store, table: string): number {
  return Number(store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
}

test("a cwd under a folder the process may not read: nothing is stored, the file is not recorded, one file is blocked", () => {
  const w = world();
  transcript(w, "a", w.cwd);
  const store = openStore(join(w.top, "m.db"));
  const restore = lockOut(w.docs);
  try {
    const result = ingest(store, w.claude);
    assert.equal(result.blocked, 1);
    assert.equal(result.files, 0);
    assert.equal(result.inserted, 0);
    assert.deepEqual(result.unreadable, []);
  } finally {
    restore();
  }
  assert.equal(count(store, "requests"), 0);
  assert.equal(count(store, "sessions"), 0);
  assert.equal(count(store, "files"), 0);
  store.close();
});

test("the next run with access back stores the request under the git root, not under the slug", () => {
  const w = world();
  transcript(w, "a", w.cwd);
  const store = openStore(join(w.top, "m.db"));
  const restore = lockOut(w.docs);
  try {
    ingest(store, w.claude);
  } finally {
    restore();
  }
  const second = ingest(store, w.claude);
  assert.equal(second.blocked, 0);
  assert.equal(second.files, 1);
  assert.equal(second.inserted, 1);
  assert.equal(store.db.prepare("SELECT project_root AS root FROM requests").get()?.root, w.repo);
  assert.equal(store.db.prepare("SELECT project_root AS root FROM sessions").get()?.root, w.repo);
  assert.equal(count(store, "files"), 1);
  store.close();
});

test("a cwd that exists but cannot be listed is blocked, although its parent can be read", () => {
  const w = world();
  transcript(w, "a", w.cwd);
  const store = openStore(join(w.top, "m.db"));
  const restore = lockOut(w.cwd);
  try {
    const result = ingest(store, w.claude);
    assert.equal(result.blocked, 1);
    assert.equal(result.files, 0);
  } finally {
    restore();
  }
  assert.equal(count(store, "requests"), 0);
  assert.equal(count(store, "files"), 0);
  store.close();
});

test("a git that says a folder is not permitted while this process can read it: the root comes from the files, nothing is blocked", () => {
  const w = world();
  transcript(w, "a", w.cwd);
  const shims = join(w.top, "shims");
  mkdirSync(shims);
  writeFileSync(
    join(shims, "git"),
    "#!/bin/sh\necho \"fatal: cannot change to '$2': Operation not permitted\" >&2\nexit 128\n",
    { mode: 0o755 },
  );
  const store = openStore(join(w.top, "m.db"));
  const path = process.env.PATH;
  process.env.PATH = `${shims}:${path}`;
  try {
    const result = ingest(store, w.claude);
    assert.equal(result.blocked, 0);
    assert.equal(result.files, 1);
  } finally {
    process.env.PATH = path;
  }
  assert.equal(store.db.prepare("SELECT project_root AS root FROM requests").get()?.root, w.repo);
  store.close();
});

test("a cwd that cannot be listed is blocked even when git does not say why", () => {
  const w = world();
  transcript(w, "a", w.cwd);
  const shims = join(w.top, "shims");
  mkdirSync(shims);
  writeFileSync(
    join(shims, "git"),
    "#!/bin/sh\necho 'fatal: not a git repository (or any of the parent directories): .git' >&2\nexit 128\n",
    { mode: 0o755 },
  );
  const store = openStore(join(w.top, "m.db"));
  const path = process.env.PATH;
  process.env.PATH = `${shims}:${path}`;
  const restore = lockOut(w.cwd);
  try {
    const result = ingest(store, w.claude);
    assert.equal(result.blocked, 1);
    assert.equal(result.files, 0);
  } finally {
    restore();
    process.env.PATH = path;
  }
  assert.equal(count(store, "requests"), 0);
  store.close();
});

test("a cwd that is gone and a directory that is no repo keep the slug fallback and are not blocked", () => {
  const w = world();
  const plain = join(w.top, "plain");
  mkdirSync(plain);
  const gone = join(w.top, "gone", "app");
  transcript(w, "gone", gone);
  transcript(w, "plain", plain);
  const store = openStore(join(w.top, "m.db"));
  const result = ingest(store, w.claude);
  assert.equal(result.blocked, 0);
  assert.equal(result.files, 2);
  assert.deepEqual(
    store.db
      .prepare("SELECT message_id AS id, project_root AS root FROM requests ORDER BY message_id")
      .all()
      .map((row) => ({ ...row })),
    [
      { id: "msg_gone", root: pathSlug(gone) },
      { id: "msg_plain", root: pathSlug(plain) },
    ],
  );
  store.close();
});

test("a history prompt of a project the process may not read leaves the history file for the next run", () => {
  const w = world();
  mkdirSync(w.claude, { recursive: true });
  writeFileSync(
    join(w.claude, "history.jsonl"),
    `${JSON.stringify({ display: "hello", timestamp: 1790000100000, project: w.cwd, sessionId: "s9" })}\n`,
  );
  const store = openStore(join(w.top, "m.db"));
  const restore = lockOut(w.docs);
  try {
    const result = ingest(store, w.claude);
    assert.equal(result.blocked, 1);
    assert.equal(result.files, 0);
  } finally {
    restore();
  }
  assert.equal(count(store, "prompts"), 0);
  assert.equal(count(store, "files"), 0);
  store.close();
});

test("prompts of readable projects are stored while one project is blocked; the held-back ones arrive once, under their root", () => {
  const w = world();
  const open = join(w.top, "open");
  mkdirSync(open);
  execFileSync("git", ["-C", open, "init", "-q"], { stdio: "ignore" });
  mkdirSync(w.claude, { recursive: true });
  const prompt = (display: string, timestamp: number, project: string): string =>
    `${JSON.stringify({ display, timestamp, project, sessionId: "s9" })}\n`;
  writeFileSync(
    join(w.claude, "history.jsonl"),
    prompt("one", 1790000100000, open) +
      prompt("held back", 1790000200000, w.cwd) +
      prompt("three", 1790000300000, open),
  );
  const store = openStore(join(w.top, "m.db"));
  const stored = () =>
    store.db
      .prepare("SELECT chars, project_root AS root FROM prompts ORDER BY ts_utc")
      .all()
      .map((row) => ({ ...row }));
  const restore = lockOut(w.docs);
  try {
    for (const run of ["first", "second"]) {
      const result = ingest(store, w.claude);
      assert.equal(result.blocked, 1, run);
      assert.equal(result.files, 0, run);
      assert.deepEqual(
        stored(),
        [
          { chars: 3, root: open },
          { chars: 5, root: open },
        ],
        run,
      );
      assert.equal(count(store, "files"), 0, run);
    }
  } finally {
    restore();
  }
  const after = ingest(store, w.claude);
  assert.equal(after.blocked, 0);
  assert.deepEqual(stored(), [
    { chars: 3, root: open },
    { chars: 9, root: w.repo },
    { chars: 5, root: open },
  ]);
  assert.equal(count(store, "files"), 1);
  store.close();
});

interface Run {
  code: number;
  out: string;
  err: string;
}

async function run(argv: string[], w: World): Promise<Run> {
  let out = "";
  let err = "";
  const code = await main(argv, {
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    env: { HOME: w.top, METER_LOCK_DIR: w.top },
  });
  return { code, out, err };
}

function warnings(err: string): string[] {
  return err.split("\n").filter((line) => line.includes("left for a later run"));
}

test("meter ingest says it once for all blocked files: the count and the remedy, no path; exit 1", async () => {
  const w = world();
  transcript(w, "a", w.cwd);
  transcript(w, "b", join(w.cwd, "..", "sub"));
  const db = join(w.top, "m.db");
  const restore = lockOut(w.docs);
  try {
    const result = await run(["ingest", "--root", w.claude, "--db", db], w);
    assert.equal(result.code, 1);
    const said = warnings(result.err);
    assert.equal(said.length, 1);
    assert.match(said[0] as string, /^ingest: 2 files left for a later run/);
    assert.match(said[0] as string, /Full Disk Access/);
    assert.match(said[0] as string, /run "meter ingest" from a terminal/);
    assert.ok(!result.err.includes(w.top), result.err);
    assert.match(result.out, /0 files read/);
  } finally {
    restore();
  }
  const database = new DatabaseSync(db, { readOnly: true });
  assert.equal(database.prepare("SELECT value FROM meta WHERE key = 'last_ingest_at'").get(), undefined);
  assert.equal(Number(database.prepare("SELECT count(*) AS n FROM files").get()?.n), 0);
  database.close();
});

test("meter ingest --dry-run warns the same way and creates no store", async () => {
  const w = world();
  transcript(w, "a", w.cwd);
  const db = join(w.top, "m.db");
  const restore = lockOut(w.docs);
  try {
    const result = await run(["ingest", "--root", w.claude, "--db", db, "--dry-run"], w);
    assert.equal(result.code, 1);
    const said = warnings(result.err);
    assert.equal(said.length, 1);
    assert.match(said[0] as string, /^ingest: 1 file left for a later run/);
  } finally {
    restore();
  }
  assert.throws(() => new DatabaseSync(db, { readOnly: true }));
});

test("meter sync says it once too and exits 1; the other stages still run", async () => {
  const w = world();
  transcript(w, "a", w.cwd);
  const db = join(w.top, "m.db");
  const restore = lockOut(w.docs);
  try {
    const result = await run(["sync", "--root", w.claude, "--db", db], w);
    assert.equal(result.code, 1);
    const said = warnings(result.err);
    assert.equal(said.length, 1);
    assert.match(said[0] as string, /^ingest: 1 file left for a later run/);
    assert.match(said[0] as string, /Full Disk Access/);
    assert.ok(!result.err.includes(w.top), result.err);
    assert.match(result.out, /publish skipped: no board configured/);
  } finally {
    restore();
  }
  const database = new DatabaseSync(db, { readOnly: true });
  assert.equal(database.prepare("SELECT value FROM meta WHERE key = 'last_ingest_at'").get(), undefined);
  database.close();
});

// A cwd is asked about once and remembered in the store (`resolved_folders`), so the hourly job does not enter the same folders
// every run: on 2026-10-14 the job spent six minutes waiting on macOS privacy protection for ~/Downloads and ~/Desktop,
// folders named by history.jsonl, which changes with every prompt and is read again every run.

test("a cwd the store already knows is not asked again: a run that may not read the folder stores the request under the known root", () => {
  const w = world();
  transcript(w, "a", w.cwd);
  const store = openStore(join(w.top, "m.db"));
  ingest(store, w.claude);
  transcript(w, "b", w.cwd);
  const restore = lockOut(w.docs);
  try {
    const result = ingest(store, w.claude);
    assert.equal(result.blocked, 0);
    assert.equal(result.files, 1);
    assert.equal(result.inserted, 1);
  } finally {
    restore();
  }
  assert.deepEqual(
    store.db
      .prepare("SELECT DISTINCT project_root AS root FROM requests")
      .all()
      .map((row) => row.root),
    [w.repo],
  );
  store.close();
});

test("a run writes each cwd it asked about once, with its root and remote", () => {
  const w = world();
  transcript(w, "a", w.cwd);
  transcript(w, "b", w.cwd);
  const store = openStore(join(w.top, "m.db"));
  ingest(store, w.claude);
  const rows = store.db.prepare("SELECT path, project_root, git_remote FROM resolved_folders").all();
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [
    { path: w.cwd, project_root: w.repo, git_remote: null },
  ]);
  store.close();
});

test("a known cwd older than seven days is asked again", () => {
  const w = world();
  transcript(w, "a", w.cwd);
  const store = openStore(join(w.top, "m.db"));
  ingest(store, w.claude);
  store.db.prepare("UPDATE resolved_folders SET resolved_at = '2000-01-01T00:00:00.000Z'").run();
  transcript(w, "b", w.cwd);
  const restore = lockOut(w.docs);
  try {
    const result = ingest(store, w.claude);
    assert.equal(result.blocked, 1);
    assert.equal(result.files, 0);
  } finally {
    restore();
  }
  store.close();
});

test("a blocked cwd is not remembered, so the next run asks again", () => {
  const w = world();
  transcript(w, "a", w.cwd);
  const store = openStore(join(w.top, "m.db"));
  const restore = lockOut(w.docs);
  try {
    ingest(store, w.claude);
  } finally {
    restore();
  }
  assert.equal(count(store, "resolved_folders"), 0);
  store.close();
});

test("a dry run remembers nothing", () => {
  const w = world();
  transcript(w, "a", w.cwd);
  const store = openStore(join(w.top, "m.db"));
  runIngest(createClaudeCodeSource(), w.claude, { reader: store, writer: null });
  assert.equal(count(store, "resolved_folders"), 0);
  store.close();
});
