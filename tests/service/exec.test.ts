import assert from "node:assert/strict";
import { test } from "node:test";
import { realExec } from "../../src/service/exec.js";

// The real runner, tried on `/bin/sh` only (never `launchctl` or `security`): what matters here is that the exit status of a
// failed program reaches the caller, because `deleteKey` reads status 44 as "no such item".

test("the real runner returns what the program printed", async () => {
  assert.deepEqual(await realExec("/bin/sh", ["-c", "printf hello"]), { stdout: "hello" });
});

test("the real runner rejects with the exit status of the program and a short note of what it said", async () => {
  await assert.rejects(
    realExec("/bin/sh", ["-c", "echo oops >&2; exit 44"]),
    (error: unknown) =>
      error instanceof Error &&
      (error as { code?: unknown }).code === 44 &&
      /failed: oops/.test(error.message),
  );
});
