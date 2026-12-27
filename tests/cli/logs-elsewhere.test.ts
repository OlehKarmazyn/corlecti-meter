import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Check } from "../../src/cli/checks.js";
import { main } from "../../src/cli/index.js";

// Logs that are in another folder than the one Meter reads: Claude Code was told so by CLAUDE_CONFIG_DIR, or `--root` names a
// folder one step too deep. Nothing is read then, and the answer names the folder.

const LINE =
  '{"type":"assistant","timestamp":"2026-10-09T10:00:00.000Z","sessionId":"s1","uuid":"u1","requestId":"r1","message":{"id":"m1","model":"claude-opus-5-5","usage":{"input_tokens":100,"output_tokens":7,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}\n';

function home(): string {
  return mkdtempSync(join(tmpdir(), "meter-elsewhere-"));
}

function logsIn(dir: string): string {
  mkdirSync(join(dir, "projects", "-work-alpha"), { recursive: true });
  writeFileSync(join(dir, "projects", "-work-alpha", "s1.jsonl"), LINE);
  return dir;
}

async function meter(top: string, argv: string[], env: Record<string, string> = {}) {
  let out = "";
  let err = "";
  const code = await main([...argv, "--db", join(top, "m.db")], {
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    env: { HOME: top, METER_LOCK_DIR: top, METER_NOW: "2026-10-09T12:00:00Z", ...env },
  });
  return { code, out, err };
}

async function logsCheck(top: string, env: Record<string, string>): Promise<Check | undefined> {
  const { out } = await meter(top, ["doctor", "--dry-run", "--json"], env);
  return (JSON.parse(out) as { checks: Check[] }).checks.find((check) => check.id === "logs");
}

test("CLAUDE_CONFIG_DIR names another folder: doctor names claudeDir, and its command mends it", async () => {
  const top = home();
  const dir = logsIn(join(top, "it's work", ".claude"));
  const env = { CLAUDE_CONFIG_DIR: dir };
  const found = await logsCheck(top, env);
  assert.equal(found?.state, "fix");
  assert.equal(
    found?.line,
    `Claude Code keeps them in ~/it's work/.claude (CLAUDE_CONFIG_DIR), Meter reads ~/.claude: its config needs "claudeDir": ${JSON.stringify(dir)}`,
  );
  execFileSync("/bin/sh", ["-c", found?.fix ?? "false"], { env: { ...process.env, HOME: top } });
  assert.deepEqual(JSON.parse(readFileSync(join(top, ".config/corlecti-meter/config.json"), "utf8")), {
    claudeDir: dir,
  });
  const after = await logsCheck(top, env);
  assert.deepEqual([after?.state, after?.line], ["ok", "1 chat, the newest used just now"]);
});

test("with a config file already there the command opens it and never writes over it", async () => {
  const top = home();
  const config = join(top, ".config/corlecti-meter/config.json");
  mkdirSync(join(top, ".config/corlecti-meter"), { recursive: true });
  writeFileSync(config, '{"timezone":"UTC"}');
  const dir = logsIn(join(top, "work"));
  assert.equal((await logsCheck(top, { CLAUDE_CONFIG_DIR: dir }))?.fix, `open -e '${config}'`);
});

test("logs in both folders: said, but nothing to fix, as a person may keep two on purpose", async () => {
  const top = home();
  logsIn(join(top, ".claude"));
  const dir = logsIn(join(top, "work"));
  const found = await logsCheck(top, { CLAUDE_CONFIG_DIR: dir });
  assert.equal(found?.state, "info");
  assert.match(
    found?.line ?? "",
    /^1 chat, the newest used .*; those in ~\/work \(CLAUDE_CONFIG_DIR\) are not read: claudeDir in the config names one folder$/,
  );
});

test("CLAUDE_CONFIG_DIR that is the folder Meter reads, or that holds nothing, changes nothing", async () => {
  const top = home();
  const dir = logsIn(join(top, ".claude"));
  mkdirSync(join(top, "empty"));
  for (const value of [dir, `${dir}/`, "", join(top, "empty")]) {
    assert.equal((await logsCheck(top, { CLAUDE_CONFIG_DIR: value }))?.state, "ok", value);
  }
  rmSync(dir, { recursive: true });
  assert.equal((await logsCheck(top, { CLAUDE_CONFIG_DIR: "" }))?.fix, "claude");
});

for (const command of ["ingest", "sync"]) {
  test(`meter ${command} --root one step too deep: names the folder above, exits 2 and makes no store`, async () => {
    const top = home();
    const dir = logsIn(join(top, "work"));
    for (const flags of [[], ["--dry-run"]]) {
      const result = await meter(top, [command, "--root", join(dir, "projects"), ...flags]);
      assert.equal(result.code, 2);
      assert.ok(
        result.err.startsWith(`ingest: no logs in ${dir}/projects. Did you mean --root ${dir}?\n`),
        result.err,
      );
    }
    if (command === "ingest") assert.equal(existsSync(join(top, "m.db")), false);
  });
}

test("--root of a folder that holds no logs says what it has to hold", async () => {
  const top = home();
  mkdirSync(join(top, "other"));
  const result = await meter(top, ["ingest", "--root", join(top, "other")]);
  assert.deepEqual(
    [result.code, result.err],
    [2, `ingest: no logs in ${top}/other: --root takes the folder that holds projects/, like ~/.claude\n`],
  );
});

test("--root of a folder of Claude Code with no chat in it says so, and nothing failed", async () => {
  const top = home();
  mkdirSync(join(top, "work", "projects"), { recursive: true });
  assert.deepEqual(await meter(top, ["ingest", "--root", join(top, "work")]), {
    code: 0,
    out: `No Claude Code logs found at ${top}/work. Use Claude Code once, then run \`meter sync\`.\n`,
    err: "",
  });
});

test("control: --root of the right folder that has nothing new stays a good run", async () => {
  const top = home();
  const dir = logsIn(join(top, "work"));
  assert.equal((await meter(top, ["ingest", "--root", dir])).code, 0);
  const again = await meter(top, ["ingest", "--root", dir]);
  assert.deepEqual([again.code, again.err], [0, ""]);
  assert.match(again.out, /^0 files read/);
});
