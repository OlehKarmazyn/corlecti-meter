import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { createClaudeCodeSource } from "../../src/sources/claude-code/index.js";
import { runIngest } from "../../src/sources/ingest.js";
import { insertEvents, openStore, setMeta } from "../../src/store/index.js";
import { writeLimitReadings } from "../../src/store/limits.js";
import { validate } from "../contract/validate.js";
import { type Env, type Result, run, seedProject, staleStorePrices, tempEnv } from "./rollup-helpers.js";

// `meter session`: what one session did. Times are on 2026-12-01; a million input tokens of claude-opus-5-5 cost $4.

const NOW = "2026-12-01T20:00:00.000Z";
const ID = "aaaaaaaa-1111-4111-8111-111111111111";
const RUN = "bbbbbbbb-2222-4222-8222-222222222222";
const SCHEMA = JSON.parse(readFileSync("src/contract/session.v1.schema.json", "utf8"));

const session = (env: Env, ...argv: string[]): Promise<Result> =>
  run(["session", ...argv, "--db", env.db, "--config", env.config], env, NOW);
const at = (time: string): string => `2026-12-01T${time.length === 5 ? `${time}:00` : time}.000Z`;

type Line = Record<string, unknown>;
const base = (sessionId: string, time: string): Line => ({
  sessionId,
  timestamp: at(time),
  cwd: "/nonexistent/shop",
});
const prompt = (sessionId: string, time: string, more: Line = {}): Line => ({
  ...base(sessionId, time),
  type: "user",
  turnOrigin: "human",
  message: { role: "user", content: "SECRET prompt" },
  ...more,
});
let made = 0;
/** One answer that cost $4 for each million of input tokens; with `call`, it calls a tool. */
function answer(
  sessionId: string,
  time: string,
  millions: number,
  call?: [string, string, Line],
  more: Line = {},
): Line {
  made += 1;
  const content = [{ type: "text", text: "SECRET answer" }];
  const use = call && { type: "tool_use", id: call[0], name: call[1], input: call[2] };
  return {
    ...base(sessionId, time),
    type: "assistant",
    requestId: `req_${made}`,
    message: {
      id: `msg_${made}`,
      model: "claude-opus-5-5",
      usage: {
        input_tokens: millions * 1_000_000,
        output_tokens: 0,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
      content: use ? [use] : content,
    },
    ...more,
  };
}
const result = (sessionId: string, time: string, id: string, more: Line = {}, isError = false): Line => ({
  ...base(sessionId, time),
  type: "user",
  message: {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content: "SECRET result" }],
  },
  ...more,
});
const notice = (id: string): string =>
  `<task-notification>\n<task-id>${id}</task-id>\n<output-file>/tmp/SECRET</output-file>\n<status>completed</status>\n<summary>SECRET</summary>\n</task-notification>`;
const cost = (sessionId: string): Line => ({
  type: "cost-state",
  sessionId,
  totalCostUSD: 0,
  totalAPIDuration: 65_000,
  totalAPIDurationWithoutRetries: 5000,
});

function write(env: Env, name: string, lines: Line[]): void {
  const path = join(env.dir, ".claude", "projects", "-work-shop", name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
}

const COMMAND = "make SECRET-first\nrm SECRET-second";

/** A session with a sub-agent and a run, all their text a secret, read into the store at 15:00. */
async function seeded(config: Line = {}): Promise<Env> {
  const env = tempEnv(config);
  write(env, `${ID}.jsonl`, [
    { type: "ai-title", aiTitle: "the shop window", sessionId: ID },
    prompt(ID, "10:00"),
    answer(ID, "10:01", 1, ["t1", "Bash", { command: COMMAND, description: "SECRET" }]),
    result(ID, "10:11", "t1", { toolUseResult: { stdout: "SECRET" } }, true),
    answer(ID, "10:12", 1, ["t2", "Bash", { command: COMMAND, description: "SECRET" }]),
    result(ID, "10:12:30", "t2", { toolUseResult: { stdout: "SECRET", backgroundTaskId: "b1" } }),
    answer(ID, "10:13", 1, ["t3", "Agent", { prompt: "SECRET", subagent_type: "SECRET" }]),
    result(ID, "10:23", "t3"),
    answer(ID, "10:24", 1, ["t4", "AskUserQuestion", { questions: ["SECRET"] }]),
    result(ID, "10:34", "t4", { toolUseResult: { answers: { "SECRET question": "SECRET" } } }),
    answer(ID, "10:35", 1, ["t5", "SECRET tool", { file_path: "/SECRET/path" }]),
    result(ID, "10:36", "t5"),
    answer(ID, "10:37", 1),
    { type: "queue-operation", operation: "enqueue", ...base(ID, "10:47"), content: notice("b1") },
    prompt(ID, "10:47", {
      origin: { kind: "task-notification" },
      message: { role: "user", content: notice("b1") },
    }),
    answer(ID, "10:48", 1),
    {
      ...base(ID, "10:49"),
      type: "assistant",
      isApiErrorMessage: true,
      error: "overloaded_error",
      apiErrorStatus: 529,
      message: { id: "e1", model: "<synthetic>", content: [{ type: "text", text: "SECRET error" }] },
    },
    cost(ID),
  ]);
  write(env, `${ID}/subagents/agent-a1b2c3d4e5.jsonl`, [
    prompt(ID, "10:13", { agentId: "a1b2c3d4e5", isSidechain: true }),
    answer(ID, "10:14", 5, ["s1", "Read", { file_path: "/SECRET" }], {
      agentId: "a1b2c3d4e5",
      isSidechain: true,
      attributionAgent: "Explore",
    }),
    result(ID, "10:15", "s1", { agentId: "a1b2c3d4e5", isSidechain: true }),
    answer(ID, "10:22", 1, undefined, {
      agentId: "a1b2c3d4e5",
      isSidechain: true,
      attributionAgent: "Explore",
    }),
  ]);
  write(env, `${RUN}.jsonl`, [
    { type: "derived-from", sessionId: RUN, sessions: [{ id: ID, via: "subprocess", started: RUN }] },
    { type: "ai-title", aiTitle: "the small run", sessionId: RUN },
    prompt(RUN, "10:02", { turnOrigin: "sdk" }),
    answer(RUN, "10:10", 2),
    cost(RUN),
  ]);
  const read = await run(["ingest", "--db", env.db, "--config", env.config], env, "2026-12-01T15:00:00Z");
  assert.equal(read.code, 0, read.err);
  limit(env, "11:00", 28);
  return env;
}

function limit(env: Env, time: string, pct: number): void {
  const store = openStore(env.db);
  writeLimitReadings(
    store,
    [{ at: at(time), window: "five_hour", utilization: pct, resetsAt: at("15:00"), source: "manual" }],
    { tier: null, name: null, origin: null } as never,
  );
  store.close();
}

const json = async (env: Env, ...argv: string[]) =>
  JSON.parse((await session(env, ID, "--json", ...argv)).out);

test("a session reads as when, its time, its heaviest stretch, then who took what and what it waited for", async () => {
  const { code, out, err } = await session(await seeded(), "aaaaaaaa");
  assert.deepEqual([code, err], [0, ""]);
  assert.equal(
    out,
    `shop aaaaaaaa "the shop window": 2026-12-01 10:01 to 10:48 (UTC)
≈ $60.00 API-equivalent · ≈28.0% of a 5-hour limit · 10 requests · 1 sub-agent · 1 run

Time: 48 min from the first to the last activity
  28 min  main thread at work
  10 min  waiting for your answer
  10 min  asleep on a background task or a wake-up
For 5 min 30 s of it only commands and other calls ran, and no model worked.
2 turns without a working time of their own, 38 min long.
You answered 1 time, after 10 min of waiting (the waits for permissions you gave are not in it).

Heaviest stretch: 10:10 to 10:15, $36.00 (≈16.8%) in 4 requests: main thread $8.00, sub-agents $20.00, runs $8.00, at most 2 at work at once, most of it claude-opus-5-5; no cache written again after a pause.

In steps of 5 minutes
from   cost    limit   main thread  sub-agents  runs
10:00  $4.00   ≈1.9%   $4.00        $0.00       $0.00
10:10  $36.00  ≈16.8%  $8.00        $20.00      $8.00
10:20  $8.00   ≈3.7%   $4.00        $4.00       $0.00
10:35  $8.00   ≈3.7%   $8.00        $0.00       $0.00
10:45  $4.00   ≈1.9%   $4.00        $0.00       $0.00

Who took it
part         cost    limit   requests  cache for 5 min  for 1 h  written again  that cost
main thread  $28.00  ≈13.1%  7         0                0
sub-agents   $24.00  ≈11.2%  2         0                0
runs         $8.00   ≈3.7%   1         0                0

Sub-agents
cost    limit   began  worked  calls  failed  model            type     agent
$24.00  ≈11.2%  10:14  9 min   1      0       claude-opus-5-5  Explore  a1b2c3d4

Runs (claude -p)
cost   limit  began  worked  sub-agents  project  session   name
$8.00  ≈3.7%  10:10  8 min               shop     bbbbbbbb  the small run

Longest calls
ran     waited  began  tool   by              ended
10 min          10:01  Bash   main thread     failed
10 min          10:13  Agent  main thread     ok
1 min           10:14  Read   agent a1b2c3d4  ok
1 min           10:35  other  main thread     ok

Longest sleeps
for     from   to     on
10 min  10:37  10:47  command

6 calls: 1 failed, 1 repeated (1 after a failure).
1 API error: 1x overloaded_error 529.
Requests sent again took 2 min, added up over all agents.

The percents of the limit are an estimate, shared out by cost. claude.ai and computers Meter does not read use the same limit, so the part may be smaller.
The logs were last read at 2026-12-01 15:00: what came after is not in this.
`,
  );
});

test("--json is the object of its schema, with and without the calls", async () => {
  const env = await seeded();
  const plain = await json(env);
  assert.equal(plain.schema, "corlecti-meter/session@1");
  assert.deepEqual(validate(SCHEMA, plain), []);
  assert.equal("call_list" in plain, false);
  assert.deepEqual([plain.use.sessions, plain.use.cost_usd, plain.use.points], [2, 60, 28]);
  const listed = await json(env, "--calls", "--titles");
  assert.deepEqual(validate(SCHEMA, listed), []);
  assert.deepEqual(
    listed.call_list.map((c: { tool: string; outcome: string; repeated: boolean }) => [
      c.tool,
      c.outcome,
      c.repeated,
    ]),
    [
      ["Bash", "failed", false],
      ["Bash", "ok", true],
      ["Agent", "ok", false],
      ["Read", "ok", false],
      ["AskUserQuestion", "ok", false],
      ["other", "ok", false],
    ],
  );
});

test("the points are the ones of meter window for the same sessions", async () => {
  const env = await seeded();
  const window = await run(
    ["window", "--at", at("11:00"), "--json", "--db", env.db, "--config", env.config],
    env,
    NOW,
  );
  const [family] = JSON.parse(window.out).families;
  const found = await json(env);
  assert.equal(found.use.points, family.points);
  assert.equal(found.parts.runs.points, family.sessions.find((s: Line) => s.session_id === RUN).points);
});

test("no text of a chat, path, error or tool input is in any output; --commands prints the first line of a command", async () => {
  const env = await seeded();
  for (const flags of [[], ["--calls"], ["--titles"], ["--json"], ["--json", "--calls", "--titles"]]) {
    const { code, out } = await session(env, ID, ...flags);
    assert.equal(code, 0);
    assert.doesNotMatch(out, /SECRET/, flags.join(" "));
  }
  const { out } = await session(env, ID, "--commands", "--calls", "--titles");
  assert.deepEqual(out.match(/.{5}SECRET\S*/g), ["make SECRET-first"]);
  const refused = await session(env, ID, "--commands", "--json");
  assert.deepEqual([refused.code, refused.out], [2, ""]);
  assert.match(refused.err, /--commands .*--json/);
});

test("a long command is cut at 120 characters", async () => {
  const env = tempEnv();
  write(env, `${ID}.jsonl`, [
    answer(ID, "10:01", 1, ["t1", "Bash", { command: "x".repeat(500) }]),
    result(ID, "10:11", "t1"),
  ]);
  await run(["ingest", "--db", env.db, "--config", env.config], env, NOW);
  assert.match((await session(env, ID, "--commands")).out, /[^x]x{119}…\n/);
});

test("nothing is stored: the bytes of the store are the same after the command", async () => {
  const env = await seeded();
  const before = readFileSync(env.db);
  await session(env, ID, "--calls", "--commands");
  await session(env, ID, "--json", "--titles", "--calls");
  assert.equal(readFileSync(env.db).equals(before), true);
});

test("the names are on the terminal, and in JSON only when asked", async () => {
  const env = await seeded();
  const { out } = await session(env, ID);
  assert.match(out, /the shop window/);
  assert.match(out, /the small run/);
  assert.equal("title" in (await json(env)).session, false);
  const named = await json(env, "--titles");
  assert.deepEqual([named.session.title, named.runs[0].title], ["the shop window", "the small run"]);
});

test("current is the session of the environment, and needs one", async () => {
  const env = await seeded();
  const ask = async (more: Record<string, string>) => {
    let [out, err] = ["", ""];
    const code = await main(["session", "current", "--json", "--db", env.db, "--config", env.config], {
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
      env: { HOME: env.dir, METER_LOCK_DIR: env.dir, METER_NOW: NOW, ...more },
    });
    return { code, out, err };
  };
  assert.equal(JSON.parse((await ask({ CLAUDE_CODE_SESSION_ID: ID })).out).session.session_id, ID);
  const outside = await ask({});
  assert.deepEqual([outside.code, outside.out], [2, ""]);
  assert.match(outside.err, /inside Claude Code/);
});

test("what it cannot answer is a refusal with one sentence", async () => {
  const env = await seeded();
  const second = "aaaaaaaa-9999-4999-8999-999999999999";
  write(env, `${second}.jsonl`, [answer(second, "12:00", 1)]);
  for (const [argv, said] of [
    [[], /^session: .*its id, the first 8 characters of it, or current\n$/],
    [
      ["short"],
      /^session: unexpected argument "short": not a session id \(8 characters or more\) and not current\n$/,
    ],
    [["../../etc/passwd"], /unexpected argument/],
    [["cccccccc"], /^session: no session .*cccccccc.*\n$/],
    [[second], /not read yet.*meter ingest/],
  ] as const) {
    const refused = await session(env, ...argv);
    assert.deepEqual([refused.code, refused.out], [2, ""], argv.join(" "));
    assert.match(refused.err, said);
    assert.equal(refused.err.trimEnd().includes("\n"), false);
  }
  await run(["ingest", "--db", env.db, "--config", env.config], env, NOW);
  const several = await session(env, "aaaaaaaa");
  assert.equal(several.code, 2);
  assert.match(several.err, new RegExp(`${ID}.*${second}`));
  assert.equal((await session(env, ID, "--json")).code, 0);
});

test("without logs, without a read and with other prices it refuses as meter window does", async () => {
  const none = await session(tempEnv(), ID);
  assert.equal(none.code, 2);
  assert.match(none.err, /No Claude Code logs found/);
  const unread = tempEnv();
  write(unread, `${ID}.jsonl`, [answer(ID, "10:00", 1)]);
  assert.match((await session(unread, ID)).err, /The logs are not read yet/);
  const env = await seeded();
  staleStorePrices(env);
  const stale = await session(env, ID);
  assert.deepEqual([stale.code, stale.out], [1, ""]);
  assert.match(stale.err, /meter reprice/);
});

test("without its transcript a session keeps its cost, turns and answers, and the text says what is gone", async () => {
  const env = tempEnv();
  seedProject(env, "shop", { tsUtc: at("10:05"), input: 1_000_000 });
  const store = openStore(env.db);
  const sessionId = `seed-shop-${at("10:05")}`;
  const payload = { endTs: at("10:09"), workedMs: 120_000, origin: "human", pendingBackground: 0 };
  insertEvents(store, [{ type: "turn", tsUtc: at("10:04"), sessionId, payload }]);
  store.close();
  const { code, out } = await session(env, "seed-shop");
  assert.equal(code, 0);
  assert.match(out, /\$4\.00/);
  assert.match(out, /transcript .* gone/);
  assert.match(out, /1 turn.*2 min/);
  assert.doesNotMatch(out, /at work|0 calls/);
  const object = JSON.parse((await session(env, "seed-shop", "--json", "--calls")).out);
  assert.deepEqual(validate(SCHEMA, object), []);
  assert.deepEqual([object.time, object.call_list, object.turns.worked_ms], [null, null, 120_000]);
});

test("without a reading of the limit there is no percent, and with one the estimate is said to be one", async () => {
  const env = tempEnv();
  write(env, `${ID}.jsonl`, [prompt(ID, "10:00"), answer(ID, "10:05", 1)]);
  await run(["ingest", "--db", env.db, "--config", env.config], env, NOW);
  assert.doesNotMatch((await session(env, ID)).out, /%/);
  limit(env, "11:00", 5);
  const { out } = await session(env, ID);
  assert.match(out, /≈5\.0%/);
  assert.match(out, /an estimate.*claude\.ai and computers Meter does not read use the same limit/);
});

test("until this version has read the logs once, one line says that runs and turns are missing", async () => {
  const env = await seeded();
  const line = /this version of Meter has not read all logs\..*`meter ingest`/;
  assert.doesNotMatch((await session(env, ID)).out, line);
  const store = openStore(env.db);
  setMeta(store, `parser_done:${createClaudeCodeSource().name}`, "1");
  store.close();
  assert.match((await session(env, ID)).out, line);
});

test("a wait says when it holds the time until it was allowed, or the Mac may have been asleep", async () => {
  const env = tempEnv();
  write(env, `${ID}.jsonl`, [
    prompt(ID, "10:00"),
    answer(ID, "10:01", 1, ["t1", "Edit", { file_path: "/SECRET" }]),
    result(ID, "10:31", "t1", { permissionDecision: { source: "user_temporary", decision: "accept" } }),
    answer(ID, "10:32", 1, ["t2", "Bash", { command: "SECRET", timeout: 60_000 }]),
    result(ID, "12:32", "t2"),
    answer(ID, "12:33", 1, ["t3", "Bash", { command: "SECRET", run_in_background: true }]),
    result(ID, "12:34", "t3", { toolUseResult: { backgroundTaskId: "b9" } }),
    answer(ID, "12:35", 1),
  ]);
  await run(["ingest", "--db", env.db, "--config", env.config], env, NOW);
  const { out } = await session(env, ID);
  assert.match(out, /2 h .*Bash.*longer than it may run: the Mac may have been asleep/);
  assert.match(out, /30 min .*Edit.*with the time until you allowed it/);
  assert.match(out, /1 background task has no end in the log: sleep on it, if any, is in "between turns"\./);
});

test("a call of hours that has no limit of its own gets a word about a Mac that sleeps", async () => {
  const env = tempEnv();
  write(env, `${ID}.jsonl`, [
    prompt(ID, "02:00"),
    answer(ID, "02:01", 1, ["t1", "WebFetch", { url: "https://example.com" }]),
    result(ID, "10:31", "t1"),
    answer(ID, "10:32", 1),
  ]);
  await run(["ingest", "--db", env.db, "--config", env.config], env, NOW);
  assert.match(
    (await session(env, ID)).out,
    /took hours by the clock of the log, which goes on while a Mac sleeps/,
  );
});

test("a time under half a second is left out, never printed as 0 s", async () => {
  const env = tempEnv();
  const started = {
    type: "call-started",
    sessionId: ID,
    toolUseId: "t1",
    timestamp: "2026-12-01T10:01:00.200Z",
  };
  write(env, `${ID}.jsonl`, [
    prompt(ID, "10:00"),
    answer(ID, "10:01", 1, ["t1", "Bash", { command: "SECRET" }]),
    started,
    result(ID, "10:11", "t1"),
    answer(ID, "10:12", 1),
    prompt(ID, "10:12", { timestamp: "2026-12-01T10:12:00.300Z" }),
    answer(ID, "10:13", 1),
  ]);
  await run(["ingest", "--db", env.db, "--config", env.config], env, NOW);
  const object = JSON.parse((await session(env, ID, "--json")).out);
  assert.deepEqual([object.time.between_ms, object.waits[0].queued_ms], [300, 200]);
  const { out } = await session(env, ID);
  assert.match(out, /10 min .*Bash/);
  assert.doesNotMatch(out, /\b0 s\b/);
});

test("a session of another computer has its cost, and is not joined to a transcript here", async () => {
  const env = tempEnv();
  const remote = join(env.dir, "copy");
  mkdirSync(join(remote, "projects", "-work-shop"), { recursive: true });
  const lines = [prompt(ID, "10:00"), answer(ID, "10:05", 1)].map((line) => `${JSON.stringify(line)}\n`);
  writeFileSync(join(remote, "projects", "-work-shop", `${ID}.jsonl`), lines.join(""));
  // a transcript with the same id on this computer: it would name the session and give it a time
  write(env, `${ID}.jsonl`, [
    { type: "ai-title", aiTitle: "a local name", sessionId: ID },
    prompt(ID, "10:00"),
  ]);
  const store = openStore(env.db);
  ensurePricingVersion(store);
  runIngest(createClaudeCodeSource(), remote, { reader: store, writer: store, hostId: "remote:workstation" });
  store.close();
  const { code, out } = await session(env, ID);
  assert.equal(code, 0);
  assert.match(out, /^\S+ \(workstation\) aaaaaaaa: 2026-12-01 10:05 to 10:05/);
  assert.match(out, /\$4\.00/);
  assert.match(out, /The transcript of this session is on another computer/);
  assert.doesNotMatch(out, /a local name|at work/);
  const object = JSON.parse((await session(env, ID, "--json", "--titles")).out);
  assert.deepEqual(validate(SCHEMA, object), []);
  assert.deepEqual(
    [object.session.host, object.session.title, object.time, object.calls, object.transcripts],
    ["workstation", null, null, null, { read: 0, missing: 1 }],
  );
});

test("what a fork copied is its source's: request, call, compaction and answer", async () => {
  const env = tempEnv();
  const FORK = "cccccccc-3333-4333-8333-333333333333";
  // the source's records, as both files hold them: the fork under its own id
  const shared = (id: string): Line[] => {
    const lines = [
      prompt(id, "10:00"),
      answer(id, "10:01", 1, ["t1", "Bash", { command: "SECRET" }]),
      result(id, "10:05", "t1", {}, true),
      answer(id, "10:06", 1, ["t2", "AskUserQuestion", { questions: ["SECRET"] }]),
      result(id, "10:16", "t2", { toolUseResult: { answers: { a: "SECRET" } } }),
      {
        ...base(id, "10:17"),
        type: "system",
        subtype: "compact_boundary",
        compactMetadata: { trigger: "auto" },
      },
      answer(id, "10:18", 1),
    ];
    return lines.map((line, i) => {
      const message = line.message as Line;
      return line.type === "assistant"
        ? { ...line, requestId: `req_shared_${i}`, message: { ...message, id: `msg_shared_${i}` } }
        : line;
    });
  };
  write(env, `${ID}.jsonl`, shared(ID));
  write(env, `${FORK}.jsonl`, [
    ...shared(FORK).map((line) => ({ ...line, forkedFrom: { sessionId: ID, messageUuid: "SECRET" } })),
    prompt(FORK, "12:00"),
    answer(FORK, "12:01", 2, ["t3", "Read", { file_path: "/SECRET" }]),
    result(FORK, "12:03", "t3"),
    answer(FORK, "12:04", 1),
  ]);
  await run(["ingest", "--db", env.db, "--config", env.config], env, NOW);
  const read = async (id: string) => {
    const { use, calls, turns, time } = JSON.parse((await session(env, id, "--json")).out);
    return [use.cost_usd, use.compactions, calls.count, calls.failed, turns.answers, time.span_ms / 60_000];
  };
  assert.deepEqual(await read(ID), [12, 1, 2, 1, 1, 18]);
  assert.deepEqual(await read(FORK), [12, 0, 1, 0, 0, 4]);
});

test("without its transcript nothing says how long a sub-agent worked", async () => {
  const env = tempEnv();
  const agent = { agentId: "a1b2c3d4e5", isSidechain: true };
  write(env, `${ID}.jsonl`, [prompt(ID, "10:00"), answer(ID, "10:01", 1)]);
  write(env, `${ID}/subagents/agent-a1b2c3d4e5.jsonl`, [
    answer(ID, "10:05", 1, undefined, agent),
    answer(ID, "15:05", 1, undefined, agent),
  ]);
  await run(["ingest", "--db", env.db, "--config", env.config], env, NOW);
  rmSync(join(env.dir, ".claude", "projects", "-work-shop"), { recursive: true });
  const { out } = await session(env, ID);
  assert.match(out, /\$8\.00 +10:05 +n\/a +n\/a +n\/a +claude-opus-5-5/);
});
