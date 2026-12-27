import assert from "node:assert/strict";
import fs, {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { raiseKeepChats, readKeepChats } from "../../src/service/keep-chats.js";

// `cleanupPeriodDays` of Claude Code's user settings: read for `doctor` and `setup`, written only upwards and only by `setup`.

/** A temp HOME with `.claude/settings.json` holding `settings` (null: no file) and no managed settings. */
function machine(settings: string | null) {
  const home = mkdtempSync(join(tmpdir(), "meter-keep-chats-"));
  mkdirSync(join(home, ".claude"));
  const path = join(home, ".claude", "settings.json");
  if (settings !== null) writeFileSync(path, settings);
  return { home, path, env: { HOME: home }, managed: join(home, "managed-settings.json") };
}

test("no value in the file: 30 days, the default of Claude Code", () => {
  const m = machine('{"model":"opus"}');
  const read = readKeepChats(m.env, m.managed);
  assert.equal(read.days, 30);
  assert.equal(read.set, false);
  assert.equal(read.refusal, null);
});

test("a value in the file is the time; CLAUDE_CONFIG_DIR moves the file", () => {
  const m = machine('{"cleanupPeriodDays":45}');
  assert.equal(readKeepChats(m.env, m.managed).days, 45);
  const dir = join(m.home, "elsewhere");
  mkdirSync(dir);
  writeFileSync(join(dir, "settings.json"), '{"cleanupPeriodDays":200}');
  const moved = readKeepChats({ ...m.env, CLAUDE_CONFIG_DIR: dir }, m.managed);
  assert.equal(moved.days, 200);
  assert.equal(moved.path, join(dir, "settings.json"));
});

test("a value Claude Code does not take (0, a fraction, a word) is not a time", () => {
  for (const value of ["0", "1.5", '"90"', "-3"]) {
    const m = machine(`{"cleanupPeriodDays":${value}}`);
    assert.equal(readKeepChats(m.env, m.managed).days, null, value);
  }
});

test("the managed settings file overrides the user's", () => {
  const m = machine('{"cleanupPeriodDays":365}');
  writeFileSync(m.managed, '{"cleanupPeriodDays":7}');
  const read = readKeepChats(m.env, m.managed);
  assert.equal(read.days, 7);
  assert.equal(read.managed, true);
});

test("a managed settings file without the key changes nothing", () => {
  const m = machine('{"cleanupPeriodDays":365}');
  writeFileSync(m.managed, '{"model":"opus"}');
  const read = readKeepChats(m.env, m.managed);
  assert.equal(read.days, 365);
  assert.equal(read.managed, false);
});

test("raising the time keeps every other byte, the mode and a copy of the file", () => {
  const before = '{\n\t"model": "opus",\n\t"permissions": {"allow": ["Bash(ls:*)"]}\n}\n';
  const m = machine(before);
  chmodSync(m.path, 0o640);
  raiseKeepChats(m.env, 90, { backup: true });
  assert.equal(
    readFileSync(m.path, "utf8"),
    '{\n\t"model": "opus",\n\t"permissions": {"allow": ["Bash(ls:*)"]},\n\t"cleanupPeriodDays": 90\n}\n',
  );
  assert.equal(statSync(m.path).mode & 0o777, 0o640);
  assert.equal(readFileSync(`${m.path}.meter-backup`, "utf8"), before);
});

test("no settings file: one is made with the one key, private", () => {
  const m = machine(null);
  raiseKeepChats(m.env, 90, { backup: true });
  assert.equal(readFileSync(m.path, "utf8"), '{\n  "cleanupPeriodDays": 90\n}\n');
  assert.equal(statSync(m.path).mode & 0o777, 0o600);
  assert.equal(existsSync(`${m.path}.meter-backup`), false);
});

test("the time is never lowered: a shorter one deletes chats", () => {
  const m = machine('{"cleanupPeriodDays":365}');
  assert.throws(() => raiseKeepChats(m.env, 90, { backup: true }), /never shortens/);
  assert.equal(readFileSync(m.path, "utf8"), '{"cleanupPeriodDays":365}');
});

test("the default is not lowered either", () => {
  const m = machine("{}");
  assert.throws(() => raiseKeepChats(m.env, 7, { backup: true }), /never shortens/);
  assert.equal(readFileSync(m.path, "utf8"), "{}");
});

test("a linked file is refused, and what it points at stays as it was", () => {
  const m = machine(null);
  const real = join(m.home, "shared.json");
  writeFileSync(real, '{"model":"opus"}');
  symlinkSync(real, m.path);
  assert.match(readKeepChats(m.env, m.managed).refusal ?? "", /symbolic link/);
  assert.throws(() => raiseKeepChats(m.env, 90, { backup: true }), /symbolic link/);
  assert.equal(readFileSync(real, "utf8"), '{"model":"opus"}');
});

test("a file in a git work tree is refused", () => {
  const m = machine("{}");
  mkdirSync(join(m.home, ".claude", ".git"));
  assert.match(readKeepChats(m.env, m.managed).refusal ?? "", /git work tree/);
  assert.throws(() => raiseKeepChats(m.env, 90, { backup: true }), /git work tree/);
});

test("a file that is not JSON, or no ~/.claude, is said and refused", () => {
  const broken = machine("{ // a comment\n}");
  assert.match(readKeepChats(broken.env, broken.managed).refusal ?? "", /not valid JSON/);
  assert.equal(readKeepChats(broken.env, broken.managed).readable, false);
  const none = mkdtempSync(join(tmpdir(), "meter-keep-chats-"));
  assert.match(readKeepChats({ HOME: none }, "/no/such/file").refusal ?? "", /Claude Code has not run/);
});

test("the new copy of a private settings.json is private from its first byte, not after a second step", (t) => {
  const m = machine('{"model":"opus"}');
  chmodSync(m.path, 0o600);
  const modes: number[] = [];
  const write = fs.writeFileSync;
  t.mock.method(fs, "writeFileSync", (...args: Parameters<typeof write>) => {
    write(...args);
    modes.push(statSync(String(args[0])).mode & 0o777);
  });
  syncBuiltinESMExports();
  try {
    raiseKeepChats(m.env, 90, { backup: true });
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.deepEqual(modes, [0o600]);
});
