import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// The README tells the owner to run `node dist/cli.js ...` without `--disable-warning=ExperimentalWarning`. The compiled
// entry silences the one warning of `node:sqlite` itself; every other warning still prints. The children below get no
// node flags, a temp HOME and a temp lock directory.

const cli = join(process.cwd(), "build/test/src/cli.js");

function runCli(extraNodeArgs: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "meter-warning-"));
  const result = spawnSync(process.execPath, [...extraNodeArgs, cli, "doctor", "--dry-run"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir, METER_LOCK_DIR: dir },
  });
  return { dir, result };
}

// A newer Node calls SQLite stable and prints nothing: then there is nothing to filter, and no control to run.
test("control: on Node 22 node:sqlite itself prints the ExperimentalWarning when nothing filters it", (t) => {
  if (!process.version.startsWith("v22.")) return t.skip("only Node 22 is sure to print it");
  const child = spawnSync(process.execPath, ["-e", "import('node:sqlite')"], { encoding: "utf8" });
  assert.match(child.stderr, /ExperimentalWarning: SQLite is an experimental feature/);
});

test("the compiled CLI run without node flags prints no ExperimentalWarning", () => {
  const { result } = runCli([]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.length > 0);
  assert.ok(!result.stderr.includes("ExperimentalWarning"), result.stderr);
});

test("a different warning of the same process still prints", () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-warning-preload-"));
  const preload = join(dir, "emit.mjs");
  writeFileSync(
    preload,
    'process.once("beforeExit", () => process.emitWarning("a different warning, still printed"));\n',
  );
  const { result } = runCli(["--import", preload]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Warning: a different warning, still printed/);
  assert.ok(!result.stderr.includes("ExperimentalWarning"), result.stderr);
});

test("another ExperimentalWarning than the sqlite one still prints", () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-warning-preload-"));
  const preload = join(dir, "emit.mjs");
  writeFileSync(
    preload,
    'process.once("beforeExit", () => process.emitWarning("some other feature is experimental", "ExperimentalWarning"));\n',
  );
  const { result } = runCli(["--import", preload]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /ExperimentalWarning: some other feature is experimental/);
  assert.ok(!result.stderr.includes("SQLite"), result.stderr);
});

test("an output that is closed early (meter doctor | true) ends without a stack trace", () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-closed-output-"));
  const child = spawnSync("/bin/sh", ["-c", '"$0" "$1" doctor --dry-run | true', process.execPath, cli], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir, METER_LOCK_DIR: dir },
  });
  assert.equal(child.stderr, "");
});
