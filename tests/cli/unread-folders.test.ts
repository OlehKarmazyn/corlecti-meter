import assert from "node:assert/strict";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Check } from "../../src/cli/checks.js";
import { type Env, run, tempEnv } from "./rollup-helpers.js";

// A folder of the logs that is there and cannot be listed: its chats are in no total, so the run and `meter doctor` say so.
// Only a folder that is not there is an empty one. chmod 000 in a temp folder, put back in a `finally`.

const LINE =
  '{"type":"assistant","timestamp":"2026-10-09T10:00:00.000Z","sessionId":"ID","uuid":"u-ID","requestId":"r-ID","message":{"id":"m-ID","model":"claude-opus-5-5","usage":{"input_tokens":100,"output_tokens":7,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}\n';

function chat(env: Env, folder: string, id: string): string {
  const dir = join(env.dir, ".claude", "projects", folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.jsonl`), LINE.replaceAll("ID", id));
  return dir;
}

const meter = (env: Env, ...argv: string[]) => run([...argv, "--db", env.db, "--config", env.config], env);

async function checks(env: Env): Promise<Record<string, Check>> {
  const result = await meter(env, "doctor", "--dry-run", "--json");
  assert.equal(result.code, 0, result.err);
  return Object.fromEntries((JSON.parse(result.out) as { checks: Check[] }).checks.map((c) => [c.id, c]));
}

async function closed(dir: string, body: () => Promise<void>): Promise<void> {
  chmodSync(dir, 0o000);
  try {
    await body();
  } finally {
    chmodSync(dir, 0o755);
  }
}

for (const command of ["ingest", "sync"]) {
  test(`meter ${command}: a project folder that cannot be listed is named, and the run exits 1`, async () => {
    const env = tempEnv();
    chat(env, "-work-alpha", "s1");
    const dir = chat(env, "-work-beta", "s2");
    await closed(dir, async () => {
      const result = await meter(env, command);
      assert.equal(result.code, 1);
      assert.match(result.out, /1 files read, requests inserted 1/);
      assert.equal(result.err, `ingest: could not read ${dir}; it will be tried again next run\n`);
      const { logs, reading } = await checks(env);
      assert.deepEqual(
        [logs?.state, logs?.line, logs?.fix],
        [
          "fix",
          "~/.claude/projects/-work-beta cannot be opened, so its chats are in no figure",
          `chmod -R u+rX '${dir}'`,
        ],
      );
      assert.deepEqual(
        [reading?.state, reading?.line],
        ["fix", "1 file or folder could not be opened, so the totals may be low"],
      );
    });
    const again = await meter(env, command);
    assert.equal(again.code, 0, again.err);
    const { logs, reading } = await checks(env);
    assert.deepEqual([logs?.state, reading?.state], ["ok", "ok"]);
  });
}

test("a folder inside a project, and the folder of all projects", async () => {
  const env = tempEnv();
  chat(env, "-work-alpha", "s1");
  const agents = chat(env, "-work-alpha/s1/subagents", "a1");
  await closed(agents, async () => {
    const result = await meter(env, "ingest");
    assert.deepEqual(
      [result.code, result.err],
      [1, `ingest: could not read ${agents}; it will be tried again next run\n`],
    );
  });
  const all = join(env.dir, ".claude", "projects");
  await closed(all, async () => {
    const result = await meter(env, "ingest");
    assert.deepEqual(
      [result.code, result.err],
      [1, `ingest: could not read ${all}; it will be tried again next run\n`],
    );
  });
});

test("a first read of a folder that cannot be listed does not say that there are no logs", async () => {
  const env = tempEnv();
  chat(env, "-work-alpha", "s1");
  const all = join(env.dir, ".claude", "projects");
  await closed(all, async () => {
    const result = await meter(env, "ingest");
    assert.equal(result.code, 1);
    assert.doesNotMatch(result.out + result.err, /No Claude Code logs/);
    assert.doesNotMatch((await meter(env, "query")).err, /No Claude Code logs/);
  });
});

test("control: a link that points nowhere, and a project folder with nothing in it, are no failure", async () => {
  const env = tempEnv();
  chat(env, "-work-alpha", "s1");
  mkdirSync(join(env.dir, ".claude", "projects", "-empty"));
  symlinkSync(join(env.dir, "gone"), join(env.dir, ".claude", "projects", "-gone"));
  const result = await meter(env, "ingest");
  assert.deepEqual([result.code, result.err], [0, ""]);
});

test("a chat that cannot be opened is counted by doctor too", async () => {
  const env = tempEnv();
  chat(env, "-work-alpha", "s1");
  const file = join(chat(env, "-work-alpha", "s2"), "s2.jsonl");
  await closed(file, async () => {
    assert.equal((await meter(env, "ingest")).code, 1);
    assert.equal(
      (await checks(env)).reading?.line,
      "1 file or folder could not be opened, so the totals may be low",
    );
  });
});
