import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CLAUDE_CODE_SERVICE,
  ClaudeCodeTokenError,
  type Exec,
  readClaudeCodeToken,
} from "../../src/secrets/index.js";

// The Claude Code sign-in is read, never written: the only program spawned is `security find-generic-password`, and the
// token never appears in an error. The token here is a fake (`cc_test_fake_token`).

function recordingExec(result: { stdout: string } | Error): {
  exec: Exec;
  calls: { file: string; args: string[] }[];
} {
  const calls: { file: string; args: string[] }[] = [];
  const exec: Exec = async (file, args) => {
    calls.push({ file, args });
    if (result instanceof Error) throw result;
    return result;
  };
  return { exec, calls };
}

const NOW = Date.parse("2026-12-01T12:00:00.000Z");

test("claude code token: read with find-generic-password -s 'Claude Code-credentials' -a <user> -w, and nothing else", async () => {
  const { exec, calls } = recordingExec({
    stdout:
      '{"claudeAiOauth":{"accessToken":"cc_test_fake_token","refreshToken":"cc_test_fake_refresh","expiresAt":1796212800000}}\n',
  });
  const read = await readClaudeCodeToken({ env: { USER: "alice" }, exec, now: NOW });
  assert.deepEqual(read, { state: "ok", token: "cc_test_fake_token" });
  assert.equal(CLAUDE_CODE_SERVICE, "Claude Code-credentials");
  assert.deepEqual(calls, [
    {
      file: "/usr/bin/security",
      args: ["find-generic-password", "-s", "Claude Code-credentials", "-a", "alice", "-w"],
    },
  ]);
});

test("claude code token: an expiresAt in the past is the state expired, and the token is not returned", async () => {
  const { exec } = recordingExec({
    stdout: '{"claudeAiOauth":{"accessToken":"cc_test_fake_token","expiresAt":1764590400000}}',
  });
  const read = await readClaudeCodeToken({ env: { USER: "alice" }, exec, now: NOW });
  assert.deepEqual(read, { state: "expired" });
});

test("claude code token: no expiresAt is not a reason to skip (the endpoint answers 401 if it is stale)", async () => {
  const { exec } = recordingExec({ stdout: '{"claudeAiOauth":{"accessToken":"cc_test_fake_token"}}' });
  const read = await readClaudeCodeToken({ env: { USER: "alice" }, exec, now: NOW });
  assert.deepEqual(read, { state: "ok", token: "cc_test_fake_token" });
});

test("claude code token: a missing item is a ClaudeCodeTokenError that says so", async () => {
  const { exec } = recordingExec(
    Object.assign(new Error("The specified item could not be found in the keychain."), { code: 44 }),
  );
  await assert.rejects(
    readClaudeCodeToken({ env: { USER: "alice" }, exec, now: NOW }),
    (error: unknown) =>
      error instanceof ClaudeCodeTokenError && error.message === "no Claude Code sign-in in the Keychain",
  );
});

test("claude code token: any other failure of security is 'Keychain refused'", async () => {
  const { exec } = recordingExec(
    Object.assign(new Error("/usr/bin/security exited with an error"), { code: 51 }),
  );
  await assert.rejects(
    readClaudeCodeToken({ env: { USER: "alice" }, exec, now: NOW }),
    (error: unknown) => error instanceof ClaudeCodeTokenError && error.message === "Keychain refused",
  );
});

test("claude code token: an item that is not the expected JSON is refused without echoing what it held", async () => {
  for (const stdout of [
    "cc_test_fake_token",
    '{"claudeAiOauth":{}}',
    '{"other":{"accessToken":"cc_test_fake_token"}}',
    '{"claudeAiOauth":{"accessToken":"cc_test fake\\ntoken"}}',
    '{"claudeAiOauth":{"accessToken":"cc_test_fake_token","expiresAt":"soon"}}',
  ]) {
    const { exec } = recordingExec({ stdout });
    await assert.rejects(
      readClaudeCodeToken({ env: { USER: "alice" }, exec, now: NOW }),
      (error: unknown) =>
        error instanceof ClaudeCodeTokenError &&
        error.message === "the Claude Code sign-in is not in the expected form" &&
        !error.message.includes("cc_test"),
      stdout,
    );
  }
});
