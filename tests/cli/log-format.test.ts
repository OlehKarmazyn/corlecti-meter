import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { Check } from "../../src/cli/checks.js";
import { loadProgram } from "../service/plugin-program.js";
import { type Env, run, tempEnv } from "./rollup-helpers.js";

// Claude Code's log format is not documented. What `meter doctor` says after a read that met records it does not know: from
// the log file to the line, through the commands.

const KNOWN =
  '{"type":"assistant","version":"2.1.0","timestamp":"2026-10-09T10:00:00.000Z","sessionId":"s1","uuid":"u1","requestId":"r1","message":{"id":"m1","model":"claude-opus-5-5","usage":{"input_tokens":100,"output_tokens":7,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}\n';
const RENAMED =
  '{"type":"assistant","version":"2.3.0","timestamp":"2026-10-09T11:00:00.000Z","sessionId":"s2","uuid":"u2","requestId":"r2","message":{"id":"m2","model":"claude-opus-5-5","usage":{"inputTokens":100,"outputTokens":7}}}\n';

function chat(env: Env, name: string, text: string): string {
  const path = join(env.dir, ".claude", "projects", "-work-alpha", `${name}.jsonl`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

async function read(env: Env, now: string, command = "ingest"): Promise<void> {
  const result = await run([command, "--db", env.db, "--config", env.config], env, now);
  assert.equal(result.code, 0, result.err);
}

async function reading(env: Env, now: string): Promise<Pick<Check, "state" | "line">> {
  const result = await run(
    ["doctor", "--dry-run", "--json", "--db", env.db, "--config", env.config],
    env,
    now,
  );
  assert.equal(result.code, 0, result.err);
  const found = (JSON.parse(result.out) as { checks: Check[] }).checks.find((item) => item.id === "reading");
  return { state: found?.state ?? "info", line: found?.line ?? "" };
}

test("records of a known format: the reading is fine", async () => {
  const env = tempEnv();
  chat(env, "s1", KNOWN);
  await read(env, "2026-10-09T12:00:00Z");
  assert.deepEqual(await reading(env, "2026-10-09T12:00:00Z"), { state: "ok", line: "last read just now" });
});

for (const command of ["ingest", "sync"]) {
  test(`meter ${command} that meets renamed token fields: doctor says so`, async () => {
    const env = tempEnv();
    chat(env, "s2", RENAMED);
    await read(env, "2026-10-09T12:00:00Z", command);
    assert.deepEqual(await reading(env, "2026-10-09T12:00:00Z"), {
      state: "fix",
      line: "Claude Code 2.3.0 logs only partly read: totals may be low, update Meter (1 record, read just now). If this is the newest version, the one that knows the new log format is on its way",
    });
  });
}

test("a later read that finds nothing new, or only a chat of the known format, does not hide it", async () => {
  const env = tempEnv();
  chat(env, "s2", RENAMED);
  await read(env, "2026-10-09T12:00:00Z");
  await read(env, "2026-10-09T13:00:00Z");
  chat(env, "s1", KNOWN);
  await read(env, "2026-10-09T14:00:00Z");
  const said = await reading(env, "2026-10-09T14:00:00Z");
  assert.equal(said.state, "fix");
  assert.match(said.line, /^Claude Code 2\.3\.0 logs only partly read: .* \(1 record, read 2 hours ago\)/);
});

test("a chat that goes on in the new format renews it with the newest count", async () => {
  const env = tempEnv();
  const path = chat(env, "s2", RENAMED);
  await read(env, "2026-10-09T12:00:00Z");
  appendFileSync(path, RENAMED.replace("2.3.0", "2.4.0"));
  await read(env, "2026-10-09T15:00:00Z");
  assert.match(
    (await reading(env, "2026-10-09T15:00:00Z")).line,
    /^Claude Code 2\.4\.0 logs only partly read: .* \(2 records, read just now\)/,
  );
});

test("eight days after the last such record it is not said any more", async () => {
  const env = tempEnv();
  chat(env, "s2", RENAMED);
  await read(env, "2026-10-09T12:00:00Z");
  await read(env, "2026-10-17T13:00:00Z");
  assert.deepEqual(await reading(env, "2026-10-17T13:00:00Z"), { state: "ok", line: "last read just now" });
});

test("a dry run keeps nothing, and ingest --json has no new field", async () => {
  const env = tempEnv();
  chat(env, "s1", KNOWN);
  await read(env, "2026-10-09T12:00:00Z");
  chat(env, "s2", RENAMED);
  const dry = await run(["ingest", "--dry-run", "--json", "--db", env.db, "--config", env.config], env);
  assert.deepEqual(Object.keys(JSON.parse(dry.out) as object), [
    "durationMs",
    "files",
    "inserted",
    "skippedLines",
    "updated",
  ]);
  assert.equal((await reading(env, "2026-10-09T12:00:00Z")).state, "ok");
});

/** The menu bar's lines for a `status.json`, as the plugin's own program builds them. */
function menuOf(status: string, now: string): string[] {
  const argv = [status, now, "501", "com.corlecti.meter", "10800", "1", "1", "/x/log"];
  return loadProgram().run(argv).split("\n");
}

test("status.json, the menu and doctor say it in the same words, for the same seven days", async () => {
  const env = tempEnv();
  chat(env, "s2", RENAMED);
  await read(env, "2026-10-09T12:00:00Z");
  const said = "Claude Code 2.3.0 logs only partly read: totals may be low, update Meter";
  const at = async (now: string) => {
    const { out } = await run(["status", "--dry-run", "--db", env.db, "--config", env.config], env, now);
    return { warnings: (JSON.parse(out) as { warnings: string[] }).warnings, menu: menuOf(out, now) };
  };
  const day2 = await at("2026-10-11T12:00:00Z");
  assert.deepEqual(day2.warnings, [said]);
  assert.deepEqual(
    day2.menu.filter((line) => line.includes("partly read")),
    [`${said} | color=#C0473D,#E08C82`],
  );
  assert.ok((await reading(env, "2026-10-11T12:00:00Z")).line.startsWith(said));
  const day8 = await at("2026-10-17T13:00:00Z");
  assert.deepEqual(day8.warnings, []);
  assert.equal(
    day8.menu.some((line) => line.includes("partly read")),
    false,
  );
});

test("control: with logs that are understood neither status.json nor the menu has a line", async () => {
  const env = tempEnv();
  chat(env, "s1", KNOWN);
  await read(env, "2026-10-09T12:00:00Z");
  const now = "2026-10-09T12:00:00Z";
  const { out } = await run(["status", "--dry-run", "--db", env.db, "--config", env.config], env, now);
  assert.deepEqual((JSON.parse(out) as { warnings: string[] }).warnings, []);
  assert.equal(
    menuOf(out, now).some((line) => line.includes("partly read")),
    false,
  );
});
