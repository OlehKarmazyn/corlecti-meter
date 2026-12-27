import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { type Span, union } from "../../src/rollup/spans.js";
import {
  backgroundEnd,
  backgroundStart,
  type CallDetail,
  readSessionDetail,
  type ThreadDetail,
} from "../../src/sources/claude-code/detail.js";

// What one session did, read from its transcript. Times are minutes (or minutes and seconds) of 2026-10-01.

const at = (time: string): string => `2026-10-01T${time.length === 5 ? `${time}:00` : time}.000Z`;
const clock = (ms: number): string => new Date(ms).toISOString().slice(11, 19);
const clocks = (spans: readonly Span[]): string[] => union(spans).map((s) => `${clock(s[0])}-${clock(s[1])}`);

type More = Record<string, unknown>;

const prompt = (time: string, more: More = {}) => ({
  type: "user",
  timestamp: at(time),
  message: { role: "user", content: "words" },
  ...more,
});
const answer = (time: string, id = time, more: More = {}) => ({
  type: "assistant",
  timestamp: at(time),
  message: { id: `msg_${id}`, model: "claude-opus-5-5", content: [{ type: "text", text: "words" }] },
  ...more,
});
const call = (time: string, tool: string, id: string, input: More = {}, message = id) => ({
  type: "assistant",
  timestamp: at(time),
  message: {
    id: `msg_${message}`,
    model: "claude-opus-5-5",
    content: [{ type: "tool_use", id, name: tool, input: { of: id, ...input } }],
  },
});
const result = (time: string, id: string, more: More = {}, isError = false) => ({
  type: "user",
  timestamp: at(time),
  message: {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content: "words" }],
  },
  ...more,
});
const began = (time: string, id: string) => ({
  type: "call-started",
  timestamp: at(time),
  toolUseId: id,
  name: "Bash",
});

/** A Claude folder with the transcript of session `s1` and the files of its sub-agents, by path under its own folder. */
function claude(main: readonly unknown[], agents: Record<string, readonly unknown[]> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "meter-detail-"));
  const files = { "s1.jsonl": main };
  for (const [name, records] of Object.entries(agents)) Object.assign(files, { [`s1/${name}`]: records });
  for (const [name, records] of Object.entries(files)) {
    const path = join(dir, "projects", "-work-app", name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, records.map((r) => `${typeof r === "string" ? r : JSON.stringify(r)}\n`).join(""));
  }
  return dir;
}

function threads(main: readonly unknown[], agents: Record<string, readonly unknown[]> = {}): ThreadDetail[] {
  const detail = readSessionDetail(claude(main, agents), "s1");
  assert.ok(detail);
  return detail.threads;
}
const mainOf = (...records: unknown[]): ThreadDetail => threads(records)[0] as ThreadDetail;
const callsOf = (...records: unknown[]): CallDetail[] => mainOf(...records).calls;

test("a thread works from a prompt to the answer, while a call is open, and from its result to the next answer", () => {
  const thread = mainOf(
    prompt("10:00"),
    call("10:02", "Bash", "a"),
    result("10:10", "a"),
    answer("10:13"),
    prompt("11:00"),
    answer("11:01"),
  );
  assert.deepEqual(clocks(thread.active), ["10:00:00-10:13:00", "11:00:00-11:01:00"]);
  assert.deepEqual(clocks(thread.waitedForModel), [
    "10:00:00-10:02:00",
    "10:10:00-10:13:00",
    "11:00:00-11:01:00",
  ]);
});

test("the records of one answer are one stretch, and a call that ends last starts the wait for the model", () => {
  const thread = mainOf(
    answer("10:00", "m"),
    call("10:01", "Read", "a", {}, "m"),
    call("10:02", "Grep", "b", {}, "m"),
    result("10:03", "a"),
    result("10:08", "b"),
    answer("10:09"),
  );
  assert.deepEqual(clocks(thread.active), ["10:00:00-10:09:00"]);
  assert.deepEqual(clocks(thread.waitedForModel), ["10:00:00-10:02:00", "10:08:00-10:09:00"]);
});

test("a kill and a restart hours later leave a gap, also with a call that never got its result", () => {
  const waiting = mainOf(prompt("10:00"), answer("10:01"), prompt("10:05"), prompt("14:00"), answer("14:02"));
  assert.deepEqual(clocks(waiting.active), ["10:00:00-10:01:00", "14:00:00-14:02:00"]);
  const open = mainOf(
    prompt("10:00"),
    call("10:01", "Bash", "a", {}, "m"),
    call("10:04", "Read", "b", {}, "m"),
    result("10:05", "b"),
    { type: "queue-operation", operation: "enqueue", timestamp: at("13:59"), content: "words" },
    { type: "attachment", timestamp: at("13:59"), attachment: { type: "hook_success" } },
    prompt("14:00"),
    answer("14:02"),
  );
  assert.deepEqual(clocks(open.active), ["10:00:00-10:05:00", "14:00:00-14:02:00"]);
  assert.deepEqual(
    open.calls.map((c) => [c.tool, c.endedAt, c.outcome]),
    [
      ["Bash", null, "no_result"],
      ["Read", Date.parse(at("10:05")), "ok"],
    ],
  );
});

test("a call that is still open at the end of the file has worked up to the last record", () => {
  const thread = mainOf(
    prompt("10:00"),
    call("10:01", "Bash", "a", {}, "m"),
    call("10:03", "Read", "b", {}, "m"),
    result("10:04", "b"),
  );
  assert.deepEqual(clocks(thread.active), ["10:00:00-10:04:00"]);
});

test("a prompt typed while a call runs changes nothing of the call", () => {
  const thread = mainOf(
    prompt("10:00"),
    call("10:01", "Bash", "a"),
    prompt("10:05", { isMeta: true }),
    result("10:30", "a"),
    answer("10:31"),
  );
  assert.deepEqual(clocks(thread.active), ["10:00:00-10:31:00"]);
  assert.deepEqual(clocks(thread.waitedForModel), ["10:00:00-10:01:00", "10:30:00-10:31:00"]);
});

test("an API error ends the wait for the model; a made-up answer of a restart does not make the pause work", () => {
  const synthetic = { id: "x", model: "<synthetic>", content: [] };
  const failed = mainOf(
    prompt("10:00"),
    answer("10:25", "x", { message: synthetic, isApiErrorMessage: true }),
  );
  assert.deepEqual(clocks(failed.active), ["10:00:00-10:25:00"]);
  const resumed = mainOf(
    prompt("10:00"),
    answer("15:00", "x", { message: synthetic }),
    prompt("15:01"),
    answer("15:02"),
  );
  assert.deepEqual(clocks(resumed.active), ["15:01:00-15:02:00"]);
});

test("a Mac asleep in the middle of an answer: more than half an hour for one answer is no work", () => {
  const slept = mainOf(
    prompt("10:00"),
    answer("10:01", "m1"),
    answer("18:34", "m1"),
    prompt("18:40"),
    answer("18:41"),
  );
  assert.deepEqual(clocks(slept.active), ["10:00:00-10:01:00", "18:40:00-18:41:00"]);
  assert.deepEqual(clocks(slept.waitedForModel), clocks(slept.active));
  const long = mainOf(prompt("10:00"), answer("10:30"));
  assert.deepEqual(clocks(long.active), ["10:00:00-10:30:00"]);
});

test("a compaction is work for as long as Claude Code says it took", () => {
  const thread = mainOf(
    prompt("10:00"),
    answer("10:01"),
    {
      type: "system",
      subtype: "compact_boundary",
      timestamp: at("12:03"),
      compactMetadata: { durationMs: 180_000 },
    },
    prompt("12:03", { isCompactSummary: true }),
    answer("12:04"),
  );
  assert.deepEqual(clocks(thread.active), ["10:00:00-10:01:00", "12:00:00-12:04:00"]);
});

test("the summary of a compaction has the time of an old prompt, and makes nothing since then work", () => {
  const boundary = {
    type: "system",
    subtype: "compact_boundary",
    timestamp: at("11:32"),
    compactMetadata: { trigger: "auto", durationMs: 60_000 },
  };
  const thread = mainOf(
    prompt("10:00"),
    answer("10:01"),
    prompt("11:30"),
    boundary,
    prompt("10:00", { isCompactSummary: true }),
    answer("11:33"),
  );
  assert.deepEqual(clocks(thread.active), ["10:00:00-10:01:00", "11:30:00-11:33:00"]);
  assert.deepEqual(clocks(thread.waitedForModel), ["10:00:00-10:01:00", "11:30:00-11:33:00"]);
});

test("a slash command is no activity, also with its records a millisecond out of order", () => {
  const thread = mainOf(
    prompt("10:00"),
    answer("10:02"),
    prompt("20:00", { timestamp: "2026-10-01T20:00:00.001Z", isMeta: true }),
    prompt("20:00"),
    prompt("20:00"),
  );
  assert.deepEqual(clocks(thread.active), ["10:00:00-10:02:00"]);
});

test("the start of a call is a sign of work, also when its session was killed right after", () => {
  const thread = mainOf(
    prompt("10:00"),
    call("10:01", "Bash", "a"),
    began("10:04", "a"),
    prompt("14:00"),
    answer("14:02"),
  );
  assert.deepEqual(clocks(thread.active), ["10:00:00-10:04:00", "14:00:00-14:02:00"]);
});

test("what an old version wrote of a sub-agent into the main file is not of the main thread", () => {
  const thread = mainOf(
    prompt("10:00"),
    answer("10:01"),
    { ...prompt("10:10"), isSidechain: true },
    { ...call("10:11", "Read", "a"), isSidechain: true },
    { ...result("10:20", "a"), isSidechain: true },
  );
  assert.deepEqual(clocks(thread.active), ["10:00:00-10:01:00"]);
  assert.deepEqual(thread.calls, []);
});

test("a repeat that began before the first one failed is no repeat after a failure", () => {
  const same = { of: "same" };
  const calls = callsOf(
    call("10:00", "Grep", "a", same, "m"),
    call("10:01", "Grep", "b", same, "m"),
    result("10:05", "a", {}, true),
    result("10:06", "b"),
    call("10:07", "Read", "c", same),
    result("10:08", "c", {}, true),
    call("10:09", "Read", "d", same),
    result("10:10", "d"),
  );
  assert.deepEqual(
    calls.map((c) => [c.id, c.repeated, c.repeatedAfterFailure]),
    [
      ["a", false, false],
      ["b", true, false],
      ["c", false, false],
      ["d", true, true],
    ],
  );
});

test("Bash calls of one answer run one after another: each runs from the end of the one before it", () => {
  const calls = callsOf(
    call("10:00", "Bash", "a", {}, "m"),
    call("10:00", "Bash", "b", {}, "m"),
    call("10:00", "Bash", "c", {}, "m"),
    result("10:02", "a"),
    result("10:04", "b"),
    result("10:06", "c"),
  );
  assert.deepEqual(
    calls.map((c) => [c.id, c.startedRunningAt === null ? null : clock(c.startedRunningAt), c.startSaid]),
    [
      ["a", null, false],
      ["b", "10:02:00", false],
      ["c", "10:04:00", false],
    ],
  );
});

test("a call-started says when a call really began, also when it is written before the call", () => {
  const calls = callsOf(
    began("10:00:30", "a"),
    call("10:00", "Bash", "a", {}, "m"),
    call("10:00", "Bash", "b", {}, "m"),
    result("10:02", "a"),
    began("10:02:03", "b"),
    result("10:04", "b"),
  );
  assert.deepEqual(
    calls.map((c) => [clock(c.startedRunningAt ?? 0), c.startSaid]),
    [
      ["10:00:30", true],
      ["10:02:03", true],
    ],
  );
});

test("other tools, and Bash of another answer, do not queue behind a Bash call", () => {
  const calls = callsOf(
    call("10:00", "Bash", "a", {}, "m"),
    call("10:00", "Read", "b", {}, "m"),
    result("10:02", "a"),
    result("10:04", "b"),
    call("10:05", "Bash", "c"),
    result("10:06", "c"),
  );
  assert.deepEqual(
    calls.map((c) => c.startedRunningAt),
    [null, null, null],
  );
});

test("a Bash call is over its own limit when it ran more than half a minute longer than its timeout, or than 10 minutes when it names none", () => {
  const calls = callsOf(
    call("10:00", "Bash", "a", { timeout: 60_000 }, "m"),
    call("10:00", "Bash", "b", { timeout: 60_000 }, "m"),
    call("10:00", "Bash", "c", {}, "m"),
    result("10:01:20", "a"),
    result("10:04", "b"),
    result("12:00", "c"),
  );
  assert.deepEqual(
    calls.map((c) => c.overOwnLimit),
    [false, true, true],
  );
  const [short] = callsOf(call("10:00", "Bash", "d"), result("10:09", "d"));
  assert.equal(short?.overOwnLimit, false);
});

test("how a call ended: ok, failed, refused by a rule or a person, stopped, or not in the log", () => {
  const calls = callsOf(
    call("10:00", "Read", "ok"),
    result("10:01", "ok", { hiddenRunFailure: true }),
    call("10:02", "Bash", "failed"),
    result("10:03", "failed", {}, true),
    call("10:04", "Bash", "rule"),
    result("10:05", "rule", { toolDenialKind: "permission-rule" }, true),
    call("10:06", "Bash", "auto"),
    result("10:07", "auto", { toolDenialKind: "automode-blocked" }, true),
    call("10:08", "Edit", "person"),
    result("10:09", "person", { permissionDecision: { decision: "reject", source: "user_reject" } }, true),
    call("10:10", "Bash", "key"),
    result("10:11", "key", { toolDenialKind: "interrupted" }, true),
    call("10:12", "Bash", "sibling"),
    result("10:13", "sibling", { toolDenialKind: "cancelled" }, true),
    call("10:14", "Bash", "none"),
  );
  assert.deepEqual(
    calls.map((c) => [c.id, c.outcome]),
    [
      ["ok", "ok"],
      ["failed", "failed"],
      ["rule", "refused"],
      ["auto", "refused"],
      ["person", "refused"],
      ["key", "stopped"],
      ["sibling", "stopped"],
      ["none", "no_result"],
    ],
  );
});

test("a repeat has the tool and the input of an earlier call of the same agent; what the input is, is not told", () => {
  const same = { of: "same", command: "SECRET" };
  const [main, agent] = threads(
    [
      call("10:00", "Bash", "a", same),
      result("10:01", "a", {}, true),
      call("10:02", "Bash", "b", same),
      result("10:03", "b"),
      call("10:04", "Bash", "c", same),
      call("10:05", "Read", "d", same),
    ],
    { "subagents/agent-x1.jsonl": [call("10:06", "Bash", "e", same)] },
  );
  assert.deepEqual(
    main?.calls.map((c) => [c.id, c.repeated, c.repeatedAfterFailure]),
    [
      ["a", false, false],
      ["b", true, true],
      ["c", true, false],
      ["d", false, false],
    ],
  );
  assert.equal(agent?.calls[0]?.repeated, false);
  assert.doesNotMatch(JSON.stringify([main, agent]), /SECRET/);
});

test("the first line of a command comes only with the option", () => {
  const dir = claude([
    call("10:00", "Bash", "a", { command: "\n  make all\nrm secret" }),
    call("10:01", "Read", "b"),
  ]);
  const read = (commands: boolean) => readSessionDetail(dir, "s1", { commands })?.threads[0]?.calls;
  assert.deepEqual(
    read(true)?.map((c) => c.command),
    ["make all", undefined],
  );
  assert.equal(JSON.stringify(read(false)).includes("make"), false);
});

test("the name of a tool is as the log has it; one that could hold text is other", () => {
  const long = "x".repeat(129);
  const calls = callsOf(
    call("10:00", "mcp__corlecti-map__get_board", "a"),
    call("10:01", "a tool of mine", "b"),
    call("10:02", long, "c"),
    call("10:03", "AskUserQuestion", "d"),
  );
  assert.deepEqual(
    calls.map((c) => [c.tool, c.question]),
    [
      ["mcp__corlecti-map__get_board", false],
      ["other", false],
      ["other", false],
      ["AskUserQuestion", true],
    ],
  );
});

test("every file of an agent under the folder of the session is a thread of its own, at any depth", () => {
  const found = threads([prompt("10:00")], {
    "subagents/agent-a1.jsonl": [prompt("10:00"), answer("10:10")],
    "subagents/workflows/wf_1/agent-b2.jsonl": [prompt("10:05"), answer("10:06")],
    "subagents/workflows/wf_1/journal.jsonl": [{ type: "started" }],
  });
  assert.deepEqual(
    found.map((t) => [t.agentId, ...clocks(t.active)]),
    [[null], ["a1", "10:00:00-10:10:00"], ["b2", "10:05:00-10:06:00"]],
  );
});

test("a fork sub-agent begins with its own first record, not with the call of its parent", () => {
  const [, fork] = threads([], {
    "subagents/agent-f1.jsonl": [
      { type: "fork-context-ref" },
      call("09:00", "Agent", "parent-call"),
      prompt("10:00"),
      answer("10:02"),
    ],
  });
  assert.deepEqual(clocks(fork?.active ?? []), ["10:00:00-10:02:00"]);
  assert.deepEqual(fork?.calls, []);
});

test("a line that is damaged or of an unknown kind is passed over", () => {
  const thread = mainOf(
    prompt("10:00"),
    '{"type":"assis',
    "7",
    '{"type":"api-request","x":',
    answer("10:01"),
  );
  assert.deepEqual(clocks(thread.active), ["10:00:00-10:01:00"]);
});

const notice = (id: string, rest: string) =>
  `<task-notification>\n<task-id>${id}</task-id>\n${rest}\n</task-notification>`;
const done =
  "<tool-use-id>t</tool-use-id>\n<output-file>/tmp/x</output-file>\n<status>completed</status>\n<summary>SECRET</summary>";

test("a background command and a monitor start with the result of their call", () => {
  const record = (toolUseResult: More) => result("10:00", "a", { toolUseResult });
  const when = Date.parse(at("10:00"));
  assert.deepEqual(backgroundStart(record({ backgroundTaskId: "b1" }), "Bash"), {
    id: "b1",
    kind: "command",
    at: when,
  });
  assert.deepEqual(backgroundStart(record({ taskId: "m1", persistent: false }), "Monitor"), {
    id: "m1",
    kind: "monitor",
    at: when,
  });
  assert.equal(backgroundStart(record({ taskId: "3" }), "TaskUpdate"), null);
  assert.equal(backgroundStart(record({ stdout: "x" }), "Bash"), null);
});

test("a background task ends with the notification of its status, in each of the three records", () => {
  const text = notice("b1", done);
  const end = { id: "b1", at: Date.parse(at("10:30")) };
  assert.deepEqual(
    backgroundEnd({ type: "queue-operation", operation: "enqueue", timestamp: at("10:30"), content: text }),
    end,
  );
  assert.deepEqual(
    backgroundEnd({
      type: "attachment",
      timestamp: at("10:30"),
      attachment: { type: "queued_command", commandMode: "task-notification", prompt: text },
    }),
    end,
  );
  assert.deepEqual(
    backgroundEnd({
      ...prompt("10:45", { origin: { kind: "task-notification" }, sentAtMs: Date.parse(at("10:30")) }),
      message: { role: "user", content: `A notice:\n${text}` },
    }),
    end,
  );
});

test("an event of a monitor, a person who quotes a notification, and a status inside an event end nothing", () => {
  const queued = (content: string) =>
    backgroundEnd({ type: "queue-operation", operation: "enqueue", timestamp: at("10:30"), content });
  assert.equal(queued(notice("b1", "<summary>x</summary>\n<event>line</event>")), null);
  assert.equal(queued(notice("b1", `<summary>x</summary>\n<event>${notice("b1", done)}</event>`)), null);
  assert.equal(queued(`what is this? ${notice("b1", done)}`), null);
  assert.equal(queued(`${notice("b1", done)} what is this?`), null);
  assert.equal(
    backgroundEnd({ ...prompt("10:30"), message: { role: "user", content: notice("b1", done) } }),
    null,
  );
  assert.equal(
    backgroundEnd({
      type: "queue-operation",
      operation: "remove",
      timestamp: at("10:30"),
      content: notice("b1", done),
    }),
    null,
  );
});

test("a thread has its background tasks and wake-ups", () => {
  const thread = mainOf(
    call("10:00", "Bash", "a"),
    result("10:01", "a", { toolUseResult: { backgroundTaskId: "b1" } }),
    call("10:02", "ScheduleWakeup", "w"),
    result("10:03", "w", { toolUseResult: { scheduledFor: Date.parse(at("10:20")) } }),
    { type: "queue-operation", operation: "enqueue", timestamp: at("10:30"), content: notice("b1", done) },
  );
  assert.deepEqual(thread.backgrounds, [{ id: "b1", kind: "command", at: Date.parse(at("10:01")) }]);
  assert.deepEqual(thread.backgroundEnds, [{ id: "b1", at: Date.parse(at("10:30")) }]);
  assert.deepEqual(thread.wakeUps, [{ at: Date.parse(at("10:03")), dueAt: Date.parse(at("10:20")) }]);
});

test("the time of retries is what the last cost figure says; without one it is not known", () => {
  const cost = (all: number, first: number) => ({
    type: "cost-state",
    totalAPIDuration: all,
    totalAPIDurationWithoutRetries: first,
  });
  assert.equal(readSessionDetail(claude([cost(10_000, 9000), cost(50_000, 20_000)]), "s1")?.retryMs, 30_000);
  assert.equal(readSessionDetail(claude([prompt("10:00")]), "s1")?.retryMs, null);
});

test("without a transcript there is no detail, and an id is never a path", () => {
  const dir = claude([prompt("10:00")]);
  assert.equal(readSessionDetail(dir, "s2"), null);
  assert.equal(readSessionDetail(dir, "../s1"), null);
  assert.equal(readSessionDetail(join(dir, "nowhere"), "s1"), null);
});

test("a TaskStop that went well ends its task, at its time", () => {
  const thread = mainOf(
    call("10:00", "TaskStop", "a", { task_id: "b1" }),
    result("10:01", "a", { toolUseResult: { task_id: "b1", task_type: "local_bash" } }),
    // in a sub-agent's file the result has no object
    call("10:02", "TaskStop", "b", { task_id: "b2" }),
    result("10:03", "b"),
    call("10:04", "TaskStop", "c", { task_id: "b3" }),
    result("10:05", "c", {}, true),
    call("10:06", "Read", "d", { task_id: "b4" }),
    result("10:07", "d"),
  );
  assert.deepEqual(thread.backgroundEnds, [
    { id: "b1", at: Date.parse(at("10:01")) },
    { id: "b2", at: Date.parse(at("10:03")) },
  ]);
});

test("a monitor that is not persistent ends at its time-out at the latest", () => {
  const thread = mainOf(
    call("10:00", "Monitor", "a"),
    result("10:01", "a", { toolUseResult: { taskId: "m1", persistent: false, timeoutMs: 300_000 } }),
    call("10:02", "Monitor", "b"),
    result("10:03", "b", { toolUseResult: { taskId: "m2", persistent: true, timeoutMs: 300_000 } }),
  );
  assert.deepEqual(
    thread.backgrounds.map((background) => background.id),
    ["m1", "m2"],
  );
  assert.deepEqual(thread.backgroundEnds, [{ id: "m1", at: Date.parse(at("10:06")) }]);
});
