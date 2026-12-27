import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createClaudeCodeSource } from "../../src/sources/claude-code/index.js";
import type { ParsedFile, SourceFile } from "../../src/sources/types.js";

// A log format can change so that nothing in a record says any more that it is an answer. What still tells is the rest of the
// chat: a result of a tool that no answer asked for, or a long talk in which nobody answers. Real logs (10,984 files, 530,822 tool
// results) hold no such result, and never more than 42 records of a talk in a row without an answer.

function parse(records: object[]): ParsedFile {
  const root = mkdtempSync(join(tmpdir(), "meter-answers-"));
  mkdirSync(join(root, "projects", "-slug"), { recursive: true });
  writeFileSync(
    join(root, "projects", "-slug", "s.jsonl"),
    records.map((record) => `${JSON.stringify(record)}\n`).join(""),
  );
  const source = createClaudeCodeSource();
  return source.parse(source.discover(root)[0] as SourceFile);
}

const COMMON = { sessionId: "s", version: "2.9.1", timestamp: "2026-10-01T10:00:00.000Z" };
const USAGE = {
  input_tokens: 1,
  output_tokens: 1,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};

/** An answer that calls one tool. */
const answer = (id: string) => ({
  ...COMMON,
  type: "assistant",
  uuid: `a-${id}`,
  requestId: `r-${id}`,
  message: {
    id: `m-${id}`,
    role: "assistant",
    model: "claude-opus-5",
    usage: USAGE,
    content: [{ type: "tool_use", id: `call-${id}`, name: "Bash", input: {} }],
  },
});

/** The same after the names of its type and of its token counts have changed. */
const renamed = (id: string) => ({
  ...COMMON,
  type: "model_turn",
  uuid: `a-${id}`,
  requestId: `r-${id}`,
  message: {
    id: `m-${id}`,
    role: "assistant",
    model: "claude-opus-5",
    tokens: { in: 1, out: 1 },
    content: [{ type: "tool_use", id: `call-${id}`, name: "Bash", input: {} }],
  },
});

const result = (id: string) => ({
  ...COMMON,
  type: "user",
  uuid: `u-${id}`,
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: `call-${id}`, content: "ok" }] },
});

const prompt = (id: string) => ({
  ...COMMON,
  type: "user",
  uuid: `p-${id}`,
  message: { role: "user", content: "next" },
});

const many = <T>(count: number, make: (id: string) => T | T[]): T[] =>
  Array.from({ length: count }, (_, i) => make(String(i))).flat() as T[];

test("a chat that goes on in a format where no record looks like an answer: said, with the version", () => {
  const parsed = parse([
    ...many(3, (i) => [answer(`old${i}`), result(`old${i}`)]),
    ...many(50, (i) => [renamed(i), result(i)]),
  ]);
  assert.equal(parsed.requests.length, 3);
  assert.deepEqual(parsed.notUnderstood, { records: 50, version: "2.9.1" });
  assert.equal(parsed.skippedLines, 0, "no line was refused");
});

test("five such results are enough, four are not", () => {
  assert.equal(parse(many(5, result)).notUnderstood?.records, 5);
  assert.equal(parse(many(4, result)).notUnderstood, undefined);
});

test("a long talk without tools in which nobody answers: said", () => {
  const parsed = parse(many(100, (i) => [prompt(i), renamed(i)]).map((r) => ({ ...r, version: "2.9.1" })));
  assert.deepEqual(parsed.notUnderstood, { records: 200, version: "2.9.1" });
});

test("records that were refused one by one are not counted twice", () => {
  const halfRenamed = (id: string) => {
    const { usage: _usage, ...message } = answer(id).message;
    return { ...answer(id), type: "model_turn", message: { ...message, usage: USAGE } };
  };
  const parsed = parse(many(8, (i) => [halfRenamed(i), result(i)]));
  assert.deepEqual([parsed.skippedLines, parsed.notUnderstood], [8, { records: 8, version: "2.9.1" }]);
});

test("no alarm: a chat with every answer, also when one answer calls many tools", () => {
  const wide = answer("wide");
  wide.message.content = many(30, (i) => ({ type: "tool_use", id: `call-w${i}`, name: "Bash", input: {} }));
  const parsed = parse([
    wide,
    ...many(30, (i) => result(`w${i}`)),
    ...many(60, (i) => [answer(i), result(i)]),
  ]);
  assert.equal(parsed.notUnderstood, undefined);
});

test("no alarm: only prompts, a session whose every answer is an API error, a quiet file", () => {
  assert.equal(parse(many(40, prompt)).notUnderstood, undefined);
  const error = (id: string) => ({
    ...COMMON,
    type: "assistant",
    uuid: `e-${id}`,
    isApiErrorMessage: true,
    message: { id: `m-${id}`, model: "<synthetic>", content: [] },
  });
  assert.equal(parse(many(300, (i) => [prompt(i), error(i)])).notUnderstood, undefined);
  assert.equal(parse([prompt("1")]).notUnderstood, undefined);
});

test("no alarm: the journal of a workflow and the notes of Claude Code are no talk", () => {
  const journal = many(
    3000,
    (i) =>
      [
        { type: "started", key: i, agentId: `a${i}` },
        { type: "result", key: i, agentId: `a${i}`, result: "done" },
      ] as object[],
  );
  assert.equal(parse(journal).notUnderstood, undefined);
  const notes = many(3000, () => ({ type: "mode", mode: "normal", sessionId: "s" }));
  assert.equal(parse(notes).notUnderstood, undefined);
});
