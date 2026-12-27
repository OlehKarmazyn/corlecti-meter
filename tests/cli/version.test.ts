import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { nodeProblem } from "../../src/cli/node.js";
import { programVersion } from "../../src/service/version.js";
import { run, tempEnv } from "./rollup-helpers.js";

// `meter --version`, and the entry on a Node that has no `node:sqlite`: one line, never a stack.

const cli = join(process.cwd(), "build/test/src/cli.js");

test("--version and -v print the version of package.json and exit 0", async () => {
  const version = JSON.parse(readFileSync("package.json", "utf8")).version;
  const env = tempEnv();
  assert.deepEqual(await run(["--version"], env), { code: 0, out: `${version}\n`, err: "" });
  assert.deepEqual(await run(["-v"], env), { code: 0, out: `${version}\n`, err: "" });
});

test("the version is the nearest package.json that names one: the installed copy has its own", () => {
  const app = mkdtempSync(join(tmpdir(), "meter-version-"));
  mkdirSync(join(app, "service"));
  writeFileSync(join(app, "package.json"), '{"type":"module","version":"9.8.7"}\n');
  assert.equal(programVersion(join(app, "service")), "9.8.7");
});

test("a copy whose package.json names no version says unknown", () => {
  const app = mkdtempSync(join(tmpdir(), "meter-version-"));
  mkdirSync(join(app, "service"));
  writeFileSync(join(app, "package.json"), '{"type":"module"}\n');
  assert.equal(programVersion(join(app, "service")), "unknown");
});

test("the usage names --help and --version", async () => {
  const result = await run(["--help"], tempEnv());
  assert.match(result.out, /^other flags: --help {2}--version$/m);
});

test("a Node with node:sqlite is no problem: 22.15, 22.20, 23.10, 26.0", () => {
  for (const version of ["22.15.0", "22.20.0", "23.10.0", "26.0.0"]) {
    assert.equal(nodeProblem(version), null, version);
  }
});

test("a Node without it gets one line that names what is needed and what runs", () => {
  assert.equal(
    nodeProblem("20.19.5"),
    "Corlecti Meter needs Node 22.15 or later; this is Node 20.19.5. Install a newer Node, then run the command again.",
  );
  for (const version of ["18.0.0", "22.14.0", "23.9.0"]) assert.notEqual(nodeProblem(version), null, version);
});

test("the entry on an old Node prints that one line and exits 1, with no stack", () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-old-node-"));
  const preload = join(dir, "old.mjs");
  writeFileSync(
    preload,
    'Object.defineProperty(process, "versions", { value: { ...process.versions, node: "20.19.5" } });\n',
  );
  const ran = spawnSync(process.execPath, ["--import", preload, cli, "doctor", "--dry-run"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir, METER_LOCK_DIR: dir },
  });
  assert.equal(ran.status, 1);
  assert.equal(ran.stdout, "");
  assert.equal(
    ran.stderr,
    "Corlecti Meter needs Node 22.15 or later; this is Node 20.19.5. Install a newer Node, then run the command again.\n",
  );
});
