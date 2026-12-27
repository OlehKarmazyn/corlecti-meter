import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  deleteKey,
  type Exec,
  KEYCHAIN_SERVICE,
  KeyError,
  readKey,
  STORE_KEY_COMMAND,
  storeKeyCommand,
} from "../../src/secrets/index.js";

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

test("secrets: the environment key beats the Keychain and the Keychain is not asked", async () => {
  const { exec, calls } = recordingExec({ stdout: "mmap_test_keychain\n" });
  const key = await readKey({ env: { CORLECTI_MAP_KEY: "mmap_test_fake" }, account: "default", exec });
  assert.equal(key, "mmap_test_fake");
  assert.equal(calls.length, 0);
});

test("secrets: an empty environment key falls through to the Keychain", async () => {
  const { exec } = recordingExec({ stdout: "mmap_test_keychain\n" });
  const key = await readKey({ env: { CORLECTI_MAP_KEY: "", USER: "you" }, account: "default", exec });
  assert.equal(key, "mmap_test_keychain");
});

test("secrets: the Keychain is read with security find-generic-password, key not in argv", async () => {
  const { exec, calls } = recordingExec({ stdout: "mmap_test_keychain\n" });
  const key = await readKey({ env: { USER: "you" }, account: "default", exec });
  assert.equal(key, "mmap_test_keychain");
  assert.deepEqual(calls, [
    {
      file: "/usr/bin/security",
      args: ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", "you", "-w"],
    },
  ]);
  assert.equal(KEYCHAIN_SERVICE, "corlecti-meter");
  for (const call of calls) assert.ok(!call.args.some((arg) => arg.includes("mmap_test_keychain")));
});

test("secrets: a missing Keychain item is null, not an error", async () => {
  const { exec } = recordingExec(new Error("The specified item could not be found in the keychain."));
  assert.equal(await readKey({ env: { USER: "you" }, account: "default", exec }), null);
});

test("secrets: a missing Keychain item is known by the exit status 44 too", async () => {
  const { exec } = recordingExec(Object.assign(new Error("security exited with an error"), { code: 44 }));
  assert.equal(await readKey({ env: { USER: "you" }, account: "default", exec }), null);
});

test("secrets: a keychain that is not there (exit status 50) is no answer, although its text says could not be found", async () => {
  const noKeychain = Object.assign(new Error("The specified keychain could not be found."), { code: 50 });
  await assert.rejects(
    readKey({ env: { USER: "you" }, account: "default", exec: recordingExec(noKeychain).exec }),
    (error: unknown) => error instanceof KeyError && /account "you" \(exit status 50\)/.test(error.message),
  );
  await assert.rejects(
    deleteKey({ env: { USER: "you" }, account: "default", exec: recordingExec(noKeychain).exec }),
    (error: unknown) => error instanceof KeyError && /account "you" \(exit status 50\)/.test(error.message),
  );
});

test("secrets: a Keychain that does not answer is an error that names the account, not a missing key", async () => {
  const locked = Object.assign(new Error("User interaction is not allowed. mmap_test_printed"), { code: 36 });
  await assert.rejects(
    readKey({ env: { USER: "you" }, account: "public", exec: recordingExec(locked).exec }),
    (error: unknown) =>
      error instanceof KeyError &&
      error.message ===
        'the Keychain did not answer for account "public" (exit status 36), so its key could not be read; unlock the login Keychain and run this again',
  );
  const timedOut = Object.assign(new Error("killed"), { code: null });
  await assert.rejects(
    readKey({ env: { USER: "you" }, account: "default", exec: recordingExec(timedOut).exec }),
    (error: unknown) =>
      error instanceof KeyError &&
      error.message ===
        'the Keychain did not answer for account "you", so its key could not be read; unlock the login Keychain and run this again',
  );
});

test("secrets: a key with characters that are illegal in a header is refused without echoing it", async () => {
  const { exec } = recordingExec({ stdout: "" });
  await assert.rejects(
    readKey({ env: { CORLECTI_MAP_KEY: "mmap_test_fake\nX-Evil: 1" }, account: "default", exec }),
    (error: Error) => {
      assert.ok(error instanceof KeyError);
      assert.ok(!error.message.includes("mmap_test_fake"));
      return true;
    },
  );
});

test("secrets: deleteKey runs security delete-generic-password for the service and reports whether it existed", async () => {
  const found = recordingExec({ stdout: "" });
  assert.equal(await deleteKey({ account: "default", env: { USER: "you" }, exec: found.exec }), true);
  assert.deepEqual(found.calls, [
    {
      file: "/usr/bin/security",
      args: ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", "you"],
    },
  ]);
  const missing = recordingExec(new Error("item could not be found"));
  assert.equal(await deleteKey({ account: "default", env: { USER: "you" }, exec: missing.exec }), false);
});

test("secrets: the owner command updates an existing item (-U) and has -w last so security prompts for the key", () => {
  assert.equal(
    STORE_KEY_COMMAND,
    'security add-generic-password -U -s corlecti-meter -a "$USER" -T /usr/bin/security -w',
  );
});

test("secrets: the module spawns with execFile only, never a shell", () => {
  const source = readFileSync("src/secrets/index.ts", "utf8");
  assert.match(source, /execFile/);
  assert.doesNotMatch(source, /execSync|spawnSync|shell\s*:|\bexec\(/);
});

test("secrets: default reads -a $USER", async () => {
  const { exec, calls } = recordingExec({ stdout: "mmap_test_default\n" });
  const key = await readKey({ env: { USER: "you" }, account: "default", exec });
  assert.equal(key, "mmap_test_default");
  assert.deepEqual(calls[0]?.args, ["find-generic-password", "-s", "corlecti-meter", "-a", "you", "-w"]);
});

test("secrets: another target reads -a <name>", async () => {
  const { exec, calls } = recordingExec({ stdout: "mmap_test_public\n" });
  const key = await readKey({ env: { USER: "you" }, account: "public", exec });
  assert.equal(key, "mmap_test_public");
  assert.deepEqual(calls[0]?.args, ["find-generic-password", "-s", "corlecti-meter", "-a", "public", "-w"]);
});

test("secrets: a target named like the user is refused", async () => {
  const { exec, calls } = recordingExec({ stdout: "mmap_test_default\n" });
  await assert.rejects(
    readKey({ env: { USER: "public" }, account: "public", exec }),
    (error: Error) => error instanceof KeyError && error.message.includes("public"),
  );
  assert.equal(calls.length, 0);
});

test("secrets: CORLECTI_MAP_KEY with two targets is refused and the Keychain is not asked", async () => {
  const { exec, calls } = recordingExec({ stdout: "mmap_test_keychain\n" });
  await assert.rejects(
    readKey({
      env: { CORLECTI_MAP_KEY: "mmap_test_fake", USER: "you" },
      account: "public",
      targetCount: 2,
      exec,
    }),
    (error: Error) =>
      error instanceof KeyError &&
      error.message.includes("CORLECTI_MAP_KEY") &&
      !error.message.includes("mmap_test_fake"),
  );
  assert.equal(calls.length, 0);
  const single = await readKey({
    env: { CORLECTI_MAP_KEY: "mmap_test_fake", USER: "you" },
    account: "default",
    targetCount: 1,
    exec,
  });
  assert.equal(single, "mmap_test_fake");
});

test("secrets: deleteKey passes -a", async () => {
  const { exec, calls } = recordingExec({ stdout: "" });
  assert.equal(await deleteKey({ account: "public", env: { USER: "you" }, exec }), true);
  assert.deepEqual(calls[0]?.args, ["delete-generic-password", "-s", "corlecti-meter", "-a", "public"]);
});

test("secrets: the owner command names the account of the target", () => {
  assert.equal(storeKeyCommand("default"), STORE_KEY_COMMAND);
  assert.equal(
    storeKeyCommand("public"),
    "security add-generic-password -U -s corlecti-meter -a public -T /usr/bin/security -w",
  );
});

test("secrets: no output carries the key", async () => {
  const messages: string[] = [];
  const attempts: (() => Promise<unknown>)[] = [
    () =>
      readKey({
        env: { CORLECTI_MAP_KEY: "mmap_test_fake", USER: "you" },
        account: "public",
        targetCount: 2,
      }),
    () => readKey({ env: { CORLECTI_MAP_KEY: "mmap_test_fake\nX-Evil: 1" }, account: "default" }),
    () =>
      readKey({
        env: { USER: "public" },
        account: "public",
        exec: async () => ({ stdout: "mmap_test_fake\nX-Evil: 1" }),
      }),
    () =>
      readKey({
        env: { USER: "you" },
        account: "public",
        exec: async () => ({ stdout: "mmap_test_fake\nX-Evil: 1" }),
      }),
  ];
  for (const attempt of attempts) {
    await attempt().catch((error: Error) => messages.push(error.message));
  }
  assert.equal(messages.length, 4);
  for (const message of messages) assert.ok(!message.includes("mmap_test_fake"), message);
  assert.ok(!storeKeyCommand("public").includes("mmap_"));
});
