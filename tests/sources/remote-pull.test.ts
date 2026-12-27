import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type PullRunner, pullRemote, remoteRoot, spawnRunner } from "../../src/sources/remote/index.js";

const REMOTE = { label: "workstation", ssh: "alice@workstation", claudeDir: "~/.claude" };

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "meter-remote-pull-"));
}

test("a pull is one rsync call, argv only: the Claude Code folder filtered to projects/ and history.jsonl, ssh in batch mode, never a delete", () => {
  const root = join(tempDir(), "remotes", "workstation");
  const calls: [string, string[]][] = [];
  const runner: PullRunner = (command, args) => {
    calls.push([command, args]);
    return { status: 0 };
  };
  assert.deepEqual(pullRemote(REMOTE, root, runner), { ok: true, links: 0 });
  assert.deepEqual(calls, [
    [
      "rsync",
      [
        "-a",
        "--no-links",
        "-e",
        "ssh -o BatchMode=yes -o ConnectTimeout=10",
        "--timeout=120",
        "--include=/projects/***",
        "--include=/history.jsonl",
        "--exclude=*",
        "alice@workstation:~/.claude/",
        `${root}/`,
      ],
    ],
  ]);
  assert.equal(existsSync(root), true);
});

test("ssh exit 255 is reported as ssh failed", () => {
  const runner: PullRunner = () => ({ status: 255 });
  assert.deepEqual(pullRemote(REMOTE, join(tempDir(), "r"), runner), { ok: false, reason: "ssh failed" });
});

test("a run killed at the time limit is reported as timed out", () => {
  const runner: PullRunner = () => ({
    status: null,
    error: Object.assign(new Error("spawnSync rsync ETIMEDOUT"), { code: "ETIMEDOUT" }),
  });
  assert.deepEqual(pullRemote(REMOTE, join(tempDir(), "r"), runner), { ok: false, reason: "timed out" });
});

test("rsync missing is reported by name", () => {
  const runner: PullRunner = () => ({
    status: null,
    error: Object.assign(new Error("spawnSync rsync ENOENT"), { code: "ENOENT" }),
  });
  assert.deepEqual(pullRemote(REMOTE, join(tempDir(), "r"), runner), {
    ok: false,
    reason: "rsync not found",
  });
});

test("another rsync exit status is reported as its number", () => {
  const runner: PullRunner = () => ({ status: 23 });
  assert.deepEqual(pullRemote(REMOTE, join(tempDir(), "r"), runner), { ok: false, reason: "rsync exit 23" });
});

test("the copy of a remote lives in <support>/remotes/<label>", () => {
  assert.equal(remoteRoot("/var/meter", "workstation"), "/var/meter/remotes/workstation");
});

test("a remote without history.jsonl is pulled by real rsync without an error, and a symbolic link is left out (local folders stand in for the remote)", () => {
  const dir = tempDir();
  const remote = join(dir, "remote-claude");
  mkdirSync(join(remote, "projects", "-home-you-work-app"), { recursive: true });
  writeFileSync(join(remote, "projects", "-home-you-work-app", "r1.jsonl"), "{}\n");
  writeFileSync(join(remote, "settings.json"), "{}\n");
  symlinkSync(join(remote, "settings.json"), join(remote, "projects", "-home-you-work-app", "r2.jsonl"));
  // the real rsync, with the ssh option dropped and the remote host spec replaced by a local path: no network, no ssh
  const local: PullRunner = (command, args, timeoutMs) => {
    const argv = args
      .filter((a, i) => a !== "-e" && args[i - 1] !== "-e")
      .map((a) => (a === "workstation:~/.claude/" ? `${remote}/` : a));
    return spawnRunner(command, argv, timeoutMs);
  };
  const root = join(dir, "copy");
  assert.deepEqual(
    pullRemote({ label: "workstation", ssh: "workstation", claudeDir: "~/.claude" }, root, local),
    { ok: true, links: 1 },
  );
  assert.equal(existsSync(join(root, "projects", "-home-you-work-app", "r1.jsonl")), true);
  assert.deepEqual(readdirSync(join(root, "projects", "-home-you-work-app")), ["r1.jsonl"]);
  assert.equal(existsSync(join(root, "history.jsonl")), false);
  assert.equal(existsSync(join(root, "settings.json")), false);
});

test("a linked project folder of the remote is not copied, and the pull says how many links it left (real rsync, local folders)", () => {
  const dir = tempDir();
  const remote = join(dir, "remote-claude");
  mkdirSync(join(remote, "projects", "-home-you-work-app"), { recursive: true });
  writeFileSync(join(remote, "projects", "-home-you-work-app", "r1.jsonl"), "{}\n");
  mkdirSync(join(dir, "disk", "moved"), { recursive: true });
  writeFileSync(join(dir, "disk", "moved", "r2.jsonl"), "{}\n");
  symlinkSync(join(dir, "disk", "moved"), join(remote, "projects", "-home-you-work-moved"));
  // a link beside projects/ is not asked for, so it is not counted
  symlinkSync(join(dir, "disk"), join(remote, "plugins"));
  const local: PullRunner = (command, args, timeoutMs) => {
    const argv = args
      .filter((a, i) => a !== "-e" && args[i - 1] !== "-e")
      .map((a) => (a === "workstation:~/.claude/" ? `${remote}/` : a));
    return spawnRunner(command, argv, timeoutMs);
  };
  const root = join(dir, "copy");
  assert.deepEqual(
    pullRemote({ label: "workstation", ssh: "workstation", claudeDir: "~/.claude" }, root, local),
    { ok: true, links: 1 },
  );
  assert.deepEqual(readdirSync(join(root, "projects")), ["-home-you-work-app"]);
});
