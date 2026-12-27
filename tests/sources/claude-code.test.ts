import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { createClaudeCodeSource } from "../../src/sources/claude-code/index.js";
import type { ParsedFile, SourceFile } from "../../src/sources/types.js";

const FIXTURES = resolve("tests/fixtures/claude-code");

function parseFixture(relativePath: string): ParsedFile {
  const source = createClaudeCodeSource();
  const file = source
    .discover(FIXTURES)
    .find((candidate) => relative(FIXTURES, candidate.path) === relativePath);
  assert.ok(file, `fixture ${relativePath} not discovered`);
  return source.parse(file as SourceFile);
}

function parseLines(lines: string[], slug = "-temp-slug"): ParsedFile {
  const root = mkdtempSync(join(tmpdir(), "meter-cc-"));
  const dir = join(root, "projects", slug);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "x.jsonl");
  writeFileSync(path, `${lines.join("\n")}\n`);
  const source = createClaudeCodeSource();
  const file = source.discover(root)[0] as SourceFile;
  return source.parse(file);
}

test("discover lists top-level transcripts, subagent transcripts and history, sorted", () => {
  const files = createClaudeCodeSource().discover(FIXTURES);
  assert.deepEqual(
    files.map((file) => relative(FIXTURES, file.path)),
    [
      "history.jsonl",
      "projects/-vanished-app/s1.jsonl",
      "projects/-vanished-app/s1/subagents/agent-a1.jsonl",
      "projects/-vanished-app/s1/subagents/workflows/wf_x/agent-b.jsonl",
      "projects/-vanished-other/s3a.jsonl",
      "projects/-vanished-other/s3b.jsonl",
    ],
  );
  for (const file of files) {
    assert.ok(file.size > 0);
    assert.ok(Number.isInteger(file.mtime) && file.mtime > 0);
  }
});

test("discover on a root without projects or history finds nothing", () => {
  const empty = mkdtempSync(join(tmpdir(), "meter-empty-"));
  assert.deepEqual(createClaudeCodeSource().discover(empty), []);
});

test("parse counts the corrupt line, the merged line and the record without message.id as skipped", () => {
  assert.equal(parseFixture("projects/-vanished-app/s1.jsonl").skippedLines, 3);
});

test("parse ignores a record type it does not know without throwing or counting it", () => {
  const parsed = parseLines([
    '{"type":"future-thing","timestamp":"2026-10-01T10:00:00.000Z","x":1}',
    "",
    '{"type":"user","timestamp":"2026-10-01T10:00:01.000Z"}',
  ]);
  assert.deepEqual(parsed, { requests: [], events: [], prompts: [], sessions: [], skippedLines: 0 });
});

test("parse skips and counts an assistant record whose shape it does not know", () => {
  const parsed = parseLines([
    '{"type":"assistant","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s","uuid":"u1","message":{"id":"m1","model":"claude-opus-5"}}',
    '{"type":"assistant","timestamp":"not a date","sessionId":"s","uuid":"u2","message":{"id":"m2","model":"claude-opus-5","usage":{"input_tokens":1}}}',
    '{"type":"assistant","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s","message":{"id":"m3","model":"claude-opus-5","usage":{"input_tokens":1}}}',
    "[1,2,3]",
    "42",
  ]);
  assert.equal(parsed.requests.length, 0);
  assert.equal(parsed.skippedLines, 5);
});

test("parse turns a null count into 0", () => {
  const parsed = parseLines([
    '{"type":"assistant","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s","uuid":"u1","requestId":"r1","message":{"id":"m1","model":"claude-opus-5","usage":{"input_tokens":null,"output_tokens":7,"cache_read_input_tokens":null,"cache_creation_input_tokens":null}}}',
  ]);
  const request = parsed.requests[0];
  assert.equal(request?.input, 0);
  assert.equal(request?.output, 7);
  assert.equal(request?.cacheRead, 0);
  assert.equal(request?.cacheW5m, 0);
  assert.equal(request?.thinking, 0);
});

test("a changed log format: renamed token fields are not understood, never a request of zero tokens", () => {
  const parsed = parseLines([
    '{"type":"assistant","version":"2.3.0","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s","uuid":"u1","requestId":"r1","message":{"id":"m1","model":"claude-opus-5","usage":{"inputTokens":100,"outputTokens":7}}}',
  ]);
  assert.deepEqual(parsed.requests, []);
  assert.equal(parsed.skippedLines, 1);
  assert.deepEqual(parsed.notUnderstood, { records: 1, version: "2.3.0" });
});

test("a changed log format: one of the two token fields renamed is enough to refuse the record", () => {
  const parsed = parseLines([
    '{"type":"assistant","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s","uuid":"u1","requestId":"r1","message":{"id":"m1","model":"claude-opus-5","usage":{"input_tokens":100,"generated_tokens":7}}}',
    '{"type":"assistant","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s","uuid":"u2","requestId":"r2","message":{"id":"m2","model":"claude-opus-5","usage":{"prompt_tokens":100,"output_tokens":7}}}',
  ]);
  assert.deepEqual(parsed.requests, []);
  assert.deepEqual(parsed.notUnderstood, { records: 2, version: null });
});

test("a changed log format: a cache field that is not there under its name refuses the record", () => {
  const record = (id: string, usage: string) =>
    `{"type":"assistant","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s","uuid":"${id}","requestId":"${id}","message":{"id":"${id}","model":"claude-opus-5","usage":${usage}}}`;
  const parsed = parseLines([
    record(
      "read",
      '{"input_tokens":1,"output_tokens":7,"cached_input_tokens":90000,"cache_creation_input_tokens":0}',
    ),
    record(
      "written",
      '{"input_tokens":1,"output_tokens":7,"cache_read_input_tokens":0,"cache_write_input_tokens":90000}',
    ),
    record("both", '{"input_tokens":1,"output_tokens":7}'),
  ]);
  assert.deepEqual(parsed.requests, []);
  assert.deepEqual(parsed.notUnderstood, { records: 3, version: null });
});

test("a changed log format: cache tiers that do not hold all that was written to the cache", () => {
  const record = (id: string, tiers: string) =>
    `{"type":"assistant","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s","uuid":"${id}","requestId":"${id}","message":{"id":"${id}","model":"claude-opus-5","usage":{"input_tokens":1,"output_tokens":7,"cache_read_input_tokens":0,"cache_creation_input_tokens":500,"cache_creation":${tiers}}}}`;
  const parsed = parseLines([
    record("known", '{"ephemeral_5m_input_tokens":200,"ephemeral_1h_input_tokens":300}'),
    record("one-renamed", '{"ephemeral_5m_input_tokens":200,"ephemeral_60m_input_tokens":300}'),
    record("both-renamed", '{"tier_5m":200,"tier_1h":300}'),
    record(
      "a-third",
      '{"ephemeral_5m_input_tokens":0,"ephemeral_1h_input_tokens":0,"ephemeral_1d_input_tokens":500}',
    ),
  ]);
  assert.deepEqual(
    parsed.requests.map((request) => [request.messageId, request.cacheW5m, request.cacheW1h]),
    [["known", 200, 300]],
  );
  assert.deepEqual(parsed.notUnderstood, { records: 3, version: null });
});

test("a changed log format: renamed fields in the parts of a request with several iterations", () => {
  const parsed = parseLines([
    '{"type":"assistant","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s","uuid":"u1","requestId":"r1","message":{"id":"m1","model":"claude-opus-5","usage":{"input_tokens":1,"output_tokens":1,"iterations":[{"inputTokens":5,"outputTokens":5},{"inputTokens":1,"outputTokens":1}]}}}',
  ]);
  assert.deepEqual(parsed.requests, []);
  assert.deepEqual(parsed.notUnderstood, { records: 1, version: null });
});

test("a changed log format: a renamed usage object is not understood", () => {
  const parsed = parseLines([
    '{"type":"assistant","version":"2.3.0","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s","uuid":"u1","requestId":"r1","message":{"id":"m1","model":"claude-opus-5","tokenUsage":{"input_tokens":100,"output_tokens":7}}}',
  ]);
  assert.deepEqual(parsed.requests, []);
  assert.deepEqual(parsed.notUnderstood, { records: 1, version: "2.3.0" });
});

test("a changed log format: a record with token counts under a type that is not known is not understood", () => {
  const parsed = parseLines([
    '{"type":"model-response","version":"2.3.0","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s","uuid":"u1","requestId":"r1","message":{"id":"m1","model":"claude-opus-5","usage":{"input_tokens":100,"output_tokens":7,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}',
  ]);
  assert.deepEqual(parsed.requests, []);
  assert.equal(parsed.skippedLines, 1);
  assert.deepEqual(parsed.notUnderstood, { records: 1, version: "2.3.0" });
});

test("a request that really used zero tokens is a request", () => {
  const parsed = parseLines([
    '{"type":"assistant","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s","uuid":"u1","requestId":"r1","message":{"id":"m1","model":"claude-opus-5","usage":{"input_tokens":0,"output_tokens":0,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}',
  ]);
  assert.equal(parsed.requests.length, 1);
  assert.equal(parsed.skippedLines, 0);
  assert.equal(parsed.notUnderstood, undefined);
});

test("a line that was cut off is skipped, and is no sign of a changed format", () => {
  const parsed = parseLines(['{"type":"assistant","timestamp":"2026-10-01T10:0']);
  assert.equal(parsed.skippedLines, 1);
  assert.equal(parsed.notUnderstood, undefined);
});

test("the version of a record that is not understood is kept only when it looks like one", () => {
  const parsed = parseLines([
    '{"type":"assistant","version":"see /work/secret","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s"}',
  ]);
  assert.deepEqual(parsed.notUnderstood, { records: 1, version: null });
});

test("parse: request_key is the requestId, or one fixed key when the record has none", () => {
  const requests = parseFixture("projects/-vanished-app/s1.jsonl").requests;
  const withId = requests.find((request) => request.messageId === "msg_1");
  const withoutId = requests.find((request) => request.messageId === "msg_2");
  assert.equal(withId?.requestKey, "req_1");
  assert.equal(withoutId?.requestKey, "no-request-id");
});

test("parse: thinking tokens are stored apart and output is the logged output_tokens", () => {
  const request = parseFixture("projects/-vanished-app/s1.jsonl").requests.find(
    (candidate) => candidate.messageId === "msg_2",
  );
  assert.equal(request?.output, 80);
  assert.equal(request?.thinking, 30);
});

test("parse: an older record with only cache_creation_input_tokens puts it in cache_w5m", () => {
  const request = parseFixture("projects/-vanished-app/s1.jsonl").requests.find(
    (candidate) => candidate.messageId === "msg_2",
  );
  assert.equal(request?.cacheW5m, 300);
  assert.equal(request?.cacheW1h, 0);
});

test("parse: cache creation splits into the 5m and 1h tiers", () => {
  const request = parseFixture("projects/-vanished-app/s1.jsonl").requests.find(
    (candidate) => candidate.messageId === "msg_1",
  );
  assert.equal(request?.cacheW5m, 200);
  assert.equal(request?.cacheW1h, 50);
  assert.equal(request?.cacheRead, 1000);
  assert.equal(request?.input, 100);
});

test("parse: the [1m] and the dated model ids are normalised on requests", () => {
  const requests = parseFixture("projects/-vanished-app/s1.jsonl").requests;
  assert.equal(requests.find((request) => request.messageId === "msg_1")?.model, "claude-opus-5");
  assert.equal(requests.find((request) => request.messageId === "msg_2")?.model, "claude-mystery-9");
});

test("parse: a main-session copy with agentId empty carries no agent id", () => {
  const request = parseFixture("projects/-vanished-app/s1.jsonl").requests.find(
    (candidate) => candidate.messageId === "msg_1",
  );
  assert.equal(request?.agentId ?? null, null);
  assert.equal(request?.attributionAgent, "general-purpose");
});

test("parse: a subagent copy carries its agent id and the attribution keys, the MCP tool is not stored", () => {
  const parsed = parseFixture("projects/-vanished-app/s1/subagents/agent-a1.jsonl");
  const request = parsed.requests.find((candidate) => candidate.messageId === "msg_1");
  assert.equal(request?.agentId, "a1");
  assert.equal(request?.attributionAgent, "Explore");
  assert.equal(request?.attributionSkill, "demo-skill");
  assert.equal(request?.attributionMcp, "corlecti-map");
  assert.equal(JSON.stringify(parsed).includes("get_board"), false);
});

test("parse: srcFile is always set, and a usage of counts, tier and speed alone leaves no usageRest", () => {
  const parsed = parseFixture("projects/-vanished-app/s1.jsonl");
  for (const request of parsed.requests) {
    assert.match(request.srcFile ?? "", /s1\.jsonl$/);
    assert.equal(request.usageRest, null);
  }
});

test("parse: a vanished cwd keeps the raw cwd and takes the transcript slug as project root", () => {
  const request = parseFixture("projects/-vanished-app/s1.jsonl").requests[0];
  assert.equal(request?.cwd, "/vanished/app");
  assert.equal(request?.projectRoot, "-vanished-app");
});

test("parse: a request carries the descriptive fields of its record", () => {
  const request = parseFixture("projects/-vanished-app/s1.jsonl").requests[0];
  assert.equal(request?.tool, "claude_code");
  assert.equal(request?.sessionId, "s1");
  assert.equal(request?.tsUtc, "2026-10-01T10:00:00.000Z");
  assert.equal(request?.gitBranch, "main");
  assert.equal(request?.ccVersion, "2.1.0");
  assert.equal(request?.entrypoint, "cli");
  assert.equal(request?.effort, "high");
  assert.equal(request?.serviceTier, "standard");
});

test("parse: a synthetic or API-error record goes to events and never to requests", () => {
  const parsed = parseFixture("projects/-vanished-app/s1.jsonl");
  const ids = parsed.requests.map((request) => request.messageId);
  assert.equal(ids.includes("msg_429"), false);
  assert.equal(ids.includes("msg_500"), false);
  assert.equal(parsed.events.length, 2);
});

test("parse: a synthetic record without the isApiErrorMessage flag is still an event", () => {
  const parsed = parseLines([
    '{"type":"assistant","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s","uuid":"u1","message":{"id":"m1","model":"<synthetic>","usage":{"input_tokens":0}}}',
  ]);
  assert.equal(parsed.requests.length, 0);
  assert.equal(parsed.events.length, 1);
});

test("parse: a 429 becomes rate_limit_429 with the three quota fields only", () => {
  const event = parseFixture("projects/-vanished-app/s1.jsonl").events.find(
    (candidate) => candidate.type === "rate_limit_429",
  );
  assert.deepEqual(event, {
    type: "rate_limit_429",
    tsUtc: "2026-10-01T10:10:00.000Z",
    sessionId: "s1",
    payload: { overageStatus: "rejected", rateLimitType: "five_hour", resetsAt: 1790000000 },
  });
});

test("parse: a server error becomes api_error with the error name and status", () => {
  const event = parseFixture("projects/-vanished-app/s1.jsonl").events.find(
    (candidate) => candidate.type === "api_error",
  );
  assert.deepEqual(event, {
    type: "api_error",
    tsUtc: "2026-10-01T10:11:00.000Z",
    sessionId: "s1",
    payload: { apiErrorStatus: 500, error: "server_error" },
  });
});

test("parse: an error that is no code is a message, and is not kept", () => {
  const parsed = parseLines([
    '{"type":"assistant","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s","uuid":"u1","error":"Could not open notes about Alpha","apiErrorStatus":500,"isApiErrorMessage":true,"message":{"id":"m1","model":"<synthetic>"}}',
  ]);
  assert.deepEqual(parsed.events[0]?.payload, { apiErrorStatus: 500, error: null });
});

test("parse: a 429 whose quota fields are absent keeps null, never throws", () => {
  const parsed = parseLines([
    '{"type":"assistant","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s","uuid":"u1","error":"rate_limit","isApiErrorMessage":true,"quotaLimits":{},"message":{"id":"m1","model":"<synthetic>"}}',
  ]);
  assert.deepEqual(parsed.events[0]?.payload, { overageStatus: null, rateLimitType: null, resetsAt: null });
});

test("parse: no prompt text, error text or tool name reaches any parsed field", () => {
  const text = JSON.stringify([
    parseFixture("projects/-vanished-app/s1.jsonl"),
    parseFixture("projects/-vanished-app/s1/subagents/agent-a1.jsonl"),
    parseFixture("history.jsonl"),
  ]);
  assert.equal(text.includes("SECRET"), false);
  assert.equal(text.includes("write the thing"), false);
});

test("parse: cost-state lines become one session row each with the figure of that line", () => {
  const sessions = parseFixture("projects/-vanished-app/s1.jsonl").sessions;
  const costs = sessions.filter((row) => row.ccCostUsd !== undefined && row.ccCostUsd !== null);
  assert.deepEqual(
    costs.map((row) => row.ccCostUsd),
    [1.5, 4.25, 2],
  );
  const best = costs[1];
  assert.equal(best?.sessionId, "s1");
  assert.equal(best?.linesAdded, 20);
  assert.equal(best?.linesRemoved, 5);
  assert.equal(best?.apiMs, 9000);
  assert.equal(best?.toolMs, 1200);
});

test("parse: modelUsage keys are normalised and keys that collapse sum every numeric field", () => {
  const best = parseFixture("projects/-vanished-app/s1.jsonl").sessions.find((row) => row.ccCostUsd === 4.25);
  assert.equal(
    best?.ccModelUsage,
    '{"claude-opus-5":{"costUSD":4.25,"inputTokens":150,"outputTokens":320,"webSearchRequests":0}}',
  );
});

test("parse: the session row takes first and last ts from the assistant records and the slug as project", () => {
  const base = parseFixture("projects/-vanished-app/s1.jsonl").sessions.find(
    (row) => row.firstTs !== undefined && row.firstTs !== null,
  );
  assert.equal(base?.sessionId, "s1");
  assert.equal(base?.tool, "claude_code");
  assert.equal(base?.firstTs, "2026-10-01T10:00:00.000Z");
  assert.equal(base?.lastTs, "2026-10-01T10:11:00.000Z");
  assert.equal(base?.projectRoot, "-vanished-app");
});

test("parse: a cost-state without a numeric totalCostUSD is skipped and counted", () => {
  const parsed = parseLines(['{"type":"cost-state","sessionId":"s","totalCostUSD":"lots","modelUsage":{}}']);
  assert.equal(parsed.skippedLines, 1);
  assert.equal(
    parsed.sessions.filter((row) => row.ccCostUsd !== undefined && row.ccCostUsd !== null).length,
    0,
  );
});

test("parse: history rows become prompts with chars only, the slash flag and the project path", () => {
  const parsed = parseFixture("history.jsonl");
  assert.deepEqual(parsed.prompts, [
    {
      tsUtc: "2026-09-21T14:13:20.000Z",
      tool: "claude_code",
      sessionId: "s1",
      projectRoot: "-vanished-app",
      chars: 6,
      isSlashCommand: true,
    },
    {
      tsUtc: "2026-09-21T14:15:00.000Z",
      tool: "claude_code",
      sessionId: "s1",
      projectRoot: "-vanished-app",
      chars: 15,
      isSlashCommand: false,
    },
  ]);
  assert.equal(parsed.skippedLines, 1);
  assert.deepEqual([parsed.requests, parsed.events, parsed.sessions], [[], [], []]);
});

function git(cwd: string, ...args: string[]): void {
  execFileSync(
    "git",
    ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args],
    { stdio: "ignore" },
  );
}

function recordAt(cwd: string, id: string): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: "2026-10-01T10:00:00.000Z",
    sessionId: "s",
    uuid: id,
    requestId: id,
    cwd,
    message: {
      id,
      model: "claude-opus-5",
      usage: {
        input_tokens: 1,
        output_tokens: 1,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
  });
}

test("parse: a worktree cwd and the main cwd resolve to the same project root, with the git remote", () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "meter-wtp-")));
  git(repo, "init", "-q");
  git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  git(repo, "remote", "add", "origin", "https://example.com/org/repo.git");
  const worktree = join(realpathSync(mkdtempSync(join(tmpdir(), "meter-wtp2-"))), "wt");
  git(repo, "worktree", "add", "-q", worktree);
  const parsed = parseLines([recordAt(repo, "a"), recordAt(worktree, "b")]);
  assert.deepEqual(
    parsed.requests.map((request) => request.projectRoot),
    [repo, repo],
  );
  assert.deepEqual(
    parsed.requests.map((request) => request.gitRemote),
    ["https://example.com/org/repo.git", "https://example.com/org/repo.git"],
  );
});

test("parse: a repo without origin stores git_remote NULL", () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "meter-wtp3-")));
  git(repo, "init", "-q");
  const parsed = parseLines([recordAt(repo, "a")]);
  assert.equal(parsed.requests[0]?.gitRemote ?? null, null);
  assert.equal(parsed.requests[0]?.projectRoot, repo);
});

test("parse: a file with a cost-state and no assistant record passes the transcript slug as project_root", () => {
  const parsed = parseLines(['{"type":"cost-state","sessionId":"s","totalCostUSD":2,"modelUsage":{}}']);
  assert.equal(parsed.sessions.length, 2);
  assert.equal(parsed.sessions[0]?.projectRoot, "-temp-slug");
  assert.equal(parsed.sessions[1]?.projectRoot ?? null, null);
});

test("parse: a token count that is not a safe non-negative integer skips and counts the record", () => {
  const record = (usage: string) =>
    `{"type":"assistant","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s","uuid":"u","message":{"id":"m","model":"claude-opus-5","usage":{"cache_read_input_tokens":0,"cache_creation_input_tokens":0,${usage.slice(1)}}}`;
  assert.equal(parseLines([record('{"input_tokens":1,"output_tokens":1}')]).requests.length, 1, "control");
  const parsed = parseLines([
    record('{"input_tokens":1,"output_tokens":1e30}'),
    record('{"input_tokens":1,"output_tokens":-5}'),
    record('{"input_tokens":1,"output_tokens":1.5}'),
    record('{"input_tokens":"12","output_tokens":1}'),
    record(
      '{"input_tokens":1,"output_tokens":1,"cache_creation":{"ephemeral_5m_input_tokens":9007199254740993}}',
    ),
    record('{"input_tokens":1,"output_tokens":1,"output_tokens_details":{"thinking_tokens":-1}}'),
  ]);
  assert.equal(parsed.requests.length, 0);
  assert.equal(parsed.skippedLines, 6);
});

test("parse: a timestamp the store would refuse skips the line and never widens the session range", () => {
  const record = (id: string, ts: string) =>
    `{"type":"assistant","timestamp":"${ts}","sessionId":"s","uuid":"${id}","requestId":"${id}","message":{"id":"${id}","model":"claude-opus-5","usage":{"input_tokens":0,"output_tokens":1,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}`;
  const synthetic = `{"type":"assistant","timestamp":"+010000-01-01T00:00:00.000Z","sessionId":"s","uuid":"e","message":{"id":"e","model":"<synthetic>"}}`;
  const parsed = parseLines([
    record("a", "2026-10-01T10:00:00.000Z"),
    record("b", "+010000-01-01T00:00:00.000Z"),
    synthetic,
  ]);
  assert.equal(parsed.requests.length, 1);
  assert.equal(parsed.events.length, 0);
  assert.equal(parsed.skippedLines, 2);
  const base = parsed.sessions.find((row) => row.firstTs !== undefined && row.firstTs !== null);
  assert.equal(base?.firstTs, "2026-10-01T10:00:00.000Z");
  assert.equal(base?.lastTs, "2026-10-01T10:00:00.000Z");
});

test("parse: a __proto__ key in modelUsage is data and pollutes nothing", () => {
  const parsed = parseLines([
    '{"type":"cost-state","sessionId":"s","totalCostUSD":1,"modelUsage":{"__proto__":{"polluted":7},"claude-opus-5":{"costUSD":1}}}',
  ]);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  const cost = parsed.sessions.find((row) => row.ccCostUsd === 1);
  assert.equal(cost?.ccModelUsage, '{"__proto__":{"polluted":7},"claude-opus-5":{"costUSD":1}}');
});

test("parse: a continued-in record becomes a continued_in event with the successor session id and no other field", () => {
  const parsed = parseLines([
    '{"type":"continued-in","timestamp":"2026-09-17T14:55:42.807Z","sessionId":"sess-a","continuedInSessionId":"sess-b"}',
  ]);
  assert.deepEqual(parsed.events, [
    {
      type: "continued_in",
      tsUtc: "2026-09-17T14:55:42.807Z",
      sessionId: "sess-a",
      payload: { successorSessionId: "sess-b" },
    },
  ]);
  assert.equal(parsed.skippedLines, 0);
  assert.deepEqual(parsed.sessions, []);
});

test("parse: a continued-in record without a successor, a session or a valid timestamp is skipped and counted", () => {
  const parsed = parseLines([
    '{"type":"continued-in","timestamp":"2026-09-17T14:55:42.807Z","sessionId":"sess-a"}',
    '{"type":"continued-in","timestamp":"2026-09-17T14:55:42.807Z","continuedInSessionId":"sess-b"}',
    '{"type":"continued-in","timestamp":"soon","sessionId":"sess-a","continuedInSessionId":"sess-b"}',
  ]);
  assert.equal(parsed.events.length, 0);
  assert.equal(parsed.skippedLines, 3);
});

test("parse: a prompt whose project dir is a removed worktree of a repo takes the repo root, like requests do", () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "meter-hist-")));
  git(repo, "init", "-q");
  const root = mkdtempSync(join(tmpdir(), "meter-hist-root-"));
  writeFileSync(
    join(root, "history.jsonl"),
    `${JSON.stringify({ display: "hi", timestamp: 1790000000000, project: join(repo, ".claude", "worktrees", "w"), sessionId: "s" })}\n`,
  );
  const source = createClaudeCodeSource();
  const parsed = source.parse(source.discover(root)[0] as SourceFile);
  assert.equal(parsed.prompts[0]?.projectRoot, repo);
});

test("parse: a request with two usage iterations sums each field over them", () => {
  const usage = {
    input_tokens: 2,
    cache_creation_input_tokens: 38369,
    cache_read_input_tokens: 0,
    output_tokens: 147,
    cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 38369 },
    iterations: [
      {
        input_tokens: 2,
        output_tokens: 0,
        cache_read_input_tokens: 25552,
        cache_creation_input_tokens: 12818,
        cache_creation: { ephemeral_5m_input_tokens: 12818, ephemeral_1h_input_tokens: 0 },
        type: "message",
      },
      {
        input_tokens: 2,
        output_tokens: 147,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 38369,
        cache_creation: { ephemeral_5m_input_tokens: 38369, ephemeral_1h_input_tokens: 0 },
        type: "message",
      },
    ],
  };
  const parsed = parseLines([
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-10-01T10:00:00.000Z",
      sessionId: "s",
      uuid: "u",
      requestId: "r",
      message: { id: "m", model: "claude-opus-5", usage },
    }),
  ]);
  const request = parsed.requests[0];
  assert.equal(request?.input, 4);
  assert.equal(request?.output, 147);
  assert.equal(request?.cacheRead, 25552);
  assert.equal(request?.cacheW5m, 51187);
  assert.equal(request?.cacheW1h, 0);
});

test("parse: a request with one usage iteration keeps the top-level counts", () => {
  const parsed = parseLines([
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-10-01T10:00:00.000Z",
      sessionId: "s",
      uuid: "u",
      requestId: "r",
      message: {
        id: "m",
        model: "claude-opus-5",
        usage: {
          input_tokens: 5,
          output_tokens: 9,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
          iterations: [{ input_tokens: 5, output_tokens: 9, type: "message" }],
        },
      },
    }),
  ]);
  assert.equal(parsed.requests[0]?.input, 5);
  assert.equal(parsed.requests[0]?.output, 9);
});

test("parse: an iteration with a count that is not a safe non-negative integer skips and counts the record", () => {
  const parsed = parseLines([
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-10-01T10:00:00.000Z",
      sessionId: "s",
      uuid: "u",
      requestId: "r",
      message: {
        id: "m",
        model: "claude-opus-5",
        usage: {
          iterations: [
            { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
            {
              input_tokens: -1,
              output_tokens: 1,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            },
          ],
        },
      },
    }),
  ]);
  assert.equal(parsed.requests.length, 0);
  assert.equal(parsed.skippedLines, 1);
});

function agentRecord(id: string, agentId: string): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: "2026-10-01T10:00:00.000Z",
    sessionId: "s",
    uuid: `u-${id}`,
    requestId: `r-${id}`,
    agentId,
    isSidechain: true,
    message: {
      id: `m-${id}`,
      model: "claude-opus-5",
      usage: {
        input_tokens: 1,
        output_tokens: 1,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
  });
}

const FORK_REF = JSON.stringify({
  type: "fork-context-ref",
  agentId: "af",
  parentSessionId: "s",
  parentLastUuid: "parent-uuid",
  contextLength: 3,
});

test("parse: a fork file's inherited request, the assistant record before its first user record, carries no agent id", () => {
  const parsed = parseLines([
    FORK_REF,
    agentRecord("inherited", "af"),
    '{"type":"user","timestamp":"2026-10-01T10:00:01.000Z","sessionId":"s","uuid":"uu"}',
    agentRecord("own", "af"),
  ]);
  const byId = (id: string) => parsed.requests.find((request) => request.messageId === id);
  assert.equal(byId("m-inherited")?.agentId ?? null, null);
  assert.equal(byId("m-own")?.agentId, "af");
});

test("parse: without a fork-context-ref the first assistant record keeps its agent id", () => {
  const parsed = parseLines([agentRecord("first", "af")]);
  assert.equal(parsed.requests[0]?.agentId, "af");
});

test("parse: a prompt whose project is a vanished checkout inside another repo's directory takes the slug of that path", () => {
  const outer = realpathSync(mkdtempSync(join(tmpdir(), "meter-outer-")));
  git(outer, "init", "-q");
  const gone = join(outer, "inner-v7");
  const root = mkdtempSync(join(tmpdir(), "meter-hist-root-"));
  writeFileSync(
    join(root, "history.jsonl"),
    `${JSON.stringify({ display: "hi", timestamp: 1790000000000, project: gone, sessionId: "s" })}\n`,
  );
  const source = createClaudeCodeSource();
  const parsed = source.parse(source.discover(root)[0] as SourceFile);
  assert.equal(parsed.prompts[0]?.projectRoot, gone.replace(/[^A-Za-z0-9]/g, "-"));
});
