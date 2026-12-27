import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { createClaudeCodeSource } from "../../src/sources/claude-code/index.js";
import { runIngest } from "../../src/sources/ingest.js";
import type { Source } from "../../src/sources/types.js";
import { readFamilies } from "../../src/store/families.js";
import { openStore, type Store } from "../../src/store/index.js";
import { remoteHostId } from "../../src/store/remotes.js";

// Which session started which. A session that another one started (`claude -p` from its Bash) says so in a `derived-from`
// record: `via: subprocess`, and `started` names the session that was started. The record lists the whole lineage, so an entry
// can tell about an ancestor.

/** One request at `time` on 2026-10-01, as the file of `session` holds it. */
function ask(session: string, time: string, more: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "assistant",
    uuid: `u-${session}-${time}`,
    requestId: `req_${session}_${time}`,
    timestamp: `2026-10-01T${time}:00.000Z`,
    sessionId: session,
    cwd: "/nonexistent/app",
    message: {
      id: `msg_${session}_${time}`,
      model: "claude-opus-5-5",
      usage: {
        input_tokens: 1000,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
    ...more,
  });
}

function derivedFrom(session: string, sessions: unknown[]): string {
  return JSON.stringify({ type: "derived-from", v: 1, sessionId: session, sessions });
}

/** `child` was started by `parent` from a program (`claude -p`). */
function startedBy(child: string, parent: string): string {
  return derivedFrom(child, [{ type: "claude_code_session", id: parent, via: "subprocess", started: child }]);
}

function logs(files: Record<string, string[]>): string {
  const root = mkdtempSync(join(tmpdir(), "meter-families-"));
  mkdirSync(join(root, "projects", "-app"), { recursive: true });
  for (const [name, lines] of Object.entries(files)) {
    writeFileSync(join(root, "projects", "-app", `${name}.jsonl`), `${lines.join("\n")}\n`);
  }
  return root;
}

function newStore(): Store {
  return openStore(join(mkdtempSync(join(tmpdir(), "meter-families-db-")), "m.db"));
}

function ingest(store: Store, root: string, source: Source = createClaudeCodeSource()) {
  return runIngest(source, root, { reader: store, writer: store });
}

function links(store: Store): unknown[] {
  return store.db
    .prepare(
      "SELECT session_id, ts_utc, payload FROM events WHERE type = 'started_by' ORDER BY session_id, payload",
    )
    .all()
    .map((row) => [row.session_id, row.ts_utc, JSON.parse(String(row.payload))]);
}

test("a session started by another one keeps who started it and how, stamped with its own first time", () => {
  const store = newStore();
  const root = logs({ child: [startedBy("child", "parent"), ask("child", "10:05"), ask("child", "10:07")] });
  const { skippedLines } = ingest(store, root);
  assert.deepEqual(links(store), [
    ["child", "2026-10-01T10:05:00.000Z", { parentSessionId: "parent", via: "subprocess" }],
  ]);
  assert.equal(skippedLines, 0);
});

test("the record read again, repeated in the file and after the file grew, adds no second link", () => {
  const store = newStore();
  const root = logs({
    child: [startedBy("child", "parent"), ask("child", "10:05"), startedBy("child", "parent")],
  });
  ingest(store, root);
  appendFileSync(join(root, "projects", "-app", "child.jsonl"), `${ask("child", "11:00")}\n`);
  ingest(store, root);
  assert.equal(links(store).length, 1);
});

test("an entry about an ancestor, about the session itself, without an id or with a strange via is no link, and no skipped line", () => {
  const store = newStore();
  const root = logs({
    child: [
      derivedFrom("child", [
        { type: "claude_code_session", id: "grandparent", via: "launch", started: "middle" },
        { type: "claude_code_session", id: "middle", via: "fork" },
        { type: "claude_code_session", id: "child", via: "compact" },
        { type: "unknown", id: null, via: "subprocess" },
        { type: "claude_code_session", id: "x", via: "Some words of a person" },
        "text",
        { type: "claude_code_session", id: "before", via: "clear" },
        { type: "claude_code_session", id: "parent", via: "launch", started: "child" },
      ]),
      ask("child", "10:05"),
    ],
  });
  const { skippedLines } = ingest(store, root);
  assert.deepEqual(links(store), [
    ["child", "2026-10-01T10:05:00.000Z", { parentSessionId: "before", via: "clear" }],
    ["child", "2026-10-01T10:05:00.000Z", { parentSessionId: "parent", via: "launch" }],
  ]);
  assert.equal(skippedLines, 0);
});

test("a session with no time yet has no link; it gets one when its file has grown", () => {
  const store = newStore();
  const root = logs({ child: [startedBy("child", "parent")] });
  ingest(store, root);
  assert.deepEqual(links(store), []);
  appendFileSync(join(root, "projects", "-app", "child.jsonl"), `${ask("child", "10:05")}\n`);
  ingest(store, root);
  assert.equal(links(store).length, 1);
});

test("a family is what a session started from a program, at every level; a launched session is a family of its own", () => {
  const store = newStore();
  const launch = [{ type: "claude_code_session", id: "top", via: "launch", started: "window" }];
  ingest(
    store,
    logs({
      top: [ask("top", "10:00")],
      run: [startedBy("run", "top"), ask("run", "10:05")],
      deep: [startedBy("deep", "run"), ask("deep", "10:06")],
      window: [derivedFrom("window", launch), ask("window", "10:07")],
    }),
  );
  const families = readFamilies(store);
  assert.equal(families.rootOf("top"), "top");
  assert.equal(families.rootOf("run"), "top");
  assert.equal(families.rootOf("deep"), "top");
  assert.equal(families.rootOf("window"), "window");
  assert.equal(families.rootOf("never seen"), "never seen");
  assert.deepEqual(families.startedBy("deep"), { parentSessionId: "run", via: "subprocess" });
  assert.deepEqual(families.startedBy("window"), { parentSessionId: "top", via: "launch" });
  assert.equal(families.startedBy("top"), null);
});

test("a session both launched and started from a program belongs to the program's family", () => {
  const store = newStore();
  const both = [
    { type: "claude_code_session", id: "launcher", via: "launch", started: "run" },
    { type: "claude_code_session", id: "top", via: "subprocess", started: "run" },
  ];
  ingest(store, logs({ run: [derivedFrom("run", both), ask("run", "10:05")] }));
  assert.equal(readFamilies(store).rootOf("run"), "top");
  assert.deepEqual(readFamilies(store).startedBy("run"), { parentSessionId: "top", via: "subprocess" });
});

test("of several sessions named for one way, the first in the file is the one that did it", () => {
  const store = newStore();
  const root = logs({
    // resumed later from another program: the starter stays
    run: [startedBy("run", "starter"), ask("run", "10:05"), startedBy("run", "later")],
    // a chain of /clear lists every session before it, the nearest first
    now: [
      derivedFrom("now", [
        { type: "claude_code_session", id: "nearest", via: "clear" },
        { type: "claude_code_session", id: "ancestor", via: "clear" },
      ]),
      ask("now", "10:06"),
    ],
  });
  ingest(store, root);
  const families = readFamilies(store);
  assert.equal(families.rootOf("run"), "starter");
  assert.deepEqual(families.startedBy("now"), { parentSessionId: "nearest", via: "clear" });
  assert.equal(links(store).length, 2);
});

test("a chain of thousands of sessions has its root at once", () => {
  const store = newStore();
  store.db.exec("BEGIN");
  const add = store.db.prepare(
    `INSERT INTO events (host_id, session_id, ts_utc, type, payload, payload_hash)
     VALUES ('h', ?, '2026-10-01T10:00:00.000Z', 'started_by', ?, ?)`,
  );
  for (let i = 1; i <= 5000; i++) {
    add.run(`s${i}`, JSON.stringify({ parentSessionId: `s${i - 1}`, via: "subprocess" }), String(i));
  }
  store.db.exec("COMMIT");
  const { rootOf } = readFamilies(store);
  const started = performance.now();
  for (let i = 5000; i >= 0; i--) assert.equal(rootOf(`s${i}`), "s0");
  assert.ok(performance.now() - started < 1000);
});

test("a loop of links ends: every session of it, and what hangs on it, has the same root", () => {
  const store = newStore();
  ingest(
    store,
    logs({
      a: [startedBy("a", "c"), ask("a", "10:00")],
      b: [startedBy("b", "a"), ask("b", "10:01")],
      c: [startedBy("c", "b"), ask("c", "10:02")],
      tail: [startedBy("tail", "c"), ask("tail", "10:03")],
    }),
  );
  const { rootOf } = readFamilies(store);
  assert.deepEqual([rootOf("a"), rootOf("b"), rootOf("c"), rootOf("tail")], ["a", "a", "a", "a"]);
});

/** A store as the version before the links left it: the files known, no link, no parser version. */
function storeOfOldParser(root: string): Store {
  const store = newStore();
  ingest(store, root);
  store.db.exec("DELETE FROM events WHERE type = 'started_by'");
  store.db.exec("DELETE FROM meta WHERE key LIKE 'parser_%'");
  return store;
}

const family = {
  child: [startedBy("child", "parent"), ask("child", "10:05")],
  parent: [ask("parent", "10:00")],
};

test("after an update that reads more, every known file is read once more, and only once", () => {
  const root = logs(family);
  const store = storeOfOldParser(root);
  const first = ingest(store, root);
  assert.equal(first.files, 2);
  assert.equal(first.inserted, 0);
  assert.equal(links(store).length, 1);
  assert.equal(ingest(store, root).files, 0);
});

test("a dry run after the update counts the same files and writes nothing", () => {
  const root = logs(family);
  const store = storeOfOldParser(root);
  const planned = runIngest(createClaudeCodeSource(), root, { reader: store, writer: null });
  assert.equal(planned.files, 2);
  assert.deepEqual(links(store), []);
  assert.equal(ingest(store, root).files, 2);
});

test("a run cut off half way goes on with the files it has not read", () => {
  const root = logs(family);
  const store = storeOfOldParser(root);
  const source = createClaudeCodeSource();
  const dies: Source = {
    ...source,
    parse(file) {
      const parsed = source.parse(file);
      // the second file: the first one's rows are in the store by now
      if (file.path.endsWith("parent.jsonl")) throw Object.assign(new Error("gone"), { code: "ENOENT" });
      return parsed;
    },
  };
  assert.equal(ingest(store, root, dies).files, 1);
  assert.equal(ingest(store, root).files, 1);
  assert.equal(ingest(store, root).files, 0);
});

test("a run that is killed half way goes on where it stopped: what it read is not read twice", async () => {
  const root = logs({ a: [ask("a", "10:00")], b: [ask("b", "10:05")], c: [ask("c", "10:10")] });
  const store = storeOfOldParser(root);
  await pause(5);
  const source = createClaudeCodeSource();
  const walk: Source = {
    ...source,
    *discover(dir: string) {
      let given = 0;
      for (const file of source.discover(dir)) {
        if (++given === 3) throw new Error("killed");
        yield file;
      }
    },
  } as unknown as Source;
  assert.throws(() => ingest(store, root, walk), /killed/);
  await pause(5);
  assert.equal(ingest(store, root).files, 1);
  assert.equal(ingest(store, root).files, 0);
});

test("a run killed half way, then an older program: only what that one read is read again", async () => {
  const root = logs({ a: [ask("a", "10:00")], b: [ask("b", "10:05")], c: [ask("c", "10:10")] });
  const store = storeOfOldParser(root);
  await pause(5);
  const source = createClaudeCodeSource();
  const walk: Source = {
    ...source,
    *discover(dir: string) {
      let given = 0;
      for (const file of source.discover(dir)) {
        if (++given === 3) throw new Error("killed");
        yield file;
      }
    },
  } as unknown as Source;
  assert.throws(() => ingest(store, root, walk), /killed/);
  await pause(5);
  // a build that knows no parser version records the first file again
  const first = source.discover(root)[0];
  store.db
    .prepare("UPDATE files SET last_ingested = ? WHERE path = ?")
    .run(new Date().toISOString(), first?.path ?? "");
  await pause(5);
  assert.equal(ingest(store, root).files, 2);
  assert.equal(ingest(store, root).files, 0);
});

test("the copies of another computer are read again too, whichever host is read first", () => {
  const here = logs({ mine: [ask("mine", "09:00")] });
  const there = logs(family);
  const store = newStore();
  const remote = { reader: store, writer: store, hostId: remoteHostId("pc") };
  ingest(store, here);
  runIngest(createClaudeCodeSource(), there, remote);
  store.db.exec("DELETE FROM events WHERE type = 'started_by'");
  store.db.exec("DELETE FROM meta WHERE key LIKE 'parser_%'");
  assert.equal(ingest(store, here).files, 1);
  assert.equal(runIngest(createClaudeCodeSource(), there, remote).files, 2);
  assert.equal(readFamilies(store).rootOf("child"), "parent");
});

test("files that an older program read in between are read again; nothing else is", async () => {
  const root = logs(family);
  const store = newStore();
  ingest(store, root);
  await pause(5);
  // a build from before the links: it knows no parser version, reads the file that has grown and records it
  appendFileSync(join(root, "projects", "-app", "child.jsonl"), `${ask("child", "11:00")}\n`);
  const { size, mtimeMs } = statSync(join(root, "projects", "-app", "child.jsonl"));
  store.db
    .prepare("UPDATE files SET size = ?, mtime = ?, last_ingested = ? WHERE path LIKE '%child.jsonl'")
    .run(size, Math.floor(mtimeMs), new Date().toISOString());
  store.db.exec("DELETE FROM events WHERE type = 'started_by'");
  await pause(5);
  assert.equal(runIngest(createClaudeCodeSource(), root, { reader: store, writer: null }).files, 1);
  assert.equal(ingest(store, root).files, 1);
  assert.equal(readFamilies(store).rootOf("child"), "parent");
  assert.equal(ingest(store, root).files, 0);
});

test("two versions that take turns do not read everything at every turn", async () => {
  const root = logs(family);
  const store = newStore();
  const current = createClaudeCodeSource();
  const next: Source = { ...current, parserVersion: current.parserVersion + 1 };
  ingest(store, root, current);
  assert.equal(ingest(store, root, next).files, 2);
  await pause(5);
  assert.equal(ingest(store, root, current).files, 0);
  appendFileSync(join(root, "projects", "-app", "child.jsonl"), `${ask("child", "11:00")}\n`);
  assert.equal(ingest(store, root, current).files, 1);
  await pause(5);
  // the newer one reads again what the older one read, and no more
  assert.equal(ingest(store, root, next).files, 1);
  assert.equal(ingest(store, root, next).files, 0);
});

test("reading everything again changes no request, session or prompt", () => {
  const root = logs({
    ...family,
    fork: [
      derivedFrom("fork", [{ type: "claude_code_session", id: "parent", via: "fork" }]),
      ask("parent", "10:00", { sessionId: "fork" }),
      ask("fork", "11:00"),
    ],
  });
  const store = storeOfOldParser(root);
  const all = () =>
    ["requests", "sessions", "prompts"].map((table) => store.db.prepare(`SELECT * FROM ${table}`).all());
  const before = all();
  assert.equal(ingest(store, root).files, 3);
  assert.deepEqual(all(), before);
});
