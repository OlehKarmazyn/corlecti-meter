import assert from "node:assert/strict";
import fs, { chmodSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { Look } from "../../src/rollup/waiting.js";
import type { Exec } from "../../src/secrets/index.js";
import { lookAtSessions } from "../../src/sources/claude-code/live.js";

// What is known of the sessions that live on this Mac: from the file Claude Code keeps per process, and from the transcript of
// each. A made-up Sunday; `ps` and `sysctl` are fakes. The one session here began at 09:00, and it is looked at at 12:00.

const NOW = "2026-12-20T12:00:00.000Z";
const START = "Sun Dec 20 09:00:00 2026";
const at = (time: string): string => `2026-12-20T${time.length === 5 ? `${time}:00` : time}.000Z`;
const ms = (time: string): number => Date.parse(at(time));

/** One file of `sessions/`, with the fields Claude Code writes beside the ones that are read. */
const session = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  pid: 501,
  sessionId: "s1",
  cwd: "/SECRET/folder",
  name: "SECRET name",
  version: "2.1.358",
  kind: "interactive",
  procStart: START,
  pidDomain: "darwin",
  startedAt: ms("09:00"),
  status: "busy",
  updatedAt: ms("09:00"),
  statusUpdatedAt: ms("09:00"),
  ...over,
});

const call = (id: string, name: string, time: string, input: unknown = { command: "SECRET" }) => ({
  type: "assistant",
  timestamp: at(time),
  sessionId: "s1",
  message: { model: "claude-opus-5-5", content: [{ type: "tool_use", id, name, input }] },
});

const result = (id: string, time: string, toolUseResult: unknown = { stdout: "SECRET" }) => ({
  type: "user",
  timestamp: at(time),
  sessionId: "s1",
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "SECRET" }] },
  toolUseResult,
});

const turn = (time: string, turnOrigin = "human") => ({
  type: "user",
  timestamp: at(time),
  sessionId: "s1",
  turnOrigin,
  message: { role: "user", content: "SECRET prompt" },
});

const ended = (task: string, time: string, status: string) => ({
  type: "queue-operation",
  operation: "enqueue",
  timestamp: at(time),
  sessionId: "s1",
  content: `<task-notification>\n<task-id>${task}</task-id>\n<status>${status}</status>\n<summary>SECRET</summary>\n</task-notification>`,
});

interface Agent {
  id: string;
  meta?: Record<string, unknown>;
  records: unknown[];
}

const written = new Date(at("09:00"));

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  // a file counts by the time it was written: long ago, unless a test says otherwise
  utimesSync(path, written, written);
}

const lines = (records: unknown[]): string => records.map((record) => `${JSON.stringify(record)}\n`).join("");

/** A Claude folder with one session file per entry, the transcript of `s1` and its sub-agents. */
function claude(files: Record<string, unknown>, records: unknown[] = [], agents: Agent[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), "meter-live-"));
  mkdirSync(join(dir, "sessions"));
  for (const [name, value] of Object.entries(files)) {
    put(join(dir, "sessions", name), typeof value === "string" ? value : JSON.stringify(value));
  }
  if (records.length > 0) put(join(dir, "projects", "-app", "s1.jsonl"), lines(records));
  for (const { id, meta, records: own } of agents) {
    const base = join(dir, "projects", "-app", "s1", "subagents", `agent-${id}`);
    put(`${base}.jsonl`, lines(own));
    if (meta !== undefined) put(`${base}.meta.json`, JSON.stringify({ description: "SECRET", ...meta }));
  }
  return dir;
}

interface Machine {
  /** the processes that run beside Meter's own: pid -> its start as `ps` prints it */
  running?: Record<number, string>;
  ps?: string | Error;
  waketime?: string | Error;
  calls?: string[][];
}

function look(claudeDir: string, machine: Machine = {}): Promise<Look> {
  const exec: Exec = async (file, args) => {
    machine.calls?.push([file, ...args]);
    if (file === "/usr/sbin/sysctl") {
      const said = machine.waketime ?? "{ sec = 0, usec = 0 } Thu Jan  1 01:00:00 1970\n";
      if (said instanceof Error) throw said;
      return { stdout: said };
    }
    if (machine.ps instanceof Error) throw machine.ps;
    if (machine.ps !== undefined) return { stdout: machine.ps };
    const asked = String(args.at(-1)).split(",").map(Number);
    if (asked.some((pid) => pid > 99999 && pid !== process.pid)) throw new Error("ps: process id too large");
    const table: Record<number, string> = {
      ...(machine.running ?? { 501: START }),
      [process.pid]: "Sun Dec 20 11:59:59 2026",
    };
    const rows = asked.filter((pid) => table[pid] !== undefined);
    return { stdout: rows.map((pid) => `${String(pid).padStart(5)} ${table[pid]}    \n`).join("") };
  };
  return lookAtSessions({ claudeDir, exec, now: NOW });
}

/** The one session of a look that worked. */
async function one(claudeDir: string, machine: Machine = {}) {
  const seen = await look(claudeDir, machine);
  assert.ok(seen.told, seen.told ? "" : seen.reason);
  assert.equal(seen.sessions.length, 1);
  return seen.sessions[0] as (typeof seen.sessions)[number];
}

/** The open work of `s1` as "kind id", a leading ">" for a sub-agent's. */
async function open(records: unknown[], agents: Agent[] = [], file = session()): Promise<string[]> {
  const seen = await one(claude({ "501.json": file }, records, agents));
  return seen.open.map((work) => `${work.inSubAgent ? "> " : ""}${work.kind} ${work.callId}`);
}

// whether it lives

test("a session whose process runs since the same second is alive, and what is known of it are times, ids and kinds", async () => {
  const dir = claude({ "501.json": session({ statusUpdatedAt: ms("09:30") }) }, [
    turn("09:10"),
    call("toolu_1", "Bash", "09:11"),
  ]);
  assert.deepEqual(await look(dir), {
    told: true,
    notTold: 0,
    wokeAt: null,
    sessions: [
      {
        sessionId: "s1",
        pid: 501,
        status: "busy",
        statusAt: "2026-12-20T09:30:00.000Z",
        activeAt: "2026-12-20T09:11:00.000Z",
        asksPerson: false,
        personAt: "2026-12-20T09:10:00.000Z",
        open: [
          {
            kind: "command",
            callId: "toolu_1",
            inSubAgent: false,
            openedAt: "2026-12-20T09:11:00.000Z",
            until: null,
          },
        ],
      },
    ],
  });
});

test("a pid that another process has by now, and one that is gone, are no session", async () => {
  const dir = claude({
    "501.json": session(),
    "502.json": session({ pid: 502, sessionId: "s2" }),
  });
  const seen = await look(dir, { running: { 501: "Sun Dec 20 09:05:00 2026" } });
  assert.deepEqual(seen, { told: true, notTold: 0, wokeAt: null, sessions: [] });
});

test("ps is asked once, in English and UTC, for every pid and Meter's own", async () => {
  const calls: string[][] = [];
  await look(claude({ "501.json": session(), "502.json": session({ pid: 502, sessionId: "s2" }) }), {
    calls,
  });
  assert.deepEqual(calls.toSorted(), [
    [
      "/usr/bin/env",
      "LC_ALL=C",
      "TZ=UTC",
      "/bin/ps",
      "-o",
      "pid=,lstart=",
      "-p",
      [process.pid, 501, 502].join(","),
    ],
    ["/usr/sbin/sysctl", "-n", "kern.waketime"],
  ]);
});

test("a one-digit day is written with two blanks by ps and counts as the same start", async () => {
  const file = session({
    procStart: "Tue Dec  1 09:00:00 2026",
    startedAt: Date.parse("2026-12-01T09:00:00Z"),
  });
  const seen = await one(claude({ "501.json": file }), { running: { 501: "Tue Dec  1 09:00:00 2026" } });
  assert.equal(seen.sessionId, "s1");
});

test("of two live processes with one session the one that began later counts", async () => {
  const dir = claude({
    "501.json": session({ status: "idle" }),
    "502.json": session({ pid: 502, procStart: "Sun Dec 20 10:00:00 2026", startedAt: ms("10:00") }),
  });
  const seen = await one(dir, { running: { 501: START, 502: "Sun Dec 20 10:00:00 2026" } });
  assert.equal(seen.status, "busy");
});

// what cannot be told

test("ps that fails, says nothing or says something else: life cannot be told", async () => {
  const dir = claude({ "501.json": session() }, [call("toolu_1", "Bash", "09:11")]);
  for (const ps of [new Error("ps failed"), "", "  501 9:00AM\n", `  501 ${START}\n`]) {
    const seen = await look(dir, { ps });
    assert.equal(seen.told, false, String(ps));
    assert.equal(seen.told === false && seen.noFolder, false);
  }
});

test("sysctl that fails or says something else: life cannot be told", async () => {
  const dir = claude({ "501.json": session() });
  for (const waketime of [new Error("no such name"), "", "yesterday"]) {
    assert.equal((await look(dir, { waketime })).told, false, String(waketime));
  }
});

test("the last wake of the Mac is told", async () => {
  const waketime = "{ sec = 1797760800, usec = 404848 } Sun Dec 20 11:00:00 2026\n";
  const seen = await look(claude({ "501.json": session() }), { waketime });
  assert.equal(seen.told && seen.wokeAt, "2026-12-20T10:00:00.000Z");
});

test("a pid no Mac has is left out and does not take the others along", async () => {
  const dir = claude({ "501.json": session(), "100001.json": session({ pid: 100001, sessionId: "s2" }) });
  const seen = await look(dir);
  assert.ok(seen.told);
  assert.deepEqual([seen.sessions.length, seen.notTold], [1, 1]);
});

test("without the folder of sessions no program is started, and it is no failure", async () => {
  const calls: string[][] = [];
  const seen = await look(mkdtempSync(join(tmpdir(), "meter-live-")), { calls });
  assert.deepEqual([seen.told, seen.told === false && seen.noFolder], [false, true]);
  assert.deepEqual(calls, []);
});

test("an empty folder of sessions is a Mac on which nothing runs", async () => {
  assert.deepEqual(await look(claude({})), { told: true, notTold: 0, wokeAt: null, sessions: [] });
});

test("one file of an unknown shape is left out and counted; when there is no other, life cannot be told", async () => {
  const { procStart: _, ...withoutStart } = session({ pid: 502, sessionId: "s2" });
  for (const odd of [
    withoutStart,
    session({ pid: 502, pidDomain: "linux" }),
    session({ pid: 503 }),
    session({ pid: 502, startedAt: "09:00" }),
    session({ pid: 502, sessionSince: "09:00" }),
    session({ pid: 502, sessionId: "../s2" }),
    "{broken",
    "[]",
  ]) {
    const beside = await look(claude({ "501.json": session(), "502.json": odd }));
    assert.ok(beside.told);
    assert.deepEqual([beside.sessions.length, beside.notTold], [1, 1], JSON.stringify(odd));
    assert.equal((await look(claude({ "502.json": odd }))).told, false, JSON.stringify(odd));
  }
});

test("a start written in words this version does not know: the session is counted as not told, never as ended", async () => {
  const iso = session({ pid: 502, sessionId: "s2", procStart: "2026-12-20T09:00:00Z" });
  const local = session({ pid: 502, sessionId: "s2", procStart: "Sun Dec 20 10:00:00 2026" });
  for (const odd of [iso, local]) {
    const running = { 501: START, 502: START };
    const beside = await look(claude({ "501.json": session(), "502.json": odd }), { running });
    assert.ok(beside.told);
    assert.deepEqual([beside.sessions.length, beside.notTold], [1, 1]);
    assert.equal((await look(claude({ "502.json": odd }), { running })).told, false);
  }
});

test("a process that began long after the session has only taken its number: the session has ended", async () => {
  const seen = await look(claude({ "501.json": session() }), {
    running: { 501: "Sun Dec 20 11:00:00 2026" },
  });
  assert.deepEqual([seen.told && seen.sessions.length, seen.told && seen.notTold], [0, 0]);
});

test("a live session with a status this version does not know is left out and counted", async () => {
  const dir = claude({
    "501.json": session(),
    "502.json": session({ pid: 502, sessionId: "s2", status: "dreaming" }),
  });
  const seen = await look(dir, { running: { 501: START, 502: START } });
  assert.ok(seen.told);
  assert.deepEqual([seen.sessions.length, seen.notTold], [1, 1]);
});

test("a session without a transcript waits for nothing and is no unknown one", async () => {
  const seen = await look(claude({ "501.json": session() }));
  assert.ok(seen.told);
  assert.deepEqual([seen.notTold, seen.sessions[0]?.open, seen.sessions[0]?.activeAt], [0, [], null]);
});

test("the .key file beside a session file is never opened", async () => {
  const dir = claude({ "501.json": session(), "501.a1b2c3.key": "SECRET" }, [
    call("toolu_1", "Bash", "09:11"),
  ]);
  chmodSync(join(dir, "sessions", "501.a1b2c3.key"), 0o000);
  const touched: string[] = [];
  const names = ["readFileSync", "openSync", "statSync", "lstatSync"] as const;
  const before = names.map((name) => fs[name]);
  for (const name of names) {
    const real = fs[name] as (...args: unknown[]) => unknown;
    Object.assign(fs, {
      [name]: (...args: unknown[]) => {
        touched.push(String(args[0]));
        return real(...args);
      },
    });
  }
  syncBuiltinESMExports();
  try {
    assert.equal((await one(dir)).open.length, 1);
  } finally {
    names.forEach((name, i) => {
      Object.assign(fs, { [name]: before[i] });
    });
    syncBuiltinESMExports();
  }
  assert.ok(touched.some((path) => path.endsWith("501.json")));
  assert.deepEqual(
    touched.filter((path) => path.endsWith(".key")),
    [],
  );
});

// calls

test("a call without a result is open: a command for Bash, a tool for any other", async () => {
  assert.deepEqual(await open([call("toolu_1", "Bash", "09:11"), call("toolu_2", "WebFetch", "09:11")]), [
    "command toolu_1",
    "tool toolu_2",
  ]);
});

test("a call that has its result is not open, whatever the result says", async () => {
  assert.deepEqual(
    await open([
      call("toolu_1", "Bash", "09:11"),
      result("toolu_1", "09:12"),
      call("toolu_2", "WebFetch", "09:13"),
      result("toolu_2", "09:14", "Error: SECRET"),
    ]),
    [],
  );
});

test("a call from before a later turn, or from before the session's cost record, is no longer open", async () => {
  const left = call("toolu_1", "Bash", "09:11");
  assert.deepEqual(await open([turn("09:10"), left, turn("09:40")]), []);
  assert.deepEqual(await open([turn("09:10"), left, turn("09:40", "task_notification")]), []);
  assert.deepEqual(await open([turn("09:10"), left, { type: "cost-state", sessionId: "s1" }]), []);
});

test("a call from before the process began is what a killed session left", async () => {
  assert.deepEqual(await open([turn("08:50"), call("toolu_1", "Bash", "08:51")]), []);
});

test("a call, an agent and a wake-up from before a /clear are not of this session", async () => {
  const records = [
    turn("09:10"),
    call("toolu_1", "Bash", "09:11"),
    call("toolu_2", "Agent", "09:11"),
    result("toolu_2", "09:11", { isAsync: true, agentId: "a1" }),
    call("toolu_3", "ScheduleWakeup", "09:12"),
    result("toolu_3", "09:12", { scheduledFor: ms("12:30") }),
  ];
  const agents = [{ id: "a1", records: [call("toolu_9", "Bash", "09:20")] }];
  assert.deepEqual(await open(records, agents), ["command toolu_1", "> command toolu_9", "wakeup toolu_3"]);
  assert.deepEqual(await open(records, agents, session({ sessionSince: ms("10:00") })), []);
});

test("an open question or plan: the session waits for the person", async () => {
  for (const name of ["AskUserQuestion", "ExitPlanMode"]) {
    const seen = await one(claude({ "501.json": session() }, [call("toolu_1", name, "09:11")]));
    assert.deepEqual([seen.asksPerson, seen.open], [true, []]);
  }
  const answered = await one(
    claude({ "501.json": session() }, [
      call("toolu_1", "AskUserQuestion", "09:11"),
      result("toolu_1", "09:12"),
    ]),
  );
  assert.equal(answered.asksPerson, false);
});

test("a record of another type that repeats a call opens nothing", async () => {
  const { type: _, ...message } = call("toolu_1", "Bash", "09:11");
  assert.deepEqual(
    await open([
      turn("09:10"),
      { type: "api-request", ...message, messages: [call("toolu_2", "Bash", "09:11")] },
    ]),
    [],
  );
});

test("a call that is written again after its result stays answered", async () => {
  const again = call("toolu_1", "Bash", "09:11");
  assert.deepEqual(await open([again, result("toolu_1", "09:12"), again]), []);
});

// what runs in the background

test("a command in the background is open until its end is told, however it ended", async () => {
  const begun = [
    call("toolu_1", "Bash", "09:11"),
    result("toolu_1", "09:11", { backgroundTaskId: "b1", stdout: "SECRET" }),
  ];
  assert.deepEqual(await open([...begun, turn("09:40")]), ["background_command toolu_1"]);
  for (const status of ["completed", "failed", "killed", "stopped"]) {
    assert.deepEqual(await open([...begun, ended("b1", "09:20", status)]), [], status);
  }
  assert.deepEqual(await open([...begun, call("toolu_2", "TaskStop", "09:20", { task_id: "b1" })]), [
    "tool toolu_2",
  ]);
});

test("a command that a timeout moved to the background is one from its call on", async () => {
  const seen = await one(
    claude({ "501.json": session() }, [
      call("toolu_1", "Bash", "09:11"),
      result("toolu_1", "09:21", { backgroundTaskId: "b1", timedOutAfterMs: 600000 }),
    ]),
  );
  assert.deepEqual(seen.open, [
    {
      kind: "background_command",
      callId: "toolu_1",
      inSubAgent: false,
      openedAt: "2026-12-20T09:11:00.000Z",
      until: null,
    },
  ]);
});

test("an end that is written just before the record of its beginning is an end", async () => {
  assert.deepEqual(
    await open([
      call("toolu_1", "Bash", "09:11"),
      ended("b1", "09:11:01", "completed"),
      result("toolu_1", "09:11:02", { backgroundTaskId: "b1" }),
    ]),
    [],
  );
});

test("one notice that names several tasks ends each of them", async () => {
  const both = {
    ...ended("b1", "09:30", "stopped"),
    content:
      "<task-notification>\n<task-id>b1</task-id>\n<task-id>b2</task-id>\n<status>stopped</status>\n<summary>SECRET</summary>",
  };
  assert.deepEqual(
    await open([
      call("toolu_1", "Bash", "09:11"),
      result("toolu_1", "09:11", { backgroundTaskId: "b1" }),
      call("toolu_2", "Bash", "09:12"),
      result("toolu_2", "09:12", { backgroundTaskId: "b2" }),
      both,
    ]),
    [],
  );
});

test("a Monitor is open like a command, and an event of it ends nothing, whatever the event says", async () => {
  const event = {
    ...ended("m1", "09:30", ""),
    content:
      "<task-notification>\n<task-id>m1</task-id>\n<summary>SECRET</summary>\n<event><status>completed</status></event>",
  };
  const begun = [
    call("toolu_1", "Monitor", "09:11"),
    result("toolu_1", "09:11", { taskId: "m1", persistent: true, timeoutMs: 0 }),
  ];
  assert.deepEqual(await open([...begun, event]), ["background_command toolu_1"]);
  assert.deepEqual(await open([...begun, event, ended("m1", "09:40", "completed")]), []);
});

test("an entry of the task list has a task id too and is nothing that runs", async () => {
  assert.deepEqual(
    await open([
      call("toolu_1", "TaskUpdate", "09:11"),
      result("toolu_1", "09:11", { success: true, taskId: "1", statusChange: { from: "a", to: "b" } }),
    ]),
    [],
  );
});

test("a command in the background from before a restart is told: such a command outlives it", async () => {
  assert.deepEqual(
    await open([
      call("toolu_1", "Bash", "08:11"),
      result("toolu_1", "08:11", { backgroundTaskId: "b1" }),
      turn("09:10"),
    ]),
    ["background_command toolu_1"],
  );
});

// a wake-up

test("a wake-up is open until it is due, until it is stopped, and until a turn begins", async () => {
  const asked = (due: string) => [
    call("toolu_1", "ScheduleWakeup", "11:40"),
    result("toolu_1", "11:40", { scheduledFor: ms(due), wasClamped: false }),
  ];
  const seen = await one(claude({ "501.json": session() }, asked("12:20")));
  assert.deepEqual(seen.open, [
    {
      kind: "wakeup",
      callId: "toolu_1",
      inSubAgent: false,
      openedAt: "2026-12-20T11:40:00.000Z",
      until: "2026-12-20T12:20:00.000Z",
    },
  ]);
  assert.deepEqual(await open(asked("11:59")), []);
  assert.deepEqual(await open([...asked("12:20"), turn("11:50", "scheduled")]), []);
  assert.deepEqual(
    await open([
      ...asked("12:20"),
      call("toolu_2", "ScheduleWakeup", "11:45"),
      result("toolu_2", "11:45", { scheduledFor: ms("12:20"), stopped: true, cancelledWakeups: 1 }),
    ]),
    [],
  );
});

test("the last turn of a person is told, not the one of a program", async () => {
  const seen = await one(
    claude({ "501.json": session() }, [turn("09:10"), turn("09:40"), turn("10:00", "scheduled")]),
  );
  assert.equal(seen.personAt, "2026-12-20T09:40:00.000Z");
});

// sub-agents

const launched = [
  turn("09:10"),
  call("toolu_1", "Agent", "09:11"),
  result("toolu_1", "09:11", { isAsync: true, agentId: "a1", description: "SECRET" }),
];

test("what an open sub-agent waits for is told as its own; the agent itself is no wait", async () => {
  const agents = [{ id: "a1", records: [call("toolu_8", "Bash", "09:12")] }];
  assert.deepEqual(await open(launched, agents), ["> command toolu_8"]);
  assert.deepEqual(await open(launched, [{ id: "a1", records: [] }]), []);
  assert.deepEqual(await open([...launched, turn("09:30")], agents), ["> command toolu_8"]);
});

test("a sub-agent that ended leaves nothing open", async () => {
  const agents = [{ id: "a1", records: [call("toolu_8", "Bash", "09:12")] }];
  for (const status of ["completed", "failed", "killed", "stopped"]) {
    assert.deepEqual(await open([...launched, ended("a1", "09:30", status)], agents), [], status);
  }
  const stop = [call("toolu_2", "TaskStop", "09:30", { task_id: "a1" }), result("toolu_2", "09:30")];
  assert.deepEqual(await open([...launched, ...stop], agents), []);
});

test("a sub-agent that ended and was opened again waits again, but not for the calls of its first life", async () => {
  const agents = [
    { id: "a1", records: [call("toolu_8", "Bash", "09:12"), call("toolu_9", "WebFetch", "10:01")] },
  ];
  const again = [
    ended("a1", "09:30", "killed"),
    call("toolu_2", "SendMessage", "10:00"),
    result("toolu_2", "10:00", { success: true, resumedAgentId: "a1", revivedAgentId: "a1" }),
  ];
  assert.deepEqual(await open([...launched, ...again], agents), ["> tool toolu_9"]);
  assert.deepEqual(await open([...launched, ...again, ended("a1", "10:30", "completed")], agents), []);
});

test("the end of a sub-agent's background command is in the main file", async () => {
  const agents = [
    {
      id: "a1",
      records: [call("toolu_8", "Bash", "09:12"), result("toolu_8", "09:12", { backgroundTaskId: "b8" })],
    },
  ];
  assert.deepEqual(await open(launched, agents), ["> background_command toolu_8"]);
  assert.deepEqual(await open([...launched, ended("b8", "09:20", "completed")], agents), []);
});

test("a sub-agent the turn waits for is known by the call that opened it, until it is finished", async () => {
  const records = [turn("09:10"), call("toolu_1", "Agent", "09:11")];
  const own = [call("toolu_8", "Bash", "09:12")];
  assert.deepEqual(await open(records, [{ id: "a1", meta: { toolUseId: "toolu_1" }, records: own }]), [
    "> command toolu_8",
  ]);
  assert.deepEqual(
    await open(records, [{ id: "a1", meta: { toolUseId: "toolu_1", finished: true }, records: own }]),
    [],
  );
  assert.deepEqual(await open(records, [{ id: "a1", records: own }]), []);
  assert.deepEqual(
    await open(
      [...records, result("toolu_1", "09:50")],
      [{ id: "a1", meta: { toolUseId: "toolu_1" }, records: own }],
    ),
    [],
  );
});

test("a sub-agent of a sub-agent is read as well, and only below an open one", async () => {
  const agents = [
    { id: "a1", meta: { toolUseId: "toolu_1" }, records: [call("toolu_2", "Agent", "09:12")] },
    {
      id: "a2",
      meta: { toolUseId: "toolu_2", parentAgentId: "a1" },
      records: [
        call("toolu_3", "Agent", "09:13"),
        result("toolu_3", "09:13", { isAsync: true, agentId: "a3" }),
      ],
    },
    {
      id: "a3",
      meta: { toolUseId: "toolu_3", parentAgentId: "a2" },
      records: [call("toolu_9", "Bash", "09:14")],
    },
  ];
  assert.deepEqual(await open(launched, agents), ["> command toolu_9"]);
  assert.deepEqual(await open([...launched, ended("a1", "09:30", "completed")], agents), []);
});

// when something last happened

test("the last thing that happened is a record of the chat, of an open sub-agent or a queued message, not a note written later", async () => {
  const activeAt = async (records: unknown[], agents: Agent[] = []) =>
    (await one(claude({ "501.json": session() }, records, agents))).activeAt?.slice(11, 16);
  const later = [
    { type: "system", subtype: "away_summary", timestamp: at("11:00") },
    { type: "attachment", timestamp: at("11:01") },
    { type: "queue-operation", operation: "remove", timestamp: at("11:02") },
  ];
  assert.equal(await activeAt([...launched, ...later]), "09:11");
  assert.equal(await activeAt([...launched, ended("m1", "10:20", "completed")]), "10:20");
  const agents = [{ id: "a1", records: [call("toolu_8", "Bash", "10:40")] }];
  assert.equal(await activeAt(launched, agents), "10:40");
  assert.equal(await activeAt([...launched, ended("a1", "10:41", "completed")], agents), "10:41");
});

test("a file of any sub-agent that was written later is something that happened", async () => {
  const dir = claude({ "501.json": session() }, launched, [{ id: "a9", records: [] }]);
  const file = join(dir, "projects", "-app", "s1", "subagents", "agent-a9.jsonl");
  utimesSync(file, new Date(at("11:10")), new Date(at("11:10")));
  assert.equal((await one(dir)).activeAt, "2026-12-20T11:10:00.000Z");
});

test("no text of a session file, a transcript or a sub-agent is in what is told", async () => {
  const dir = claude(
    { "501.json": session(), "502.json": session({ pid: 502, status: "SECRET" }) },
    [
      ...launched,
      call("toolu_2", "mcp__SECRET__SECRET", "09:20"),
      call("toolu_3", "Bash", "09:21", { command: "SECRET", description: "SECRET" }),
      { type: "ai-title", aiTitle: "SECRET" },
    ],
    [
      {
        id: "a1",
        meta: { toolUseId: "toolu_1", description: "SECRET", agentType: "SECRET" },
        records: [call("toolu_8", "SECRET", "09:22")],
      },
    ],
  );
  const seen = await look(dir, { running: { 501: START, 502: START } });
  assert.ok(seen.told);
  assert.equal(seen.sessions[0]?.open.length, 3);
  assert.equal(JSON.stringify(seen).includes("SECRET"), false);
  const failed = await look(dir, { ps: new Error("SECRET") });
  assert.equal(JSON.stringify(failed).includes("SECRET"), false);
});

test("a Monitor past its own time runs no more, also when no notice with a status said so", async () => {
  const monitor = (over: Record<string, unknown>) => [
    turn("10:00"),
    call("toolu_1", "Monitor", "10:00"),
    result("toolu_1", "10:00", { taskId: "m1", timeoutMs: 300_000, persistent: false, ...over }),
  ];
  assert.deepEqual(await open(monitor({})), []);
  assert.deepEqual(await open(monitor({ timeoutMs: 10_800_000 })), ["background_command toolu_1"]);
  assert.deepEqual(await open(monitor({ persistent: true })), ["background_command toolu_1"]);
});

test("a sub-agent opened again after a restart does not have the background commands of its first life", async () => {
  const revived = [
    turn("10:00"),
    call("toolu_2", "SendMessage", "10:30"),
    result("toolu_2", "10:30", { success: true, resumedAgentId: "a1" }),
  ];
  const agent = {
    id: "a1",
    records: [call("toolu_1", "Bash", "08:00"), result("toolu_1", "08:00", { backgroundTaskId: "b1" })],
  };
  assert.deepEqual(await open(revived, [agent]), []);
});

// one session alone, as the hook asks

test("asked for one session, only its transcript is read and the Mac is not asked when it woke", async () => {
  const dir = claude({
    "501.json": session(),
    "502.json": session({ pid: 502, sessionId: "s2" }),
  });
  // a transcript of the other session that cannot be read would count it as not told
  mkdirSync(join(dir, "projects", "-app", "s2.jsonl"), { recursive: true });
  const calls: string[][] = [];
  const exec: Exec = async (file, args) => {
    calls.push([file, ...args]);
    return { stdout: `  501 ${START}\n${process.pid} Sun Dec 20 11:59:59 2026\n` };
  };
  const seen = await lookAtSessions({ claudeDir: dir, exec, now: NOW, sessionId: "s1" });
  assert.ok(seen.told);
  assert.deepEqual([seen.sessions.map((one) => one.sessionId), seen.notTold], [["s1"], 0]);
  assert.deepEqual(
    calls.map(([file]) => file),
    ["/usr/bin/env"],
  );
});

test("asked for one session that is not there: none, or not told while a file cannot be read", async () => {
  const exec: Exec = async () => ({ stdout: `${process.pid} Sun Dec 20 11:59:59 2026\n` });
  const gone = await lookAtSessions({ claudeDir: claude({}), exec, now: NOW, sessionId: "s1" });
  assert.deepEqual(gone, { told: true, notTold: 0, wokeAt: null, sessions: [] });
  const unread = claude({ "501.json": "not json" });
  assert.equal((await lookAtSessions({ claudeDir: unread, exec, now: NOW, sessionId: "s1" })).told, false);
});
