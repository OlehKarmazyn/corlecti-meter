import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { statuslineCommands } from "../../src/cli/statusline.js";
import { resolveDeps } from "../../src/service/deps.js";
import { stableNode } from "../../src/service/node-path.js";
import { forbidden } from "./helpers.js";

// The path of Node that the job, the menu and the status line keep. The running Node names itself by its real file, which has
// its version in the path (`Cellar/node/22.20.0`): the next upgrade removes that file. Each version manager here is a tree of
// folders in a temp directory, and its Node a script that prints its version.

const root = (): string => realpathSync(mkdtempSync(join(tmpdir(), "meter-node-")));

/** A stand-in for a Node binary that prints `says`. */
function node(path: string, says: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\necho ${says}\n`, { mode: 0o755 });
  return path;
}

function link(target: string, path: string): string {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path);
  return path;
}

test("Homebrew: the path that outlives an upgrade, started as launchd starts it: no environment, another folder", () => {
  const brew = root();
  const real = node(join(brew, "Cellar", "node", "24.10.0", "bin", "node"), "24.10.0");
  link("../Cellar/node/24.10.0", join(brew, "opt", "node"));
  link("../Cellar/node/24.10.0/bin/node", join(brew, "bin", "node"));
  const kept = stableNode(real);
  assert.equal(kept, `${brew}/opt/node/bin/node`);
  // brew upgrade
  node(join(brew, "Cellar", "node", "24.11.0", "bin", "node"), "24.11.0");
  unlinkSync(join(brew, "opt", "node"));
  link("../Cellar/node/24.11.0", join(brew, "opt", "node"));
  rmSync(join(brew, "Cellar", "node", "24.10.0"), { recursive: true });
  assert.equal(existsSync(real), false);
  const ran = spawnSync(kept, [], { env: {}, cwd: "/" });
  assert.equal(ran.stdout.toString(), "24.11.0\n");
});

test("Homebrew: a formula of one major version keeps to it, though bin/node is linked to it today", () => {
  const brew = root();
  const real = node(join(brew, "Cellar", "node@22", "22.20.0", "bin", "node"), "22.20.0");
  link("../Cellar/node@22/22.20.0", join(brew, "opt", "node@22"));
  link("../Cellar/node@22/22.20.0/bin/node", join(brew, "bin", "node"));
  assert.equal(stableNode(real), `${brew}/opt/node@22/bin/node`);
});

test("Homebrew: without the opt folder it is bin/node, and only when that is the Node that runs", () => {
  const brew = root();
  const real = node(join(brew, "Cellar", "node", "24.10.0", "bin", "node"), "24.10.0");
  const bin = link("../Cellar/node/24.10.0/bin/node", join(brew, "bin", "node"));
  assert.equal(stableNode(real), bin);
  const other = node(join(brew, "Cellar", "node@20", "20.1.0", "bin", "node"), "20.1.0");
  assert.equal(stableNode(other), other);
});

test("nvm: the file itself, for any `nvm use` moves its current link to another Node", () => {
  const nvm = join(root(), ".nvm");
  const real = node(join(nvm, "versions", "node", "v22.20.0", "bin", "node"), "22.20.0");
  link(join(nvm, "versions", "node", "v22.20.0"), join(nvm, "current"));
  assert.equal(stableNode(real), real);
});

test("fnm: the default alias, never the folder it makes for one shell", () => {
  const top = root();
  const fnm = join(top, "fnm");
  const real = node(join(fnm, "node-versions", "v22.20.0", "installation", "bin", "node"), "22.20.0");
  const shell = link(
    join(fnm, "node-versions", "v22.20.0", "installation"),
    join(top, "fnm_multishells", "123_456"),
  );
  assert.equal(stableNode(join(shell, "bin", "node")), real);
  link(join(fnm, "node-versions", "v22.20.0", "installation"), join(fnm, "aliases", "default"));
  assert.equal(stableNode(join(shell, "bin", "node")), `${fnm}/aliases/default/bin/node`);
});

test("Volta and asdf: the shim picks a version by the current folder, so the file itself is kept", () => {
  const home = root();
  const volta = node(join(home, ".volta", "tools", "image", "node", "22.20.0", "bin", "node"), "22.20.0");
  link(node(join(home, ".volta", "bin", "volta-shim"), "by-folder"), join(home, ".volta", "bin", "node"));
  assert.equal(stableNode(volta), volta);
  const asdf = node(join(home, ".asdf", "installs", "nodejs", "22.20.0", "bin", "node"), "22.20.0");
  node(join(home, ".asdf", "shims", "node"), "by-folder");
  assert.equal(stableNode(asdf), asdf);
});

test("a Node of no version manager, and one that is not there, stay as they are", () => {
  const plain = node(join(root(), "usr", "local", "bin", "node"), "22.20.0");
  assert.equal(stableNode(plain), plain);
  assert.equal(stableNode("/nowhere/bin/node"), "/nowhere/bin/node");
});

test("install, setup and the status line all take that path by default", async () => {
  const brew = root();
  const real = node(join(brew, "Cellar", "node", "24.10.0", "bin", "node"), "24.10.0");
  link("../Cellar/node/24.10.0", join(brew, "opt", "node"));
  const home = join(brew, "home");
  mkdirSync(join(home, ".claude"), { recursive: true });
  const app = join(home, "app");
  mkdirSync(app);
  writeFileSync(join(app, "statusline.js"), "");
  const running = process.execPath;
  process.execPath = real;
  try {
    assert.equal(resolveDeps({ exec: forbidden }).nodePath, `${brew}/opt/node/bin/node`);
    const { main } = await import("../../src/cli/index.js");
    let out = "";
    const say = (text: string): void => {
      out += text;
    };
    const env = { HOME: home, METER_APP_DIR: app };
    const command = "statusline install --dry-run".split(" ");
    await main(command, { out: say, err: say, env }, statuslineCommands());
    assert.ok(!out.includes("Cellar"), out);
  } finally {
    process.execPath = running;
  }
});
