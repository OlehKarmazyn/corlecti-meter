import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createProjectResolver } from "../../src/sources/claude-code/project.js";
import { gitEnv } from "../../src/sources/git-tools.js";

// Git sets GIT_DIR and its like for the hooks it starts, and a Meter run from such a hook inherits them. Git then answers for
// that repository, whatever folder it is asked about.

function repo(path: string, remote: string): string {
  mkdirSync(path, { recursive: true });
  execFileSync("git", ["-C", path, "init", "-q"], { stdio: "ignore" });
  execFileSync("git", ["-C", path, "remote", "add", "origin", remote], { stdio: "ignore" });
  return path;
}

test("GIT_DIR of another repository does not move a project there", () => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "meter-git-env-")));
  const mine = repo(join(top, "mine"), "https://example.com/mine.git");
  const other = repo(join(top, "other"), "https://example.com/other.git");
  process.env.GIT_DIR = join(other, ".git");
  try {
    assert.deepEqual(createProjectResolver()(mine, "-slug"), {
      projectRoot: mine,
      gitRemote: "https://example.com/mine.git",
    });
  } finally {
    delete process.env.GIT_DIR;
  }
});

test("every variable the installed git calls its own is taken out, and nothing else", () => {
  const own = execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" }).trim().split("\n");
  assert.ok(own.includes("GIT_DIR"), "control: git names them");
  const given = Object.fromEntries(
    [...own, "HOME", "PATH", "GIT_SSH", "GIT_CONFIG_GLOBAL"].map((key) => [key, "x"]),
  );
  assert.deepEqual(gitEnv(given), {
    HOME: "x",
    PATH: "x",
    GIT_SSH: "x",
    GIT_CONFIG_GLOBAL: "x",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
  });
});
