import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore, type RequestInput, type Store, upsertRequests } from "../../src/store/index.js";

// Who writes `request_rows`, and what the writer keeps of a request. Whoever writes a request builds the summary of its session
// again, so a writer nobody knows of would leave wrong totals behind.

test("only the upsert, the copies of one session and the change of format write request_rows", () => {
  const root = new URL("../../../../src/", import.meta.url).pathname;
  const writes =
    /(INSERT( OR [A-Z]+)? INTO|REPLACE INTO|UPDATE( OR [A-Z]+)?|DELETE FROM)\s+(requests|request_rows)\b/;
  const writers = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && writes.test(readFileSync(join(root, file), "utf8")))
    .sort();
  assert.deepEqual(writers, ["store/index.ts", "store/migrate.ts", "store/sources.ts"]);
});

const newStore = (): Store => openStore(join(mkdtempSync(join(tmpdir(), "meter-writers-")), "m.db"));

const request: RequestInput = {
  tsUtc: "2026-10-01T10:00:00.000Z",
  tool: "claude_code",
  sessionId: "s1",
  model: "claude-opus-5-5",
  messageId: "m1",
  requestKey: "r1",
  input: 5,
  output: 7,
};

const written = (store: Store): number => Number(store.db.prepare("SELECT total_changes() AS n").get()?.n);

test("a row that would not change is not written, with or without a folder, and its summary is left alone", () => {
  const store = newStore();
  const rows = [
    request,
    { ...request, messageId: "m2", cwd: "/work", projectRoot: "/work", agentId: "a", usageRest: '{"a":1}' },
  ];
  upsertRequests(store, rows);
  const before = written(store);
  upsertRequests(store, rows);
  // a copy that was streamed earlier says less and changes nothing either
  upsertRequests(store, [{ ...request, output: 1, tsUtc: "2026-10-01T10:00:01.000Z" }]);
  assert.equal(written(store), before);
  store.close();
});

test("a text over its limit is not kept, a remote keeps no password, and an empty agent id is none", () => {
  const store = newStore();
  upsertRequests(store, [
    {
      ...request,
      agentId: "",
      cwd: `/${"c".repeat(4096)}`,
      gitBranch: "b".repeat(256),
      effort: "e".repeat(201),
      entrypoint: "e".repeat(200),
      gitRemote: "https://user:secret@example.com/org/repo.git",
    },
  ]);
  assert.deepEqual(
    {
      ...store.db
        .prepare("SELECT agent_id, cwd, git_branch, effort, entrypoint, git_remote FROM requests")
        .get(),
    },
    {
      agent_id: null,
      cwd: null,
      git_branch: null,
      effort: null,
      entrypoint: "e".repeat(200),
      git_remote: "https://example.com/org/repo.git",
    },
  );
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM texts WHERE text LIKE '%secret%'").get()?.n, 0);
  store.close();
});

test("a batch that is refused leaves no text behind that a later row would point at", () => {
  const store = newStore();
  assert.throws(() =>
    upsertRequests(store, [
      { ...request, sessionId: "gone", cwd: "/gone" },
      { ...request, messageId: "m2", input: Number.NaN },
    ]),
  );
  upsertRequests(store, [{ ...request, sessionId: "kept", cwd: "/kept" }]);
  assert.deepEqual(
    { ...store.db.prepare("SELECT session_id, cwd FROM requests").get() },
    { session_id: "kept", cwd: "/kept" },
  );
  assert.equal(
    store.db.prepare("SELECT count(*) AS n FROM texts WHERE text IN ('gone', '/gone')").get()?.n,
    0,
  );
  store.close();
});
