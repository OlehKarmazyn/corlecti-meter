import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createClaudeCodeSource } from "../../src/sources/claude-code/index.js";
import { runIngest } from "../../src/sources/ingest.js";
import type { Source } from "../../src/sources/types.js";
import { readFamilies } from "../../src/store/families.js";
import { readForks } from "../../src/store/forks.js";
import { openStore, type Store } from "../../src/store/index.js";
import { remoteHostId } from "../../src/store/remotes.js";
import { readRateLimitHits } from "../../src/store/rollup.js";
import { readOwners, readTurns } from "../../src/store/turns.js";

// When Claude Code worked and when it waited: the turns, the answers of a person and the compactions of a transcript.
// Times are minutes (or minutes and seconds) of 2026-10-01.

const at = (time: string): string => `2026-10-01T${time.length === 5 ? `${time}:00` : time}.000Z`;

type More = Record<string, unknown>;

/** What opens a turn: a prompt with Claude Code's word for who sent it; null: an older version, which has no word. */
function prompt(session: string, time: string, turnOrigin: unknown = "human", more: More = {}): string {
  return JSON.stringify({
    type: "user",
    timestamp: at(time),
    sessionId: session,
    turnOrigin,
    message: { role: "user", content: "words" },
    ...more,
  });
}

/** One answer; `id` names the request, so a copy of it in another session has the same one. */
function answer(session: string, time: string, id = `${session}-${time}`, more: More = {}): string {
  return JSON.stringify({
    type: "assistant",
    requestId: `req_${id}`,
    timestamp: at(time),
    sessionId: session,
    cwd: "/nonexistent/app",
    message: {
      id: `msg_${id}`,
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

/** An answer that calls a tool. */
function call(session: string, time: string, tool: string, toolId: string, more: More = {}): string {
  return JSON.stringify({
    type: "assistant",
    requestId: `req_${toolId}`,
    timestamp: at(time),
    sessionId: session,
    cwd: "/nonexistent/app",
    message: {
      id: `msg_${toolId}`,
      model: "claude-opus-5-5",
      usage: {
        input_tokens: 1000,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
      content: [{ type: "tool_use", id: toolId, name: tool, input: {} }],
    },
    ...more,
  });
}

function result(session: string, time: string, toolId: string, more: More = {}, error = false): string {
  return JSON.stringify({
    type: "user",
    timestamp: at(time),
    sessionId: session,
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: toolId, content: "words", is_error: error }],
    },
    ...more,
  });
}

/** Claude Code's own record of the end of a turn. */
function ended(session: string, time: string, durationMs: unknown, more: More = {}): string {
  return JSON.stringify({
    type: "system",
    subtype: "turn_duration",
    timestamp: at(time),
    sessionId: session,
    durationMs,
    ...more,
  });
}

function costState(session: string): string {
  return JSON.stringify({ type: "cost-state", sessionId: session, totalCostUSD: 1 });
}

/** The first record after a restart that goes on with a turn. */
function restart(session: string, time: string, more: More = {}): string {
  return JSON.stringify({
    type: "user",
    timestamp: at(time),
    sessionId: session,
    isMeta: true,
    turnPosition: { promptIndex: 1, turnIndex: 1 },
    message: { role: "user", content: [{ type: "text", text: "words" }] },
    ...more,
  });
}

function continuedIn(session: string, time: string, successor: string): string {
  return JSON.stringify({
    type: "continued-in",
    timestamp: at(time),
    sessionId: session,
    continuedInSessionId: successor,
  });
}

function write(root: string, name: string, lines: string[]): string {
  const path = join(root, "projects", "-app", `${name}.jsonl`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${lines.join("\n")}\n`);
  return path;
}

function logs(files: Record<string, string[]>): string {
  const root = mkdtempSync(join(tmpdir(), "meter-turns-"));
  mkdirSync(join(root, "projects", "-app"), { recursive: true });
  for (const [name, lines] of Object.entries(files)) write(root, name, lines);
  return root;
}

function newStore(): Store {
  return openStore(join(mkdtempSync(join(tmpdir(), "meter-turns-db-")), "m.db"));
}

function ingest(store: Store, root: string, source: Source = createClaudeCodeSource()) {
  return runIngest(source, root, { reader: store, writer: store });
}

/** The stored rows of one type as they are, payload included, so the order of its keys counts. */
function stored(store: Store, type: string): unknown[] {
  return store.db
    .prepare("SELECT session_id, ts_utc, payload FROM events WHERE type = ? ORDER BY session_id, ts_utc, id")
    .all(type)
    .map((row) => [row.session_id, row.ts_utc, row.payload]);
}

/** The rows of one type after one file of the session `s` was read; the file must hold no skipped line. */
function rowsOf(type: string, lines: string[], name = "s"): unknown[] {
  const store = newStore();
  assert.equal(ingest(store, logs({ [name]: lines })).skippedLines, 0);
  return stored(store, type);
}

// --- what is stored: turns ---

test("a turn that Claude Code closed keeps its start, end, own figure, who began it and the agents left running", () => {
  const rows = rowsOf("turn", [
    prompt("s", "10:00"),
    answer("s", "10:01"),
    ended("s", "10:02", 119_000, { pendingBackgroundAgentCount: 3 }),
    prompt("s", "10:10", "task_notification"),
    answer("s", "10:11"),
    ended("s", "10:12", 120_000),
  ]);
  assert.deepEqual(rows, [
    [
      "s",
      "2026-10-01T10:00:00.000Z",
      '{"endTs":"2026-10-01T10:02:00.000Z","workedMs":119000,"origin":"human","pendingBackground":3}',
    ],
    [
      "s",
      "2026-10-01T10:10:00.000Z",
      '{"endTs":"2026-10-01T10:12:00.000Z","workedMs":120000,"origin":"task_notification","pendingBackground":0}',
    ],
  ]);
});

test("a figure that is no whole number from 0 is null, and the turn stays", () => {
  for (const figure of [-1, 1.5, "60000", null, undefined]) {
    assert.deepEqual(
      rowsOf("turn", [prompt("s", "10:00"), answer("s", "10:01"), ended("s", "10:02", figure)]),
      [
        [
          "s",
          "2026-10-01T10:00:00.000Z",
          '{"endTs":"2026-10-01T10:02:00.000Z","workedMs":null,"origin":"human","pendingBackground":0}',
        ],
      ],
    );
  }
});

test("a turn that the next one ends has the time of its last work and no figure", () => {
  const rows = rowsOf("turn", [
    prompt("s", "10:00"),
    call("s", "10:01", "Bash", "t1"),
    result("s", "10:03", "t1"),
    // hours later, before the next prompt: none of these is work of the turn
    JSON.stringify({ type: "user", timestamp: at("12:00"), sessionId: "s", message: { content: "/model" } }),
    JSON.stringify({ type: "system", subtype: "away_summary", timestamp: at("12:01"), sessionId: "s" }),
    JSON.stringify({
      type: "assistant",
      timestamp: at("12:02"),
      sessionId: "s",
      message: { model: "<synthetic>" },
    }),
    prompt("s", "12:03"),
  ]);
  assert.deepEqual(rows, [
    [
      "s",
      "2026-10-01T10:00:00.000Z",
      '{"endTs":"2026-10-01T10:03:00.000Z","workedMs":null,"origin":"human","pendingBackground":null}',
    ],
  ]);
});

test("the record of an interruption is the end of the turn it interrupts", () => {
  const rows = rowsOf("turn", [
    prompt("s", "10:00"),
    answer("s", "10:01"),
    JSON.stringify({
      type: "user",
      timestamp: at("10:04"),
      sessionId: "s",
      interruptedMessageId: "msg_1",
      message: { role: "user", content: [{ type: "text", text: "words" }] },
    }),
    prompt("s", "10:30"),
  ]);
  assert.deepEqual(rows, [
    [
      "s",
      "2026-10-01T10:00:00.000Z",
      '{"endTs":"2026-10-01T10:04:00.000Z","workedMs":null,"origin":"human","pendingBackground":null}',
    ],
  ]);
});

test("the cost record at the end of a run closes its turn, and a figure that comes later is ignored", () => {
  const rows = rowsOf("turn", [
    prompt("s", "10:00", "sdk"),
    answer("s", "10:01"),
    answer("s", "10:05"),
    costState("s"),
    ended("s", "10:30", 60_000),
  ]);
  assert.deepEqual(rows, [
    [
      "s",
      "2026-10-01T10:00:00.000Z",
      '{"endTs":"2026-10-01T10:05:00.000Z","workedMs":null,"origin":"sdk","pendingBackground":null}',
    ],
  ]);
});

test("a prompt that no answer and no tool result follows is no turn, also when it was interrupted", () => {
  const interrupted = JSON.stringify({
    type: "user",
    timestamp: at("10:01"),
    sessionId: "s",
    interruptedMessageId: "msg_1",
    message: { role: "user", content: [] },
  });
  assert.deepEqual(rowsOf("turn", [prompt("s", "10:00"), interrupted, prompt("s", "10:02")]), []);
  assert.deepEqual(rowsOf("turn", [prompt("s", "10:00"), costState("s")]), []);
});

test("a turn still open at the end of the file, and an end without a turn, give nothing", () => {
  assert.deepEqual(rowsOf("turn", [prompt("s", "10:00"), answer("s", "10:01")]), []);
  assert.deepEqual(rowsOf("turn", [answer("s", "10:01"), ended("s", "10:02", 60_000)]), []);
});

test("before the first turnOrigin the kind of the origin opens a turn; after it, never", () => {
  const byKind = (time: string, kind: string) => prompt("s", time, null, { origin: { kind }, isMeta: true });
  const rows = rowsOf("turn", [
    byKind("10:00", "task-notification"),
    answer("s", "10:01"),
    ended("s", "10:02", 100_000),
    prompt("s", "10:10", "peer", { isMeta: true }),
    answer("s", "10:11"),
    byKind("10:12", "task-notification"),
    answer("s", "10:13"),
    ended("s", "10:14", 240_000),
  ]);
  assert.deepEqual(rows, [
    [
      "s",
      "2026-10-01T10:00:00.000Z",
      '{"endTs":"2026-10-01T10:02:00.000Z","workedMs":100000,"origin":"task_notification","pendingBackground":0}',
    ],
    [
      "s",
      "2026-10-01T10:10:00.000Z",
      '{"endTs":"2026-10-01T10:14:00.000Z","workedMs":240000,"origin":"peer","pendingBackground":0}',
    ],
  ]);
});

test("a tool result with the kind of an origin opens nothing", () => {
  const rows = rowsOf("turn", [
    prompt("s", "10:00", null, { origin: { kind: "human" } }),
    call("s", "10:01", "Bash", "t1"),
    result("s", "10:02", "t1", { origin: { kind: "human" } }),
    ended("s", "10:03", 180_000),
  ]);
  assert.deepEqual(rows, [
    [
      "s",
      "2026-10-01T10:00:00.000Z",
      '{"endTs":"2026-10-01T10:03:00.000Z","workedMs":180000,"origin":"human","pendingBackground":0}',
    ],
  ]);
});

test("a new word for who began a turn is kept, a text that is no code word is null and the turn counts", () => {
  const origins = (word: string) =>
    rowsOf("turn", [prompt("s", "10:00", word), answer("s", "10:01"), ended("s", "10:02", 1000)]).map(
      (row) => JSON.parse(String((row as unknown[])[2])).origin,
    );
  assert.deepEqual(origins("new_way"), ["new_way"]);
  assert.deepEqual(origins("Some words of a person"), [null]);
});

test("a turn that goes on after a restart is a second turn with its own figure and no known beginner", () => {
  const rows = rowsOf("turn", [
    prompt("s", "10:00"),
    answer("s", "10:05"),
    costState("s"),
    restart("s", "10:20"),
    answer("s", "10:21"),
    ended("s", "10:22", 120_000),
  ]);
  assert.deepEqual(rows, [
    [
      "s",
      "2026-10-01T10:00:00.000Z",
      '{"endTs":"2026-10-01T10:05:00.000Z","workedMs":null,"origin":"human","pendingBackground":null}',
    ],
    [
      "s",
      "2026-10-01T10:20:00.000Z",
      '{"endTs":"2026-10-01T10:22:00.000Z","workedMs":120000,"origin":null,"pendingBackground":0}',
    ],
  ]);
});

test("the record of a restart opens nothing while a turn is open, without isMeta, or as a tool result", () => {
  const open = rowsOf("turn", [
    prompt("s", "10:00"),
    answer("s", "10:01"),
    restart("s", "10:02"),
    answer("s", "10:03"),
    ended("s", "10:04", 240_000),
  ]);
  assert.deepEqual(open, [
    [
      "s",
      "2026-10-01T10:00:00.000Z",
      '{"endTs":"2026-10-01T10:04:00.000Z","workedMs":240000,"origin":"human","pendingBackground":0}',
    ],
  ]);
  const rest = [answer("s", "10:03"), ended("s", "10:04", 60_000)];
  assert.deepEqual(rowsOf("turn", [restart("s", "10:02", { isMeta: undefined }), ...rest]), []);
  assert.deepEqual(rowsOf("turn", [restart("s", "10:02", { turnPosition: undefined }), ...rest]), []);
  const position = { isMeta: true, turnPosition: { promptIndex: 1, turnIndex: 1 } };
  assert.deepEqual(rowsOf("turn", [result("s", "10:02", "t1", position), ...rest]), []);
});

test("a record of a sub-agent neither opens, closes nor extends a turn", () => {
  const side = { isSidechain: true, agentId: "a1" };
  const rows = rowsOf("turn", [
    prompt("s", "10:00"),
    answer("s", "10:01"),
    prompt("s", "10:02", "human", side),
    answer("s", "10:03", "side", side),
    ended("s", "10:04", 1000, side),
    prompt("s", "10:10"),
  ]);
  assert.deepEqual(rows, [
    [
      "s",
      "2026-10-01T10:00:00.000Z",
      '{"endTs":"2026-10-01T10:01:00.000Z","workedMs":null,"origin":"human","pendingBackground":null}',
    ],
  ]);
});

test("a stored copy of an API request opens nothing, extends nothing and is no answer of a person", () => {
  const blob = JSON.stringify({
    type: "api-request-blob",
    timestamp: at("10:30"),
    sessionId: "s",
    toolDenialKind: "user-rejected",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "words" }] },
  });
  const lines = [prompt("s", "10:00"), answer("s", "10:01"), blob, prompt("s", "10:40")];
  assert.deepEqual(rowsOf("turn", lines), [
    [
      "s",
      "2026-10-01T10:00:00.000Z",
      '{"endTs":"2026-10-01T10:01:00.000Z","workedMs":null,"origin":"human","pendingBackground":null}',
    ],
  ]);
  assert.deepEqual(rowsOf("decision", lines), []);
});

test("a malformed record stops nothing: a prompt without a time closes the turn before it and opens none", () => {
  const rows = rowsOf("turn", [
    JSON.stringify({ type: "user" }),
    JSON.stringify({ type: "user", message: { content: [null, 7, "x"] }, permissionDecision: "x" }),
    JSON.stringify({ type: "system", subtype: "compact_boundary", compactMetadata: "x" }),
    prompt("s", "10:00"),
    answer("s", "10:01"),
    JSON.stringify({ type: "system", subtype: "turn_duration", durationMs: 1 }),
    JSON.stringify({ type: "user", turnOrigin: "human", sessionId: "s" }),
    answer("s", "10:05"),
    ended("s", "10:06", 1000),
  ]);
  assert.deepEqual(rows, [
    [
      "s",
      "2026-10-01T10:00:00.000Z",
      '{"endTs":"2026-10-01T10:01:00.000Z","workedMs":null,"origin":"human","pendingBackground":null}',
    ],
  ]);
});

/** A session with every way a turn begins and ends. */
const long = [
  prompt("s", "10:00"),
  answer("s", "10:01"),
  ended("s", "10:02", 119_000, { pendingBackgroundAgentCount: 1 }),
  prompt("s", "10:05", "task_notification"),
  answer("s", "10:06"),
  // counts from the first prompt: the whole run
  ended("s", "10:07", 420_000),
  prompt("s", "10:10"),
  call("s", "10:11", "AskUserQuestion", "t1"),
  result("s", "10:15", "t1"),
  ended("s", "10:20", 600_000),
  // typed while the turn before was running
  prompt("s", "10:12"),
  answer("s", "10:21"),
  JSON.stringify({ type: "user", timestamp: at("10:22"), sessionId: "s", interruptedMessageId: "m" }),
  prompt("s", "10:30"),
  answer("s", "10:31"),
  JSON.stringify({
    type: "system",
    subtype: "compact_boundary",
    timestamp: at("10:32"),
    sessionId: "s",
    compactMetadata: { trigger: "auto", preTokens: 100, postTokens: 10, durationMs: 5 },
  }),
  answer("s", "10:33"),
  costState("s"),
  restart("s", "10:40"),
  answer("s", "10:41"),
  ended("s", "10:42", 120_000),
  prompt("s", "10:50", "scheduled"),
  answer("s", "10:51"),
  costState("s"),
];

test("a file read after every line in turn ends with the same rows as read once", () => {
  const once = newStore();
  ingest(once, logs({ s: long }));
  const grown = newStore();
  const root = logs({});
  for (let lines = 1; lines <= long.length; lines++) {
    write(root, "s", long.slice(0, lines));
    assert.equal(ingest(grown, root).files, 1);
  }
  for (const type of ["turn", "decision", "compaction"]) {
    assert.deepEqual(stored(grown, type), stored(once, type));
  }
  assert.equal(stored(once, "turn").length, 7);
  assert.equal(stored(once, "decision").length, 1);
  assert.equal(stored(once, "compaction").length, 1);
});

// --- what is stored: the answers of a person ---

test("a permission that a person gave or refused is kept with its question's time, never the tool's name", () => {
  const rows = rowsOf("decision", [
    call("s", "10:00", "Bash", "t1"),
    result("s", "10:07", "t1", { permissionDecision: { decision: "accept", source: "user_temporary" } }),
    call("s", "10:10", "Bash", "t2"),
    result(
      "s",
      "10:11",
      "t2",
      {
        toolDenialKind: "permission-rule",
        permissionDecision: { decision: "reject", source: "user_reject" },
      },
      true,
    ),
  ]);
  assert.deepEqual(rows, [
    [
      "s",
      "2026-10-01T10:07:00.000Z",
      '{"askedTs":"2026-10-01T10:00:00.000Z","kind":"permission","answer":"accept","agentId":null}',
    ],
    [
      "s",
      "2026-10-01T10:11:00.000Z",
      '{"askedTs":"2026-10-01T10:10:00.000Z","kind":"permission","answer":"reject","agentId":null}',
    ],
  ]);
});

test("what the settings or a hook decided is no answer of a person, whatever stands beside it", () => {
  for (const source of ["config", "hook"]) {
    assert.deepEqual(
      rowsOf("decision", [
        call("s", "10:00", "Bash", "t1"),
        result(
          "s",
          "10:01",
          "t1",
          { toolDenialKind: "user-rejected", permissionDecision: { decision: "reject", source } },
          true,
        ),
        call("s", "10:02", "AskUserQuestion", "t2"),
        result("s", "10:03", "t2", { permissionDecision: { decision: "accept", source } }),
      ]),
      [],
    );
  }
});

test("without Claude Code's word on the decision, a call the person refused is a reject", () => {
  assert.deepEqual(
    rowsOf("decision", [
      call("s", "10:00", "Bash", "t1"),
      result("s", "10:01", "t1", { toolDenialKind: "user-rejected" }, true),
      call("s", "10:02", "ExitPlanMode", "t2"),
      result("s", "10:03", "t2", { toolDenialKind: "user-rejected" }, true),
    ]),
    [
      [
        "s",
        "2026-10-01T10:01:00.000Z",
        '{"askedTs":"2026-10-01T10:00:00.000Z","kind":"permission","answer":"reject","agentId":null}',
      ],
      [
        "s",
        "2026-10-01T10:03:00.000Z",
        '{"askedTs":"2026-10-01T10:02:00.000Z","kind":"question","answer":"reject","agentId":null}',
      ],
    ],
  );
});

test("a question and a plan that were answered are an accept; one that failed or was cancelled is no answer", () => {
  assert.deepEqual(
    rowsOf("decision", [
      call("s", "10:00", "AskUserQuestion", "t1"),
      result("s", "10:05", "t1"),
      call("s", "10:06", "ExitPlanMode", "t2"),
      result("s", "10:08", "t2"),
      call("s", "10:10", "AskUserQuestion", "t3"),
      result("s", "10:11", "t3", {}, true),
      call("s", "10:12", "AskUserQuestion", "t4"),
      result("s", "10:13", "t4", { toolDenialKind: "cancelled" }),
      // before Claude Code said who decided, nothing tells an approval
      call("s", "10:14", "Bash", "t5"),
      result("s", "10:15", "t5"),
    ]),
    [
      [
        "s",
        "2026-10-01T10:05:00.000Z",
        '{"askedTs":"2026-10-01T10:00:00.000Z","kind":"question","answer":"accept","agentId":null}',
      ],
      [
        "s",
        "2026-10-01T10:08:00.000Z",
        '{"askedTs":"2026-10-01T10:06:00.000Z","kind":"question","answer":"accept","agentId":null}',
      ],
    ],
  );
});

test("an answer whose call is not in the file has no time of asking; a decision that is no code word is null", () => {
  assert.deepEqual(
    rowsOf("decision", [
      result("s", "10:01", "gone", {
        permissionDecision: { decision: "Yes, but only once", source: "user_temporary" },
      }),
    ]),
    [["s", "2026-10-01T10:01:00.000Z", '{"askedTs":null,"kind":"permission","answer":null,"agentId":null}']],
  );
});

// --- what is stored: compactions ---

test("a compaction keeps its trigger, tokens and time; what is missing or no code word is null", () => {
  const compaction = (time: string, compactMetadata: unknown) =>
    JSON.stringify({
      type: "system",
      subtype: "compact_boundary",
      timestamp: at(time),
      sessionId: "s",
      compactMetadata,
    });
  assert.deepEqual(
    rowsOf("compaction", [
      compaction("10:00", { trigger: "auto", preTokens: 371454, postTokens: 54876, durationMs: 24 }),
      compaction("10:01", { trigger: "Some words", preTokens: 5 }),
      compaction("10:02", undefined),
    ]),
    [
      [
        "s",
        "2026-10-01T10:00:00.000Z",
        '{"trigger":"auto","preTokens":371454,"postTokens":54876,"durationMs":24,"agentId":null}',
      ],
      [
        "s",
        "2026-10-01T10:01:00.000Z",
        '{"trigger":null,"preTokens":5,"postTokens":null,"durationMs":null,"agentId":null}',
      ],
      [
        "s",
        "2026-10-01T10:02:00.000Z",
        '{"trigger":null,"preTokens":null,"postTokens":null,"durationMs":null,"agentId":null}',
      ],
    ],
  );
});

test("a sub-agent's file gives no turn; its answers of a person and compactions name the agent", () => {
  const side = { isSidechain: true, agentId: "a1" };
  const store = newStore();
  ingest(
    store,
    logs({
      "s/subagents/agent-a1": [
        prompt("s", "10:00", null, { ...side, origin: { kind: "human" } }),
        call("s", "10:01", "Bash", "t1", side),
        result("s", "10:02", "t1", { ...side, toolDenialKind: "user-rejected" }, true),
        JSON.stringify({
          type: "system",
          subtype: "compact_boundary",
          timestamp: at("10:03"),
          sessionId: "s",
          compactMetadata: { trigger: "manual" },
          ...side,
        }),
        prompt("s", "10:04", null, { ...side, origin: { kind: "peer" } }),
        answer("s", "10:05", "x", side),
        ended("s", "10:06", 1000, side),
      ],
    }),
  );
  assert.deepEqual(stored(store, "turn"), []);
  assert.deepEqual(stored(store, "decision"), [
    [
      "s",
      "2026-10-01T10:02:00.000Z",
      '{"askedTs":"2026-10-01T10:01:00.000Z","kind":"permission","answer":"reject","agentId":"a1"}',
    ],
  ]);
  assert.deepEqual(stored(store, "compaction"), [
    [
      "s",
      "2026-10-01T10:03:00.000Z",
      '{"trigger":"manual","preTokens":null,"postTokens":null,"durationMs":null,"agentId":"a1"}',
    ],
  ]);
});

test("no text of the new records reaches any table", () => {
  const store = newStore();
  const secret = { content: "SECRET words", name: "SECRET", body: "SECRET words" };
  const root = logs({
    s: [
      prompt("s", "10:00", "SECRET words of a person", {
        origin: { kind: "SECRET words", ...secret, handbackReportText: "SECRET" },
        message: { role: "user", content: "SECRET" },
      }),
      JSON.stringify({
        type: "assistant",
        requestId: "r1",
        timestamp: at("10:01"),
        sessionId: "s",
        message: {
          id: "m1",
          model: "claude-opus-5-5",
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
          content: [
            { type: "text", text: "SECRET" },
            { type: "tool_use", id: "t1", name: "SECRET_tool", input: { command: "SECRET" } },
            { type: "tool_use", id: "t2", name: "AskUserQuestion", input: { question: "SECRET" } },
          ],
        },
      }),
      result("s", "10:02", "t1", {
        message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "SECRET" }] },
        toolUseResult: "SECRET",
        toolDenialKind: "SECRET",
        permissionDecision: { decision: "SECRET words", source: "user_SECRET", reasonCode: "SECRET" },
      }),
      result("s", "10:03", "t2", {
        message: { content: [{ type: "tool_result", tool_use_id: "t2", content: "SECRET" }] },
        toolUseResult: { answers: { SECRET: "SECRET" } },
      }),
      JSON.stringify({
        type: "system",
        subtype: "compact_boundary",
        timestamp: at("10:04"),
        sessionId: "s",
        content: "SECRET",
        compactMetadata: {
          trigger: "SECRET words",
          preTokens: "SECRET",
          preCompactDiscoveredTools: ["SECRET"],
        },
      }),
      ended("s", "10:05", "SECRET", { content: "SECRET", pendingBackgroundAgentCount: "SECRET" }),
    ],
  });
  ingest(store, root);
  assert.equal(stored(store, "turn").length, 1);
  assert.equal(stored(store, "decision").length, 2);
  assert.equal(stored(store, "compaction").length, 1);
  const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  for (const { name } of tables) {
    const rows = store.db.prepare(`SELECT * FROM "${name}"`).all();
    assert.doesNotMatch(JSON.stringify(rows), /secret/i, String(name));
  }
});

test("a store of parser version 2 read again keeps every older row, gets the turns, and is read once", () => {
  const root = logs({
    s: long,
    fork: [prompt("fork", "10:00"), answer("fork", "10:01", "s-10:01"), continuedIn("fork", "10:02", "next")],
  });
  const store = newStore();
  ingest(store, root);
  store.db.exec("DELETE FROM events WHERE type IN ('turn', 'decision', 'compaction')");
  store.db.exec("UPDATE meta SET value = '2' WHERE key = 'parser_version:claude_code'");
  const all = () => [
    ...["requests", "sessions", "prompts"].map((table) => store.db.prepare(`SELECT * FROM ${table}`).all()),
    store.db.prepare("SELECT * FROM events WHERE type NOT IN ('turn', 'decision', 'compaction')").all(),
  ];
  const before = all();
  assert.equal(ingest(store, root).files, 2);
  assert.deepEqual(all(), before);
  assert.equal(stored(store, "turn").length, 7);
  assert.equal(ingest(store, root).files, 0);
});

test("a turn does not widen the times of its session", () => {
  const store = newStore();
  ingest(store, logs({ s: [prompt("s", "09:00"), answer("s", "10:01"), ended("s", "11:00", 1000)] }));
  const { first_ts, last_ts } = store.db.prepare("SELECT first_ts, last_ts FROM sessions").get() ?? {};
  assert.deepEqual([first_ts, last_ts], ["2026-10-01T10:01:00.000Z", "2026-10-01T10:01:00.000Z"]);
});

// --- readTurns ---

/** What `readTurns` says of one session, short: start, end, wall, worked, record. */
function turnsOf(store: Store, session: string): unknown[] {
  return (readTurns(store, [session]).get(session) ?? []).map((turn) => {
    assert.equal(turn.sessionId, session);
    return [turn.startTs.slice(11, 19), turn.endTs.slice(11, 19), turn.wallMs, turn.workedMs, turn.record];
  });
}

test("a turn is read with its wall time, Claude Code's figure, who began it and the agents left running", () => {
  const store = newStore();
  ingest(
    store,
    logs({
      s: [
        prompt("s", "10:00"),
        answer("s", "10:01"),
        ended("s", "10:02", 90_000, { pendingBackgroundAgentCount: 2 }),
      ],
    }),
  );
  assert.deepEqual(readTurns(store, ["s"]).get("s"), [
    {
      sessionId: "s",
      startTs: "2026-10-01T10:00:00.000Z",
      endTs: "2026-10-01T10:02:00.000Z",
      wallMs: 120_000,
      workedMs: 90_000,
      record: "turn",
      origin: "human",
      pendingBackground: 2,
    },
  ]);
});

test("a figure that counts a whole run belongs to no turn; one a little longer than the turn is cut to it", () => {
  const store = newStore();
  ingest(
    store,
    logs({
      s: [
        prompt("s", "10:00"),
        answer("s", "10:01"),
        ended("s", "10:02", 119_000, { pendingBackgroundAgentCount: 1 }),
        prompt("s", "10:10", "task_notification"),
        answer("s", "10:11"),
        ended("s", "10:12", 720_000),
        prompt("s", "10:20"),
        answer("s", "10:20:30"),
        ended("s", "10:21", 65_000),
        prompt("s", "10:30"),
        answer("s", "10:30:30"),
        ended("s", "10:31", 65_001),
        prompt("s", "10:40"),
        answer("s", "10:41"),
        costState("s"),
      ],
    }),
  );
  assert.deepEqual(turnsOf(store, "s"), [
    ["10:00:00", "10:02:00", 120_000, 119_000, "turn"],
    ["10:10:00", "10:12:00", 120_000, null, "run"],
    ["10:20:00", "10:21:00", 60_000, 60_000, "turn"],
    ["10:30:00", "10:31:00", 60_000, null, "run"],
    ["10:40:00", "10:41:00", 60_000, null, "none"],
  ]);
});

test("a prompt typed during the turn before it starts when that turn ends: no overlap", () => {
  const store = newStore();
  ingest(
    store,
    logs({
      s: [
        prompt("s", "10:00"),
        answer("s", "10:01"),
        ended("s", "10:20", 1_200_000),
        prompt("s", "09:55"),
        answer("s", "10:21"),
        ended("s", "10:25", 300_000),
      ],
    }),
  );
  assert.deepEqual(turnsOf(store, "s"), [
    ["10:00:00", "10:20:00", 1_200_000, 1_200_000, "turn"],
    ["10:20:00", "10:25:00", 300_000, 300_000, "turn"],
  ]);
});

/** A -> B -> C continue one conversation; `fork` repeats the first turn of A without a mark. */
const chain = {
  a: [
    prompt("a", "10:00"),
    answer("a", "10:01", "one"),
    ended("a", "10:02", 120_000),
    prompt("a", "10:10"),
    answer("a", "10:11", "two"),
    costState("a"),
    continuedIn("a", "10:12", "b"),
  ],
  b: [
    prompt("b", "10:00"),
    answer("b", "10:01", "one"),
    ended("b", "10:02", 120_000),
    // cut off in a: goes on here, and the figure counts only from here
    prompt("b", "10:10"),
    answer("b", "10:11", "two"),
    answer("b", "10:19", "three"),
    ended("b", "10:20", 400_000),
    prompt("b", "10:30"),
    answer("b", "10:31", "four"),
    ended("b", "10:32", 120_000),
    continuedIn("b", "10:33", "c"),
  ],
  c: [
    prompt("c", "10:00"),
    answer("c", "10:01", "one"),
    ended("c", "10:02", 120_000),
    prompt("c", "10:30"),
    answer("c", "10:31", "four"),
    ended("c", "10:32", 120_000),
    prompt("c", "10:40"),
    answer("c", "10:41", "five"),
    ended("c", "10:42", 120_000),
  ],
  fork: [
    prompt("fork", "10:00"),
    answer("fork", "10:01", "one"),
    ended("fork", "10:02", 120_000),
    prompt("fork", "11:00"),
    answer("fork", "11:01", "six"),
    ended("fork", "11:02", 120_000),
  ],
};

/** Reads the files one by one in this order. */
function ingestInOrder(files: Record<string, string[]>, order: string[]): { store: Store; root: string } {
  const store = newStore();
  const root = logs({});
  for (const name of order) {
    write(root, name, files[name] ?? []);
    ingest(store, root);
  }
  return { store, root };
}

test("a copied turn belongs to the session that ran it, in a chain and in a fork, whichever file is read first", () => {
  for (const order of [
    ["a", "b", "c", "fork"],
    ["fork", "c", "b", "a"],
  ]) {
    const { store } = ingestInOrder(chain, order);
    assert.deepEqual(turnsOf(store, "a"), [
      ["10:00:00", "10:02:00", 120_000, 120_000, "turn"],
      // the cost record ended it in a, its own record 9 minutes later in b: no figure covers all of it
      ["10:10:00", "10:20:00", 600_000, null, "none"],
    ]);
    assert.deepEqual(turnsOf(store, "b"), [["10:30:00", "10:32:00", 120_000, 120_000, "turn"]]);
    assert.deepEqual(turnsOf(store, "c"), [["10:40:00", "10:42:00", 120_000, 120_000, "turn"]]);
    assert.deepEqual(turnsOf(store, "fork"), [["11:00:00", "11:02:00", 120_000, 120_000, "turn"]]);
  }
});

test("a cut-off turn whose later end two files repeat still has no figure, whichever file is read first", () => {
  const files = {
    a: [prompt("a", "10:00"), answer("a", "10:01", "one"), costState("a"), continuedIn("a", "10:02", "b")],
    b: [
      prompt("b", "10:00"),
      answer("b", "10:01", "one"),
      answer("b", "10:19", "two"),
      ended("b", "10:20", 60_000),
      continuedIn("b", "10:21", "c"),
    ],
    c: [
      prompt("c", "10:00"),
      answer("c", "10:01", "one"),
      answer("c", "10:19", "two"),
      ended("c", "10:20", 60_000),
    ],
  };
  for (const order of [
    ["a", "b", "c"],
    ["c", "b", "a"],
  ]) {
    const { store } = ingestInOrder(files, order);
    assert.deepEqual(turnsOf(store, "a"), [["10:00:00", "10:20:00", 1_200_000, null, "none"]]);
  }
});

test("the owner of a time is the session readTurns gives the turn to, inside and after the shared stretch", () => {
  const { store } = ingestInOrder(chain, ["a", "b", "c", "fork"]);
  const ownerOf = readOwners(store);
  assert.equal(ownerOf("fork", at("10:00"), "turn"), "a");
  assert.equal(ownerOf("fork", at("11:00"), "turn"), "fork");
  assert.equal(ownerOf("c", at("10:00"), "turn"), "a");
  assert.equal(ownerOf("c", at("10:30"), "turn"), "b");
  assert.equal(ownerOf("c", at("10:40"), "turn"), "c");
  assert.equal(ownerOf("b", at("10:10"), "turn"), "a");
  assert.equal(ownerOf("never seen", at("10:00"), "turn"), "never seen");
  for (const [sessionId, turns] of readTurns(store, ["a", "b", "c", "fork"])) {
    for (const turn of turns) assert.equal(ownerOf(sessionId, turn.startTs, "turn"), sessionId);
  }
});

/** What `source` holds, as `/branch` copies it into another session: the same records under its id, each marked. */
function branched(lines: string[], source: string, session: string): string[] {
  return lines.map((line) =>
    JSON.stringify({ ...JSON.parse(line), sessionId: session, forkedFrom: { sessionId: source } }),
  );
}

test("a copied turn that holds only an API error, the last one before the fork, is the source's", () => {
  const a = [
    prompt("a", "10:00"),
    answer("a", "10:01", "one"),
    ended("a", "10:02", 120_000),
    prompt("a", "10:10"),
    JSON.stringify({
      type: "assistant",
      timestamp: at("10:11"),
      sessionId: "a",
      message: { model: "<synthetic>" },
    }),
    ended("a", "10:12", 120_000),
  ];
  const own = [prompt("b", "10:20"), answer("b", "10:21", "two"), ended("b", "10:22", 120_000)];
  const files = { a, b: [...branched(a, "a", "b"), ...own] };
  for (const order of [
    ["a", "b"],
    ["b", "a"],
  ]) {
    const { store } = ingestInOrder(files, order);
    assert.deepEqual(turnsOf(store, "a"), [
      ["10:00:00", "10:02:00", 120_000, 120_000, "turn"],
      ["10:10:00", "10:12:00", 120_000, 120_000, "turn"],
    ]);
    assert.deepEqual(turnsOf(store, "b"), [["10:20:00", "10:22:00", 120_000, 120_000, "turn"]]);
  }
});

test("a refusal and a compaction that are the last records before a fork are the source's", () => {
  const a = [
    prompt("a", "10:00"),
    call("a", "10:01", "Bash", "t1"),
    result("a", "10:12", "t1", { toolDenialKind: "user-rejected" }, true),
    JSON.stringify({
      type: "system",
      subtype: "compact_boundary",
      timestamp: at("10:15"),
      sessionId: "a",
      compactMetadata: { trigger: "manual" },
    }),
  ];
  const own = [
    prompt("b", "10:20"),
    call("b", "10:21", "Bash", "t2"),
    result("b", "10:22", "t2", { toolDenialKind: "user-rejected" }, true),
  ];
  const files = { a, b: [...branched(a, "a", "b"), ...own] };
  for (const order of [
    ["a", "b"],
    ["b", "a"],
  ]) {
    const { store } = ingestInOrder(files, order);
    assert.equal(stored(store, "decision").length, 3);
    assert.equal(stored(store, "compaction").length, 2);
    const ownerOf = readOwners(store);
    assert.equal(ownerOf("a", at("10:12"), "decision"), "a");
    assert.equal(ownerOf("b", at("10:12"), "decision"), "a");
    assert.equal(ownerOf("a", at("10:15"), "compaction"), "a");
    assert.equal(ownerOf("b", at("10:15"), "compaction"), "a");
    assert.equal(ownerOf("b", at("10:22"), "decision"), "b");
    // of another type at that time a holds nothing
    assert.equal(ownerOf("b", at("10:15"), "decision"), "b");
  }
});

test("two forks of one source whose own turns open in the same millisecond keep a turn each", () => {
  const a = [prompt("a", "10:00"), answer("a", "10:01", "one"), ended("a", "10:02", 120_000)];
  const b = [
    ...branched(a, "a", "b"),
    prompt("b", "11:00", "sdk"),
    answer("b", "11:01", "two"),
    ended("b", "11:04", 240_000),
  ];
  const c = [
    ...branched(a, "a", "c"),
    prompt("c", "11:00", "sdk"),
    answer("c", "11:01", "three"),
    ended("c", "11:09", 540_000),
  ];
  for (const order of ["abc", "acb", "bac", "bca", "cab", "cba"]) {
    const { store } = ingestInOrder({ a, b, c }, [...order]);
    assert.deepEqual(turnsOf(store, "a"), [["10:00:00", "10:02:00", 120_000, 120_000, "turn"]], order);
    assert.deepEqual(turnsOf(store, "b"), [["11:00:00", "11:04:00", 240_000, 240_000, "turn"]], order);
    assert.deepEqual(turnsOf(store, "c"), [["11:00:00", "11:09:00", 540_000, 540_000, "turn"]], order);
  }
  // the source's file is missing: the shared turn is with one of the two, and each keeps its own
  for (const order of ["bc", "cb"]) {
    const { store } = ingestInOrder({ b, c }, [...order]);
    assert.deepEqual(
      turnsOf(store, "b"),
      [
        ["10:00:00", "10:02:00", 120_000, 120_000, "turn"],
        ["11:00:00", "11:04:00", 240_000, 240_000, "turn"],
      ],
      order,
    );
    assert.deepEqual(turnsOf(store, "c"), [["11:00:00", "11:09:00", 540_000, 540_000, "turn"]], order);
  }
});

test("a source and its fork whose own turns open in the same millisecond keep a turn each", () => {
  const shared = [prompt("a", "10:00"), answer("a", "10:01", "one"), ended("a", "10:02", 120_000)];
  const files = {
    a: [...shared, prompt("a", "11:00"), answer("a", "11:01", "two"), ended("a", "11:04", 240_000)],
    b: [
      ...branched(shared, "a", "b"),
      prompt("b", "11:00"),
      answer("b", "11:01", "three"),
      ended("b", "11:09", 540_000),
    ],
  };
  for (const order of [
    ["a", "b"],
    ["b", "a"],
  ]) {
    const { store } = ingestInOrder(files, order);
    assert.deepEqual(turnsOf(store, "a"), [
      ["10:00:00", "10:02:00", 120_000, 120_000, "turn"],
      ["11:00:00", "11:04:00", 240_000, 240_000, "turn"],
    ]);
    assert.deepEqual(turnsOf(store, "b"), [["11:00:00", "11:09:00", 540_000, 540_000, "turn"]]);
  }
});

test("in a fork of a fork every turn is with the session that ran it, in any order and in one run or three", () => {
  const a = [prompt("a", "10:00"), answer("a", "10:01", "one"), ended("a", "10:02", 120_000)];
  const b = [
    ...branched(a, "a", "b"),
    prompt("b", "10:10"),
    answer("b", "10:11", "two"),
    ended("b", "10:12", 120_000),
  ];
  const c = [
    ...branched(b, "b", "c"),
    prompt("c", "10:20"),
    answer("c", "10:21", "three"),
    ended("c", "10:22", 120_000),
  ];
  const check = (store: Store, order: string): void => {
    assert.deepEqual(turnsOf(store, "a"), [["10:00:00", "10:02:00", 120_000, 120_000, "turn"]], order);
    assert.deepEqual(turnsOf(store, "b"), [["10:10:00", "10:12:00", 120_000, 120_000, "turn"]], order);
    assert.deepEqual(turnsOf(store, "c"), [["10:20:00", "10:22:00", 120_000, 120_000, "turn"]], order);
  };
  for (const order of ["abc", "acb", "bac", "bca", "cab", "cba"]) {
    check(ingestInOrder({ a, b, c }, [...order]).store, `${order}, three runs`);
    // files of one run are read by name
    const store = newStore();
    const names = [...order].map((name, index) => [`${index}-${name}`, { a, b, c }[name] ?? []]);
    ingest(store, logs(Object.fromEntries(names)));
    check(store, `${order}, one run`);
  }
});

test("a fork of a turn that is still running leaves the source its own figure", () => {
  const begun = [prompt("a", "10:00"), answer("a", "10:01", "one")];
  const files = {
    a: [...begun, answer("a", "10:09", "two"), ended("a", "10:10", 600_000)],
    b: [
      ...branched(begun, "a", "b"),
      prompt("b", "10:05"),
      answer("b", "10:06", "three"),
      ended("b", "10:07", 120_000),
    ],
  };
  for (const order of [
    ["a", "b"],
    ["b", "a"],
  ]) {
    const { store } = ingestInOrder(files, order);
    assert.deepEqual(turnsOf(store, "a"), [["10:00:00", "10:10:00", 600_000, 600_000, "turn"]]);
    assert.deepEqual(turnsOf(store, "b"), [["10:05:00", "10:07:00", 120_000, 120_000, "turn"]]);
  }
});

test("with the source's file and turns gone, the kept link still gives the copy to the source", () => {
  const { store, root } = ingestInOrder(chain, ["a", "fork"]);
  rmSync(join(root, "projects", "-app", "a.jsonl"));
  store.db.exec("DELETE FROM events WHERE type = 'turn' AND session_id = 'a'");
  assert.deepEqual(turnsOf(store, "a"), [["10:00:00", "10:02:00", 120_000, 120_000, "turn"]]);
  assert.deepEqual(turnsOf(store, "fork"), [["11:00:00", "11:02:00", 120_000, 120_000, "turn"]]);
});

test("with no link a copy stays with the session whose file was read", () => {
  const { store } = ingestInOrder(chain, ["fork"]);
  assert.deepEqual(turnsOf(store, "a"), []);
  assert.deepEqual(turnsOf(store, "fork"), [
    ["10:00:00", "10:02:00", 120_000, 120_000, "turn"],
    ["11:00:00", "11:02:00", 120_000, 120_000, "turn"],
  ]);
});

test("two sessions that only began in the same millisecond keep a turn each", () => {
  const store = newStore();
  const run = (session: string) => [
    prompt(session, "10:00", "sdk"),
    answer(session, "10:01"),
    costState(session),
  ];
  ingest(store, logs({ x: run("x"), y: run("y") }));
  assert.deepEqual(turnsOf(store, "x"), [["10:00:00", "10:01:00", 60_000, null, "none"]]);
  assert.deepEqual(turnsOf(store, "y"), [["10:00:00", "10:01:00", 60_000, null, "none"]]);
});

test("one turn read on two computers is one turn; of two with one end the one with a figure counts", () => {
  const store = newStore();
  const open = [prompt("s", "10:00"), answer("s", "10:01"), answer("s", "10:02")];
  ingest(store, logs({ s: [...open, costState("s")] }));
  runIngest(createClaudeCodeSource(), logs({ s: [...open, ended("s", "10:02", 100_000)] }), {
    reader: store,
    writer: store,
    hostId: remoteHostId("pc"),
  });
  assert.equal(stored(store, "turn").length, 2);
  assert.deepEqual(turnsOf(store, "s"), [["10:00:00", "10:02:00", 120_000, 100_000, "turn"]]);
});

test("several sessions are asked for at once; an unknown one has no rows", () => {
  const { store } = ingestInOrder(chain, ["a", "b", "c", "fork"]);
  const turns = readTurns(store, ["c", "never seen", "a"]);
  assert.deepEqual([...turns.keys()].sort(), ["a", "c"]);
  assert.equal(turns.get("a")?.length, 2);
  assert.equal(readTurns(store, []).size, 0);
});

test("the readers of the older events answer the same with and without the new rows", () => {
  const { store, root } = ingestInOrder(chain, ["a", "b", "c", "fork"]);
  write(root, "child", [
    JSON.stringify({
      type: "derived-from",
      sessionId: "child",
      sessions: [{ id: "a", via: "subprocess", started: "child" }],
    }),
    prompt("child", "10:00", "sdk"),
    answer("child", "10:01"),
    JSON.stringify({
      type: "assistant",
      timestamp: at("10:02"),
      sessionId: "child",
      message: { model: "<synthetic>" },
      quotaLimits: { resetsAt: 1790000000 },
    }),
    costState("child"),
  ]);
  ingest(store, root);
  const read = () => [
    readRateLimitHits(store),
    readForks(store),
    readFamilies(store).rootOf("child"),
    readFamilies(store).startedBy("child"),
  ];
  const withTurns = read();
  assert.equal(readRateLimitHits(store).length, 1);
  assert.equal(readFamilies(store).rootOf("child"), "a");
  assert.notEqual(stored(store, "turn").length, 0);
  store.db.exec("DELETE FROM events WHERE type IN ('turn', 'decision', 'compaction')");
  assert.deepEqual(read(), withTurns);
});
