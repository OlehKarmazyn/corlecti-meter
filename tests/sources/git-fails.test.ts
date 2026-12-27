import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createProjectResolver, resolveProjectRoot } from "../../src/sources/claude-code/project.js";

// A git that does not work (not installed, Xcode licence not accepted, a timeout, "dubious ownership") says nothing about the
// folder. The root then comes from the file system, and must be the one a working git gives.

function top(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "meter-git-fails-")));
}

function git(dir: string, ...args: string[]): void {
  execFileSync(
    "git",
    [
      "-C",
      dir,
      "-c",
      "user.email=t@example.com",
      "-c",
      "user.name=t",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "protocol.file.allow=always",
      ...args,
    ],
    { stdio: "ignore" },
  );
}

function repo(path: string): string {
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q");
  git(path, "commit", "-q", "--allow-empty", "-m", "first");
  return path;
}

/** Runs `body` with a PATH whose `git` is this shell script. */
function withGit<T>(script: string, body: () => T): T {
  const shims = join(top(), "shims");
  mkdirSync(shims);
  writeFileSync(join(shims, "git"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${shims}:${path}`;
  try {
    return body();
  } finally {
    process.env.PATH = path;
  }
}

const LICENCE = "echo 'You have not agreed to the Xcode license agreements.' >&2; exit 69";

test("with a git that fails, every kind of folder gets the root a working git gives", () => {
  const t = top();
  const main = repo(join(t, "main"));
  mkdirSync(join(main, "src", "deep"), { recursive: true });
  git(main, "worktree", "add", "-q", join(t, "wt"));
  mkdirSync(join(t, "wt", "inner"));
  const library = repo(join(t, "library"));
  git(main, "submodule", "add", "-q", library, "sub");
  mkdirSync(join(t, "bare.git"));
  git(join(t, "bare.git"), "init", "-q", "--bare");
  symlinkSync(join(main, "src"), join(t, "link"));
  // a `.git` folder that is no repository: git passes over it
  mkdirSync(join(main, "src", "fake", ".git"), { recursive: true });
  const cases: [string, string][] = [
    [main, main],
    [join(main, "src", "deep"), main],
    [join(t, "wt"), main],
    [join(t, "wt", "inner"), main],
    [join(main, "sub"), join(main, ".git", "modules", "sub")],
    [join(t, "bare.git"), join(t, "bare.git")],
    [join(t, "bare.git", "refs"), join(t, "bare.git")],
    [join(main, ".git"), main],
    [join(t, "link", "deep"), main],
    [join(main, "src", "fake"), main],
    [join(main, ".claude", "worktrees", "gone"), main],
    [t, "-slug"],
  ];
  for (const [cwd, root] of cases) {
    assert.equal(resolveProjectRoot(cwd, "-slug"), root, `git: ${cwd}`);
    assert.equal(
      withGit(LICENCE, () => resolveProjectRoot(cwd, "-slug")),
      root,
      `no git: ${cwd}`,
    );
  }
});

test("a repository of another owner and a Mac without git get the root from the file system too", () => {
  const main = repo(join(top(), "main"));
  assert.equal(
    withGit("echo \"fatal: detected dubious ownership in repository at '$2'\" >&2; exit 128", () =>
      resolveProjectRoot(main, "-slug"),
    ),
    main,
  );
  const path = process.env.PATH;
  process.env.PATH = "/nonexistent";
  try {
    assert.equal(resolveProjectRoot(main, "-slug"), main);
  } finally {
    process.env.PATH = path;
  }
});

test("a root found without git is not remembered, so the next run asks git again", () => {
  const main = repo(join(top(), "main"));
  const resolve = createProjectResolver();
  withGit(LICENCE, () => {
    assert.deepEqual(resolve(main, "-slug"), { projectRoot: main, gitRemote: null });
  });
  assert.deepEqual(resolve.learned(), []);
});

test("a folder in no repository is remembered when git said so, not when git failed", () => {
  const plain = top();
  const failing = createProjectResolver();
  withGit(LICENCE, () => failing(plain, "-slug"));
  assert.deepEqual(failing.learned(), []);
  const working = createProjectResolver();
  working(plain, "-slug");
  assert.deepEqual(working.learned(), [{ path: plain, projectRoot: null, gitRemote: null }]);
});

test("a remote git could not read is unknown, not absent: the folder is not remembered without it", () => {
  const main = repo(join(top(), "main"));
  const resolve = createProjectResolver();
  withGit(`case "$3" in rev-parse) echo .git;; *) ${LICENCE};; esac`, () => {
    assert.deepEqual(resolve(main, "-slug"), { projectRoot: main, gitRemote: null });
  });
  assert.deepEqual(resolve.learned(), []);
});

test("a git that hangs is waited for once in a run, not once per folder", () => {
  const t = top();
  const first = repo(join(t, "first"));
  const second = repo(join(t, "second"));
  const calls = join(t, "calls");
  const resolve = createProjectResolver();
  withGit(`echo call >> '${calls}'; exec sleep 30`, () => {
    assert.equal(resolve(first, "-slug").projectRoot, first);
    assert.equal(resolve(second, "-slug").projectRoot, second);
  });
  assert.ok(existsSync(calls));
  assert.equal(readFileSync(calls, "utf8"), "call\n");
  assert.deepEqual(resolve.learned(), []);
});
