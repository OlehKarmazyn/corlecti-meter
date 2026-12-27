import assert from "node:assert/strict";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { writeTargetProjects } from "../../src/config/write.js";

// The writer replaces the file the config path points to, not the link, and keeps the file's mode (a config
// the owner made private stays private; it holds aliases with absolute paths).

const CONFIG = { publish: { boardId: "brd_1", url: "https://map.example.test/api/mcp" } };

function configFile(mode?: number): string {
  const dir = mkdtempSync(join(tmpdir(), "meter-write-file-"));
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify(CONFIG));
  if (mode !== undefined) chmodSync(path, mode);
  return path;
}

const modeOf = (path: string): number => statSync(path).mode & 0o777;

test("config write: a symlinked config.json stays a symlink and the real file is changed", () => {
  const real = configFile();
  const linkDir = mkdtempSync(join(tmpdir(), "meter-write-link-"));
  const link = join(linkDir, "config.json");
  symlinkSync(real, link);
  writeTargetProjects(link, "default", ["app"]);
  assert.equal(lstatSync(link).isSymbolicLink(), true, "the link was replaced by a regular file");
  assert.deepEqual(JSON.parse(readFileSync(real, "utf8")), {
    publish: { ...CONFIG.publish, projects: ["app"] },
  });
  assert.deepEqual(readdirSync(linkDir), ["config.json"], "no temp file beside the link");
});

test("config write: a link into another directory leaves no temp file in either", () => {
  const real = configFile();
  const realDir = join(real, "..");
  const linkDir = mkdtempSync(join(tmpdir(), "meter-write-link-"));
  mkdirSync(join(linkDir, "inner"));
  const link = join(linkDir, "inner", "config.json");
  symlinkSync(real, link);
  writeTargetProjects(link, "default", ["app"]);
  assert.deepEqual(JSON.parse(readFileSync(real, "utf8")).publish.projects, ["app"]);
  assert.deepEqual(readdirSync(realDir).sort(), ["config.json", "config.json.bak"]);
  assert.deepEqual(readdirSync(join(linkDir, "inner")), ["config.json"]);
});

test("config write: a private (0600) config stays 0600", () => {
  const path = configFile(0o600);
  writeTargetProjects(path, "default", ["app"]);
  assert.equal(modeOf(path), 0o600);
});

test("config write: a 0640 config stays 0640", () => {
  const path = configFile(0o640);
  writeTargetProjects(path, "default", ["app"]);
  assert.equal(modeOf(path), 0o640);
});

test("config write: the mode of the real file is kept when the path is a link", () => {
  const real = configFile(0o600);
  const linkDir = mkdtempSync(join(tmpdir(), "meter-write-link-"));
  const link = join(linkDir, "config.json");
  symlinkSync(real, link);
  writeTargetProjects(link, "default", ["app"]);
  assert.deepEqual(JSON.parse(readFileSync(real, "utf8")).publish.projects, ["app"]);
  assert.equal(modeOf(real), 0o600);
});
