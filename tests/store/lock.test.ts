import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LockHeldError, lockState, withLock } from "../../src/store/lock.js";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "meter-lock-"));
}

test("withLock runs fn, returns its value and removes the lock file", async () => {
  const dir = tempDir();
  const value = await withLock(
    "ingest",
    () => {
      assert.equal(existsSync(join(dir, "ingest.lock")), true);
      return 42;
    },
    { dir },
  );
  assert.equal(value, 42);
  assert.equal(existsSync(join(dir, "ingest.lock")), false);
});

test("withLock removes the lock file when fn throws", async () => {
  const dir = tempDir();
  await assert.rejects(
    withLock(
      "ingest",
      () => {
        throw new Error("boom");
      },
      { dir },
    ),
    /boom/,
  );
  assert.equal(existsSync(join(dir, "ingest.lock")), false);
});

test("held lock (live PID) throws LockHeldError and is left in place", async () => {
  const dir = tempDir();
  writeFileSync(join(dir, "ingest.lock"), String(process.pid));
  let ran = false;
  await assert.rejects(
    withLock(
      "ingest",
      () => {
        ran = true;
      },
      { dir },
    ),
    LockHeldError,
  );
  assert.equal(ran, false);
  assert.equal(existsSync(join(dir, "ingest.lock")), true);
  assert.equal(lockState(dir, "ingest"), "held");
});

test("stale lock (PID of a reaped child) is taken over", async () => {
  const dir = tempDir();
  const child = spawnSync(process.execPath, ["-e", "0"]);
  writeFileSync(join(dir, "ingest.lock"), String(child.pid));
  assert.equal(lockState(dir, "ingest"), "free");
  const value = await withLock("ingest", () => "ok", { dir });
  assert.equal(value, "ok");
  assert.equal(existsSync(join(dir, "ingest.lock")), false);
});

test("an empty lock file is stale and is taken over", async () => {
  const dir = tempDir();
  writeFileSync(join(dir, "ingest.lock"), "");
  const value = await withLock("ingest", () => "ok", { dir });
  assert.equal(value, "ok");
});

test("an unparsable lock file is stale and is taken over", async () => {
  const dir = tempDir();
  writeFileSync(join(dir, "ingest.lock"), "not-a-pid");
  const value = await withLock("ingest", () => "ok", { dir });
  assert.equal(value, "ok");
});

test("lockState is free when there is no lock file", () => {
  assert.equal(lockState(tempDir(), "ingest"), "free");
});

test("a second withLock inside the first throws LockHeldError", async () => {
  const dir = tempDir();
  await withLock(
    "ingest",
    async () => {
      await assert.rejects(
        withLock("ingest", () => 1, { dir }),
        LockHeldError,
      );
    },
    { dir },
  );
});

test("withLock creates a missing lock directory", async () => {
  const dir = join(tempDir(), "not", "yet", "there");
  const value = await withLock("ingest", () => "ok", { dir });
  assert.equal(value, "ok");
  assert.equal(existsSync(join(dir, "ingest.lock")), false);
});

test("concurrent processes against a stale lock never hold it at the same time", async () => {
  const lockModule = new URL("../../src/store/lock.js", import.meta.url).href;
  // Each child walks the rounds in lockstep (busy-wait until the round's start time), so that all of them
  // meet the same stale lock in the same millisecond, round after round.
  const childSource = `
    const { withLock } = await import(process.env.LOCK_MODULE);
    const roundDirs = JSON.parse(process.env.ROUND_DIRS);
    for (let round = 0; round < roundDirs.length; round++) {
      while (Date.now() < Number(process.env.GO) + round * 100) {}
      try {
        await withLock("meter", async () => {
          const start = Date.now();
          while (Date.now() < start + 30) {}
          console.log(JSON.stringify({ round, start, end: Date.now() }));
        }, { dir: roundDirs[round] });
      } catch (error) {
        console.log(JSON.stringify({ round, refused: error.name }));
      }
    }
  `;
  const stalePid = spawnSync(process.execPath, ["-e", "0"]).pid;
  const roundDirs: string[] = [];
  for (let round = 0; round < 25; round++) {
    const dir = tempDir();
    writeFileSync(join(dir, "meter.lock"), String(stalePid));
    roundDirs.push(dir);
  }
  const go = Date.now() + 800;
  const outputs: Promise<string>[] = [];
  for (let child = 0; child < 8; child++) {
    const proc = spawn(process.execPath, ["--input-type=module", "-e", childSource], {
      env: { ...process.env, LOCK_MODULE: lockModule, ROUND_DIRS: JSON.stringify(roundDirs), GO: String(go) },
    });
    let stdout = "";
    proc.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    outputs.push(new Promise((resolve) => proc.on("close", () => resolve(stdout))));
  }
  const entries = (await Promise.all(outputs))
    .flatMap((text) => text.trim().split("\n"))
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  for (let round = 0; round < roundDirs.length; round++) {
    const runs = entries
      .filter((entry) => entry.round === round && entry.refused === undefined)
      .sort((a, b) => a.start - b.start);
    assert.ok(runs.length >= 1, `round ${round}: someone must win the stale lock`);
    for (let i = 1; i < runs.length; i++) {
      assert.ok(
        runs[i].start >= runs[i - 1].end,
        `round ${round}: overlapping holders ${JSON.stringify(runs)}`,
      );
    }
  }
});

test("a lock written by a previous boot is stale even when its PID is alive", async () => {
  const dir = tempDir();
  writeFileSync(join(dir, "ingest.lock"), `${process.pid} 1000`);
  assert.equal(lockState(dir, "ingest"), "free");
  const value = await withLock("ingest", () => "ok", { dir });
  assert.equal(value, "ok");
});

test("a lock written by this boot with a live PID is held", async () => {
  const dir = tempDir();
  let content = "";
  await withLock(
    "ingest",
    () => {
      content = readFileSync(join(dir, "ingest.lock"), "utf8");
    },
    { dir },
  );
  assert.match(content, /^\d+ \d+$/);
  writeFileSync(join(dir, "ingest.lock"), content);
  assert.equal(lockState(dir, "ingest"), "held");
  await assert.rejects(
    withLock("ingest", () => 1, { dir }),
    LockHeldError,
  );
});

test("a dead takeover guard from a previous boot with a live PID does not block a takeover", async () => {
  const dir = tempDir();
  const stalePid = spawnSync(process.execPath, ["-e", "0"]).pid;
  writeFileSync(join(dir, "ingest.lock"), String(stalePid));
  writeFileSync(join(dir, "ingest.lock.takeover"), `${process.pid} 1000`);
  const value = await withLock("ingest", () => "ok", { dir });
  assert.equal(value, "ok");
});
