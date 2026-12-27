import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { createClaudeCodeSource } from "../../src/sources/claude-code/index.js";

// A project folder of Claude Code that was moved to another disk and linked back is read like one that was not.

/** A temp `~/.claude` with an empty `projects/`, and a folder outside it. */
function places(): { root: string; projects: string; outside: string } {
  const top = mkdtempSync(join(tmpdir(), "meter-links-"));
  const root = join(top, ".claude");
  mkdirSync(join(root, "projects"), { recursive: true });
  mkdirSync(join(top, "disk"));
  return { root, projects: join(root, "projects"), outside: join(top, "disk") };
}

function chat(dir: string, name: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), "");
}

const found = (root: string): string[] =>
  createClaudeCodeSource()
    .discover(root)
    .map((file) => relative(join(root, "projects"), file.path));

test("a project folder that is a link to a folder elsewhere is read, its subagents too", () => {
  const { root, projects, outside } = places();
  chat(join(outside, "alpha"), "s1.jsonl");
  chat(join(outside, "alpha", "s1", "subagents"), "a.jsonl");
  symlinkSync(join(outside, "alpha"), join(projects, "-work-alpha"));
  assert.deepEqual(found(root), ["-work-alpha/s1.jsonl", "-work-alpha/s1/subagents/a.jsonl"]);
});

test("a linked project without a folder of its own is named after the link", () => {
  const { root, projects, outside } = places();
  chat(join(outside, "alpha"), "s1.jsonl");
  writeFileSync(
    join(outside, "alpha", "s1.jsonl"),
    '{"type":"assistant","timestamp":"2026-10-01T10:00:00.000Z","sessionId":"s1","uuid":"u1","requestId":"r1","message":{"id":"m1","model":"claude-opus-5","usage":{"input_tokens":1,"output_tokens":1,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}\n',
  );
  symlinkSync(join(outside, "alpha"), join(projects, "-work-alpha"));
  const source = createClaudeCodeSource();
  const [file] = source.discover(root);
  assert.ok(file);
  assert.equal(source.parse(file).requests[0]?.projectRoot, "-work-alpha");
});

test("a link to a project folder that is there already is not read twice, whichever name comes first", () => {
  const { root, projects } = places();
  chat(join(projects, "-work-beta"), "s1.jsonl");
  symlinkSync(join(projects, "-work-beta"), join(projects, "-a-link"));
  symlinkSync(join(projects, "-work-beta"), join(projects, "-z-link"));
  assert.deepEqual(found(root), ["-work-beta/s1.jsonl"]);
});

test("a link inside a project to another project leaves that one its own name", () => {
  const { root, projects } = places();
  chat(join(projects, "-a"), "s1.jsonl");
  chat(join(projects, "-b"), "s2.jsonl");
  symlinkSync(join(projects, "-b"), join(projects, "-a", "other"));
  assert.deepEqual(found(root), ["-a/s1.jsonl", "-b/s2.jsonl"]);
});

test("a loop of links ends", () => {
  const { root, projects, outside } = places();
  chat(join(outside, "alpha"), "s1.jsonl");
  symlinkSync(join(outside, "alpha"), join(projects, "-work-alpha"));
  symlinkSync(join(outside, "alpha"), join(outside, "alpha", "again"));
  symlinkSync(projects, join(outside, "alpha", "up"));
  assert.deepEqual(found(root), ["-work-alpha/s1.jsonl"]);
});

test("a link that points nowhere is ignored", () => {
  const { root, projects, outside } = places();
  chat(join(projects, "-work-beta"), "s1.jsonl");
  symlinkSync(join(outside, "gone"), join(projects, "-work-gone"));
  symlinkSync(join(outside, "gone.jsonl"), join(projects, "-work-beta", "s2.jsonl"));
  assert.deepEqual(found(root), ["-work-beta/s1.jsonl"]);
});

test("a chat that is a link to a file is read", () => {
  const { root, projects, outside } = places();
  chat(outside, "s1.jsonl");
  chat(join(projects, "-work-beta"), "s2.jsonl");
  symlinkSync(join(outside, "s1.jsonl"), join(projects, "-work-beta", "s1.jsonl"));
  assert.deepEqual(found(root), ["-work-beta/s1.jsonl", "-work-beta/s2.jsonl"]);
});
