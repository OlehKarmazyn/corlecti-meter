import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The compiled entry `dist/hook.js`, run as Claude Code runs it: a process, stdin piped in, a temp HOME. No input here
// reaches a program of this Mac or a notification.

const ENTRY = fileURLToPath(new URL("../../../../dist/hook.js", import.meta.url));

function machine(config?: string): { home: string; log(): string } {
  const home = mkdtempSync(join(tmpdir(), "meter-hook-entry-"));
  if (config !== undefined) {
    mkdirSync(join(home, ".config", "corlecti-meter"), { recursive: true });
    writeFileSync(join(home, ".config", "corlecti-meter", "config.json"), config);
  }
  const path = join(home, "Library", "Logs", "corlecti-meter", "sync.err.log");
  return { home, log: () => (existsSync(path) ? readFileSync(path, "utf8") : "") };
}

function run(home: string, input: string, args: string[] = []) {
  const ran = spawnSync(process.execPath, [ENTRY, ...args], { input, env: { HOME: home } });
  return { status: ran.status, printed: ran.stdout.toString() + ran.stderr.toString() };
}

const ON = JSON.stringify({ notify: { sessionDone: true, sessionAsks: true } });
const STOP = '{"hook_event_name":"Stop","session_id":"s1"}';
const QUIET = { status: 0, printed: "" };

test("broken input: exit 0, nothing printed, one line in the log that repeats none of it", () => {
  const m = machine(ON);
  for (const input of ["SECRET {", "", "[1]"]) assert.deepEqual(run(m.home, input), QUIET, input);
  assert.equal(m.log(), "hook: the input of Claude Code could not be read\n".repeat(3));
});

test("a config that cannot be read, and one with a wrong value: silence and one line of the log", () => {
  for (const config of ["SECRET {", '{"notify":{"sessionDone":true,"asleepMinutes":1}}']) {
    const m = machine(config);
    assert.deepEqual(run(m.home, STOP), QUIET);
    assert.match(m.log(), /^hook: the config could not be read\n$/, config);
  }
});

test("a config named with --config that is not there is a line of the log; no config at all is not", () => {
  const m = machine();
  assert.deepEqual(run(m.home, STOP), QUIET);
  assert.equal(m.log(), "");
  assert.deepEqual(run(m.home, STOP, ["--config", join(m.home, "gone.json")]), QUIET);
  assert.equal(m.log(), "hook: the config could not be read\n");
});

test("a sub-agent, a switch that is off and a kind of no use end quietly", () => {
  const m = machine(ON);
  for (const input of [
    '{"hook_event_name":"Stop","session_id":"s1","agent_id":"a1"}',
    '{"hook_event_name":"Notification","session_id":"s1","notification_type":"idle_prompt"}',
  ]) {
    assert.deepEqual(run(m.home, input), QUIET, input);
  }
  assert.deepEqual(run(machine("{}").home, STOP), QUIET);
  assert.equal(m.log(), "");
});

test("past the switch the rest of the program loads without a word of its own", () => {
  // the source off: the run ends there, before any program of this Mac
  const m = machine(
    JSON.stringify({ notify: { sessionDone: true }, sources: { claudeCode: { enabled: false } } }),
  );
  assert.deepEqual(run(m.home, STOP), QUIET);
  assert.equal(m.log(), "");
});

/** The module specifiers a compiled ES module imports, static and dynamic. */
function importsOf(file: string): [string, boolean][] {
  const source = readFileSync(file, "utf8");
  const found: [string, boolean][] = [];
  for (const match of source.matchAll(/(?:^|\n)\s*(?:import|export)\s[^;'"]*?from\s*["']([^"']+)["']/g))
    found.push([match[1] as string, false]);
  for (const match of source.matchAll(/(?:^|\n)\s*import\s*["']([^"']+)["']/g))
    found.push([match[1] as string, false]);
  for (const match of source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g))
    found.push([match[1] as string, true]);
  return found;
}

test("what is loaded before a run is told to be silent is node:fs, node:path and the gate", () => {
  const files = new Set<string>();
  const statics = new Set<string>();
  const dynamics = new Set<string>();
  const walk = (file: string): void => {
    if (files.has(file)) return;
    files.add(file);
    for (const [specifier, dynamic] of importsOf(file)) {
      if (dynamic) dynamics.add(specifier);
      else if (specifier.startsWith(".")) walk(join(dirname(file), specifier));
      else statics.add(specifier);
    }
  };
  walk(ENTRY);
  assert.deepEqual([...statics].sort(), ["node:fs", "node:path"]);
  assert.deepEqual([...files].map((file) => relative(dirname(ENTRY), file)).sort(), [
    "hook.js",
    "hook/gate.js",
  ]);
  assert.deepEqual([...dynamics], ["./hook/run.js"]);
});
