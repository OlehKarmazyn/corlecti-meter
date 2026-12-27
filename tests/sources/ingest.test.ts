import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { createClaudeCodeSource } from "../../src/sources/claude-code/index.js";
import { runIngest } from "../../src/sources/ingest.js";
import type { ParsedFile, Source, SourceFile } from "../../src/sources/types.js";
import { openStore, type Store, upsertRequests } from "../../src/store/index.js";
import { openReader } from "../../src/store/sources.js";

const FIXTURES = resolve("tests/fixtures/claude-code");

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "meter-ingest-"));
}

function copyFixtures(): string {
  const root = tempDir();
  cpSync(FIXTURES, root, { recursive: true });
  return root;
}

function ingest(store: Store, root: string) {
  return runIngest(createClaudeCodeSource(), root, { reader: store, writer: store });
}

function count(store: Store, table: string): number {
  return Number(store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
}

test("a first run over the fixtures reports the files read and the rows inserted", () => {
  const store = openStore(join(tempDir(), "m.db"));
  const summary = ingest(store, FIXTURES);
  assert.equal(summary.files, 6);
  assert.equal(summary.inserted, 6);
  assert.equal(summary.updated, 0);
  assert.equal(summary.skippedLines, 4);
  assert.equal(count(store, "requests"), 6);
  assert.equal(count(store, "files"), 6);
  store.close();
});

test("duplicates with growing output and the same pair in two files end as one row holding the max", () => {
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, FIXTURES);
  const row = store.db
    .prepare("SELECT * FROM requests WHERE message_id = 'msg_1' AND request_key = 'req_1'")
    .all();
  assert.equal(row.length, 1);
  const request = { ...row[0] };
  assert.equal(request.output, 250);
  assert.equal(request.input, 100);
  assert.equal(request.cache_read, 1000);
  assert.equal(request.cache_w5m, 200);
  assert.equal(request.cache_w1h, 50);
  assert.equal(request.thinking, 0);
  assert.equal(request.ts_utc, "2026-10-01T10:00:00.000Z");
  assert.equal(request.model, "claude-opus-5");
  assert.match(String(request.src_file), /s1\.jsonl$/);
  store.close();
});

test("attribution and agent id come from the copy with an agent id, not from the empty one", () => {
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, FIXTURES);
  const request = {
    ...store.db.prepare("SELECT * FROM requests WHERE message_id = 'msg_1' AND request_key = 'req_1'").get(),
  };
  assert.equal(request.agent_id, "a1");
  assert.equal(request.attribution_agent, "Explore");
  assert.equal(request.attribution_skill, "demo-skill");
  assert.equal(request.attribution_mcp, "corlecti-map");
  store.close();
});

test("the copy with agentId empty never beats the subagent copy, in either file order", () => {
  const source = createClaudeCodeSource();
  const files = source.discover(FIXTURES);
  const main = source.parse(files.find((file) => file.path.endsWith("/s1.jsonl")) as SourceFile);
  const sub = source.parse(files.find((file) => file.path.endsWith("agent-a1.jsonl")) as SourceFile);
  const result = (first: ParsedFile, second: ParsedFile) => {
    const store = openStore(join(tempDir(), "m.db"));
    upsertRequests(store, first.requests);
    upsertRequests(store, second.requests);
    const rows = store.db.prepare("SELECT * FROM requests ORDER BY message_id, request_key").all();
    store.close();
    // host_id differs per store and id follows insertion order
    return rows.map(({ host_id, id, ...row }) => ({ ...row }));
  };
  const forward = result(main, sub);
  const backward = result(sub, main);
  assert.deepEqual(forward, backward);
  assert.equal(forward[0]?.agent_id, "a1");
  assert.equal(forward[0]?.attribution_agent, "Explore");
});

test("a message_id and request_key pair seen with different attribution keeps one row", () => {
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, FIXTURES);
  const rows = store.db
    .prepare("SELECT message_id, request_key, output FROM requests ORDER BY message_id, request_key")
    .all()
    .map((row) => ({ ...row }));
  assert.deepEqual(rows, [
    { message_id: "msg_1", request_key: "req_1", output: 250 },
    { message_id: "msg_2", request_key: "no-request-id", output: 80 },
    { message_id: "msg_3", request_key: "req_3", output: 60 },
    { message_id: "msg_s3a", request_key: "req_s3a", output: 10 },
    { message_id: "msg_s3b", request_key: "req_s3b", output: 10 },
    { message_id: "msg_wf", request_key: "req_wf", output: 70 },
  ]);
  store.close();
});

test("thinking tokens are stored and not added on top of output", () => {
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, FIXTURES);
  const row = {
    ...store.db.prepare("SELECT output, thinking FROM requests WHERE message_id = 'msg_2'").get(),
  };
  assert.deepEqual(row, { output: 80, thinking: 30 });
  store.close();
});

test("a record without a requestId is stored under one fixed key, not under its uuid", () => {
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, FIXTURES);
  const row = { ...store.db.prepare("SELECT request_key FROM requests WHERE message_id = 'msg_2'").get() };
  assert.deepEqual(row, { request_key: "no-request-id" });
  store.close();
});

test("a vanished cwd stores the slug as project_root, never NULL", () => {
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, FIXTURES);
  const roots = store.db
    .prepare("SELECT DISTINCT project_root FROM requests ORDER BY project_root")
    .all()
    .map((row) => row.project_root);
  assert.deepEqual(roots, ["-vanished-app", "-vanished-other"]);
  store.close();
});

test("session figure from fixtures: the greatest cost-state wins, never summed, with merged model usage", () => {
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, FIXTURES);
  const s1 = {
    ...store.db
      .prepare(
        "SELECT project_root, first_ts, last_ts, cc_cost_usd, cc_model_usage, lines_added, lines_removed, api_ms, tool_ms FROM sessions WHERE session_id = 's1'",
      )
      .get(),
  };
  assert.deepEqual(s1, {
    project_root: "-vanished-app",
    first_ts: "2026-10-01T10:00:00.000Z",
    last_ts: "2026-10-01T10:11:00.000Z",
    cc_cost_usd: 4.25,
    cc_model_usage:
      '{"claude-opus-5":{"costUSD":4.25,"inputTokens":150,"outputTokens":320,"webSearchRequests":0}}',
    lines_added: 20,
    lines_removed: 5,
    api_ms: 9000,
    tool_ms: 1200,
  });
  const s3 = {
    ...store.db
      .prepare("SELECT cc_cost_usd, lines_added, first_ts, last_ts FROM sessions WHERE session_id = 's3'")
      .get(),
  };
  assert.deepEqual(s3, {
    cc_cost_usd: 9,
    lines_added: 90,
    first_ts: "2026-10-02T09:00:00.000Z",
    last_ts: "2026-10-02T11:00:00.000Z",
  });
  store.close();
});

test("events and prompts land in their tables, history keeps chars only", () => {
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, FIXTURES);
  assert.equal(count(store, "events"), 2);
  assert.equal(count(store, "prompts"), 2);
  const everything = JSON.stringify([
    store.db.prepare("SELECT * FROM events").all(),
    store.db.prepare("SELECT * FROM prompts").all(),
    store.db.prepare("SELECT * FROM requests").all(),
  ]);
  assert.equal(everything.includes("SECRET"), false);
  assert.equal(everything.includes("write the thing"), false);
  store.close();
});

test("a second run reads no file and inserts nothing", () => {
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, FIXTURES);
  const again = ingest(store, FIXTURES);
  assert.equal(again.files, 0);
  assert.equal(again.inserted, 0);
  assert.equal(again.updated, 0);
  assert.equal(again.skippedLines, 0);
  assert.equal(count(store, "requests"), 6);
  assert.equal(count(store, "prompts"), 2);
  assert.equal(count(store, "events"), 2);
  store.close();
});

function appendBiggerCopyOfMsg2(root: string): void {
  appendFileSync(
    join(root, "projects/-vanished-app/s1.jsonl"),
    `${JSON.stringify({
      type: "assistant",
      uuid: "uuid-2",
      timestamp: "2026-10-01T10:05:09.000Z",
      sessionId: "s1",
      cwd: "/vanished/app",
      message: {
        id: "msg_2",
        model: "claude-sonnet-4-5-20250929",
        usage: {
          input_tokens: 10,
          output_tokens: 500,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 300,
        },
      },
    })}\n`,
  );
}

test("a file with a changed size is read again and its counts are max-merged", () => {
  const root = copyFixtures();
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, root);
  appendBiggerCopyOfMsg2(root);
  const again = ingest(store, root);
  assert.equal(again.files, 1);
  assert.equal(again.inserted, 0);
  assert.equal(again.updated, 1);
  const row = {
    ...store.db.prepare("SELECT output, thinking FROM requests WHERE message_id = 'msg_2'").get(),
  };
  assert.deepEqual(row, { output: 500, thinking: 30 });
  store.close();
});

test("a file with a changed mtime and the same size is read again", () => {
  const root = copyFixtures();
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, root);
  const path = join(root, "projects/-vanished-other/s3a.jsonl");
  utimesSync(path, new Date("2030-01-01T00:00:00Z"), new Date("2030-01-01T00:00:00Z"));
  const again = ingest(store, root);
  assert.equal(again.files, 1);
  assert.equal(again.inserted, 0);
  assert.equal(again.updated, 0);
  store.close();
});

test("a file removed from disk leaves its rows in the store", () => {
  const root = copyFixtures();
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, root);
  rmSync(join(root, "projects"), { recursive: true });
  const again = ingest(store, root);
  assert.equal(again.files, 0);
  assert.equal(count(store, "requests"), 6);
  assert.equal(count(store, "sessions"), 2);
  store.close();
});

test("dry run over an empty store counts what a real run would insert and writes nothing", () => {
  const summary = runIngest(createClaudeCodeSource(), FIXTURES, { reader: null, writer: null });
  assert.equal(summary.files, 6);
  assert.equal(summary.inserted, 6);
  assert.equal(summary.updated, 0);
  assert.equal(summary.skippedLines, 4);
});

test("dry run against a populated store skips the unchanged files and leaves every table as it was", () => {
  const path = join(tempDir(), "m.db");
  const store = openStore(path);
  ingest(store, FIXTURES);
  store.close();
  const reader = openReader(path);
  assert.ok(reader);
  const summary = runIngest(createClaudeCodeSource(), FIXTURES, { reader, writer: null });
  reader.close();
  assert.equal(summary.files, 0);
  assert.equal(summary.inserted, 0);
  const check = openStore(path);
  assert.equal(count(check, "requests"), 6);
  assert.equal(count(check, "files"), 6);
  check.close();
});

test("dry run and a real run over the same changed file report the same counts", () => {
  const root = copyFixtures();
  const path = join(tempDir(), "m.db");
  const store = openStore(path);
  ingest(store, root);
  appendBiggerCopyOfMsg2(root);
  const reader = openReader(path);
  const preview = runIngest(createClaudeCodeSource(), root, { reader, writer: null });
  reader?.close();
  const real = ingest(store, root);
  assert.deepEqual({ ...preview, durationMs: 0 }, { ...real, durationMs: 0 });
  store.close();
});

test("openReader returns null when the file does not exist and does not create it", () => {
  const path = join(tempDir(), "absent.db");
  assert.equal(openReader(path), null);
  assert.equal(existsSync(path), false);
});

test("a bad row from a source is skipped and counted, the good rows of the file are stored", () => {
  const store = openStore(join(tempDir(), "m.db"));
  const good = {
    tool: "claude_code",
    sessionId: "s",
    model: "claude-opus-5",
    messageId: "m-good",
    requestKey: "r-good",
    output: 3,
  };
  const source: Source = {
    name: "fake",
    parserVersion: 1,
    discover: () => [{ path: "/fake/a.jsonl", size: 1, mtime: 1 }],
    parse: () => ({
      requests: [
        { ...good, tsUtc: "2026-10-01T10:00:00.000Z" },
        { ...good, messageId: "m-bad", requestKey: "r-bad", tsUtc: "yesterday" },
        { ...good, messageId: "m-good-2", requestKey: "r-good-2", tsUtc: "2026-10-01T10:00:01.000Z" },
      ],
      events: [{ type: "api_error", tsUtc: "broken", payload: {} }],
      prompts: [],
      sessions: [],
      skippedLines: 0,
    }),
  };
  const summary = runIngest(source, "/fake", { reader: store, writer: store });
  assert.equal(summary.inserted, 2);
  assert.equal(summary.skippedLines, 2);
  assert.equal(count(store, "requests"), 2);
  assert.equal(count(store, "files"), 1);
  store.close();
});

test("the files row is written only after the file's rows are committed", () => {
  const store = openStore(join(tempDir(), "m.db"));
  store.db.exec("DROP TABLE sessions");
  assert.throws(() => ingest(store, FIXTURES));
  const recorded = store.db
    .prepare("SELECT path FROM files")
    .all()
    .map((row) => String(row.path));
  assert.equal(
    recorded.some((path) => path.endsWith("/s1.jsonl")),
    false,
  );
  assert.ok(count(store, "requests") > 0);
  store.close();
});

test("a request that exists only in a nested subagents/workflows transcript is stored", () => {
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, FIXTURES);
  const row = {
    ...store.db
      .prepare("SELECT agent_id, output, session_id FROM requests WHERE message_id = 'msg_wf'")
      .get(),
  };
  assert.deepEqual(row, { agent_id: "wf-agent", output: 70, session_id: "s1" });
  store.close();
});

function writeRoot(root: string): void {
  mkdirSync(join(root, "projects", "projects"), { recursive: true });
  writeFileSync(
    join(root, "history.jsonl"),
    `${JSON.stringify({ display: "hello", timestamp: 1790000000000, project: "/vanished/app", sessionId: "s9" })}\n`,
  );
  writeFileSync(
    join(root, "projects", "projects", "s9.jsonl"),
    `${JSON.stringify({
      type: "assistant",
      uuid: "u9",
      requestId: "r9",
      timestamp: "2026-10-01T10:00:00.000Z",
      sessionId: "s9",
      cwd: "/vanished/app",
      message: {
        id: "m9",
        model: "claude-opus-5",
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
    })}\n`,
  );
}

test("a root that lies under a directory named projects still reads history.jsonl as history", () => {
  const root = join(tempDir(), "projects", "mine", ".claude");
  mkdirSync(root, { recursive: true });
  writeRoot(root);
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, root);
  assert.equal(count(store, "prompts"), 1);
  assert.equal(count(store, "requests"), 1);
  store.close();
});

test("the slug is the first directory under <root>/projects, even when it is itself named projects", () => {
  const root = tempDir();
  writeRoot(root);
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, root);
  const row = { ...store.db.prepare("SELECT project_root FROM requests").get() };
  assert.deepEqual(row, { project_root: "projects" });
  store.close();
});

function sessionRootAfter(assistantFile: string, costFile: string): string {
  const repo = realpathSync(tempDir());
  execFileSync("git", ["-C", repo, "init", "-q"]);
  const root = tempDir();
  mkdirSync(join(root, "projects", "-slug-s5"), { recursive: true });
  writeFileSync(
    join(root, "projects", "-slug-s5", assistantFile),
    `${JSON.stringify({
      type: "assistant",
      uuid: "u5",
      requestId: "r5",
      timestamp: "2026-10-01T10:00:00.000Z",
      sessionId: "s5",
      cwd: repo,
      message: {
        id: "m5",
        model: "claude-opus-5",
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
    })}\n`,
  );
  writeFileSync(
    join(root, "projects", "-slug-s5", costFile),
    `${JSON.stringify({ type: "cost-state", sessionId: "s5", totalCostUSD: 3, modelUsage: {} })}\n`,
  );
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, root);
  const session = { ...store.db.prepare("SELECT project_root FROM sessions WHERE session_id = 's5'").get() };
  const request = { ...store.db.prepare("SELECT project_root FROM requests WHERE message_id = 'm5'").get() };
  store.close();
  assert.equal(request.project_root, repo);
  return String(session.project_root);
}

test("a cost-state-only file read after the assistant file leaves the session on the git root", () => {
  const root = sessionRootAfter("a-assistant.jsonl", "b-cost.jsonl");
  assert.match(root, /^\//);
});

test("a cost-state-only file read before the assistant file leaves the session on the git root", () => {
  const root = sessionRootAfter("b-assistant.jsonl", "a-cost.jsonl");
  assert.match(root, /^\//);
});

function request(sessionId: string, id: string, ts: string): string {
  return JSON.stringify({
    type: "assistant",
    uuid: `u-${sessionId}-${id}`,
    requestId: `req_${id}`,
    timestamp: ts,
    sessionId,
    cwd: "/nonexistent/p",
    message: {
      id: `msg_${id}`,
      model: "claude-opus-5",
      usage: {
        input_tokens: 3,
        output_tokens: 10,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
  });
}

function link(from: string, to: string, ts: string): string {
  return JSON.stringify({ type: "continued-in", timestamp: ts, sessionId: from, continuedInSessionId: to });
}

function writeSession(root: string, name: string, lines: string[]): void {
  mkdirSync(join(root, "projects", "-p"), { recursive: true });
  writeFileSync(join(root, "projects", "-p", `${name}.jsonl`), `${lines.join("\n")}\n`);
}

// A (bbbb-A) ran X and was continued in B (aaaa-B), whose transcript repeats X with its own sessionId and adds Y.
// B's path sorts before A's, so a single run reads B first.
function writeContinuation(root: string, only?: "A" | "B"): void {
  if (only !== "B") {
    writeSession(root, "bbbb-A", [
      request("bbbb-A", "X", "2026-09-17T10:00:00.000Z"),
      link("bbbb-A", "aaaa-B", "2026-09-17T10:05:00.000Z"),
    ]);
  }
  if (only !== "A") {
    writeSession(root, "aaaa-B", [
      request("aaaa-B", "X", "2026-09-17T10:00:00.000Z"),
      request("aaaa-B", "Y", "2026-09-17T11:00:00.000Z"),
    ]);
  }
}

function continuationState(store: Store): unknown {
  return {
    requests: store.db
      .prepare("SELECT message_id, session_id FROM requests ORDER BY message_id")
      .all()
      .map((row) => ({ ...row })),
    sessions: store.db
      .prepare("SELECT session_id, first_ts, last_ts FROM sessions ORDER BY session_id")
      .all()
      .map((row) => ({ ...row })),
    links: count(store, "events WHERE type = 'continued_in'"),
  };
}

const CONTINUATION = {
  requests: [
    { message_id: "msg_X", session_id: "bbbb-A" },
    { message_id: "msg_Y", session_id: "aaaa-B" },
  ],
  sessions: [
    { session_id: "aaaa-B", first_ts: "2026-09-17T11:00:00.000Z", last_ts: "2026-09-17T11:00:00.000Z" },
    { session_id: "bbbb-A", first_ts: "2026-09-17T10:00:00.000Z", last_ts: "2026-09-17T10:00:00.000Z" },
  ],
  links: 1,
};

test("a continued session: both files read in one run give the copied request to the predecessor", () => {
  const root = tempDir();
  writeContinuation(root);
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, root);
  assert.deepEqual(continuationState(store), CONTINUATION);
  store.close();
});

test("a continued session: the predecessor read first and the successor later gives the same rows", () => {
  const root = tempDir();
  writeContinuation(root, "A");
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, root);
  writeContinuation(root);
  ingest(store, root);
  assert.deepEqual(continuationState(store), CONTINUATION);
  store.close();
});

test("a continued session: the successor read first and the predecessor later gives the same rows", () => {
  const root = tempDir();
  writeContinuation(root, "B");
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, root);
  writeContinuation(root);
  ingest(store, root);
  assert.deepEqual(continuationState(store), CONTINUATION);
  store.close();
});

test("a chain A to B to C keeps each request with the session that ran it", () => {
  const root = tempDir();
  writeSession(root, "z-A", [
    request("z-A", "X", "2026-09-17T10:00:00.000Z"),
    link("z-A", "y-B", "2026-09-17T10:05:00.000Z"),
  ]);
  writeSession(root, "y-B", [
    request("y-B", "X", "2026-09-17T10:00:00.000Z"),
    request("y-B", "Y", "2026-09-17T11:00:00.000Z"),
    link("y-B", "x-C", "2026-09-17T11:05:00.000Z"),
  ]);
  writeSession(root, "x-C", [
    request("x-C", "X", "2026-09-17T10:00:00.000Z"),
    request("x-C", "Y", "2026-09-17T11:00:00.000Z"),
    request("x-C", "Z", "2026-09-17T12:00:00.000Z"),
  ]);
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, root);
  const rows = store.db
    .prepare("SELECT message_id, session_id FROM requests ORDER BY message_id")
    .all()
    .map((row) => ({ ...row }));
  assert.deepEqual(rows, [
    { message_id: "msg_X", session_id: "z-A" },
    { message_id: "msg_Y", session_id: "y-B" },
    { message_id: "msg_Z", session_id: "x-C" },
  ]);
  store.close();
});

test("a session with no continued-in link keeps all its requests and its own range", () => {
  const root = tempDir();
  writeSession(root, "only", [
    request("only", "X", "2026-09-17T10:00:00.000Z"),
    request("only", "Y", "2026-09-17T11:00:00.000Z"),
  ]);
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, root);
  const first = store.db.prepare("SELECT first_ts FROM sessions").get();
  assert.equal(first?.first_ts, "2026-09-17T10:00:00.000Z");
  store.close();
});

test("one session whose cwd moved into a removed worktree stays on one project", () => {
  const repo = realpathSync(tempDir());
  execFileSync("git", ["-C", repo, "init", "-q"]);
  const root = tempDir();
  const slug = repo.replace(/[^A-Za-z0-9]/g, "-");
  mkdirSync(join(root, "projects", slug), { recursive: true });
  const at = (id: string, cwd: string) =>
    JSON.stringify({
      type: "assistant",
      uuid: `u${id}`,
      requestId: `r${id}`,
      timestamp: `2026-09-17T10:0${id}:00.000Z`,
      sessionId: "s1",
      cwd,
      message: {
        id: `m${id}`,
        model: "claude-opus-5",
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
    });
  writeFileSync(
    join(root, "projects", slug, "s1.jsonl"),
    `${[at("1", repo), at("2", join(repo, ".claude", "worktrees", "w")), at("3", join(repo, ".claude", "worktrees", "w"))].join("\n")}\n`,
  );
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, root);
  const roots = store.db.prepare("SELECT DISTINCT project_root FROM requests").all();
  assert.deepEqual(
    roots.map((row) => row.project_root),
    [repo],
  );
  store.close();
});

test("a session known only from a cost-state stores the slug as project_root", () => {
  const root = tempDir();
  writeSession(root, "only-cost", [
    JSON.stringify({ type: "cost-state", sessionId: "s7", totalCostUSD: 0, modelUsage: {} }),
  ]);
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, root);
  const row = {
    ...store.db.prepare("SELECT project_root, cc_cost_usd FROM sessions WHERE session_id = 's7'").get(),
  };
  assert.deepEqual(row, { project_root: "-p", cc_cost_usd: 0 });
  store.close();
});

function agentCopy(agentId: string, attribution: string) {
  return {
    tsUtc: "2026-10-01T10:00:00.000Z",
    tool: "claude_code",
    sessionId: "s",
    model: "claude-opus-5",
    messageId: "m-multi",
    requestKey: "r-multi",
    agentId,
    attributionAgent: attribution,
    output: 5,
  };
}

test("a request copied into several subagent files resolves to the smallest agent id in either order", () => {
  const rows = (copies: ReturnType<typeof agentCopy>[]) => {
    const store = openStore(join(tempDir(), "m.db"));
    for (const copy of copies) upsertRequests(store, [copy]);
    const row = { ...store.db.prepare("SELECT agent_id, attribution_agent FROM requests").get() };
    store.close();
    return row;
  };
  const first = agentCopy("a1", "Explore");
  const second = agentCopy("a2", "Plan");
  const third = agentCopy("a0", "Review");
  assert.deepEqual(rows([first, second, third]), { agent_id: "a0", attribution_agent: "Review" });
  assert.deepEqual(rows([third, second, first]), { agent_id: "a0", attribution_agent: "Review" });
  assert.deepEqual(rows([second, third, first]), { agent_id: "a0", attribution_agent: "Review" });
});

test("requests and the session of a vanished checkout inside another repo stay on the slug", () => {
  const outer = realpathSync(tempDir());
  execFileSync("git", ["-C", outer, "init", "-q"]);
  const gone = join(outer, "inner-v7");
  const slug = gone.replace(/[^A-Za-z0-9]/g, "-");
  const root = tempDir();
  mkdirSync(join(root, "projects", slug), { recursive: true });
  writeFileSync(
    join(root, "projects", slug, "s1.jsonl"),
    `${JSON.stringify({
      type: "assistant",
      uuid: "u1",
      requestId: "r1",
      timestamp: "2026-09-17T10:00:00.000Z",
      sessionId: "s1",
      cwd: gone,
      message: {
        id: "m1",
        model: "claude-opus-5",
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
    })}\n`,
  );
  const store = openStore(join(tempDir(), "m.db"));
  ingest(store, root);
  assert.equal(store.db.prepare("SELECT project_root FROM requests").get()?.project_root, slug);
  assert.equal(store.db.prepare("SELECT project_root FROM sessions").get()?.project_root, slug);
  store.close();
});

function streamedLine(uuid: string, ts: string, output: number): string {
  return JSON.stringify({
    type: "assistant",
    uuid,
    timestamp: ts,
    sessionId: "s1",
    cwd: "/vanished/gateway",
    message: {
      id: "msg_a",
      model: "claude-opus-5-5",
      usage: {
        input_tokens: 100,
        output_tokens: output,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
  });
}

test("one message streamed in three lines without a requestId is one request with the greatest counts", () => {
  const root = tempDir();
  mkdirSync(join(root, "projects", "-vanished-gateway"), { recursive: true });
  writeFileSync(
    join(root, "projects", "-vanished-gateway", "s1.jsonl"),
    `${[
      streamedLine("11111111-1111-4111-8111-111111111111", "2026-10-01T10:00:00.000Z", 1),
      streamedLine("22222222-2222-4222-8222-222222222222", "2026-10-01T10:00:01.000Z", 1),
      streamedLine("33333333-3333-4333-8333-333333333333", "2026-10-01T10:00:02.000Z", 250),
    ].join("\n")}\n`,
  );
  const store = openStore(join(tempDir(), "m.db"));
  assert.equal(ingest(store, root).inserted, 1);
  assert.deepEqual(
    store.db
      .prepare("SELECT message_id, input, output, ts_utc FROM requests")
      .all()
      .map((row) => ({ ...row })),
    [{ message_id: "msg_a", input: 100, output: 250, ts_utc: "2026-10-01T10:00:00.000Z" }],
  );
  store.close();
});
