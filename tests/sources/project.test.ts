import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createProjectResolver,
  pathSlug,
  resolveProjectRoot,
} from "../../src/sources/claude-code/project.js";

function git(cwd: string, ...args: string[]): void {
  execFileSync(
    "git",
    ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args],
    { stdio: "ignore" },
  );
}

function tempRepo(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "meter-git-")));
  git(dir, "init", "-q");
  git(dir, "commit", "-q", "--allow-empty", "-m", "first");
  return dir;
}

test("resolveProjectRoot returns the repo root for the root itself and for a subdirectory", () => {
  const repo = tempRepo();
  mkdirSync(join(repo, "src", "deep"), { recursive: true });
  assert.equal(resolveProjectRoot(repo, "-slug"), repo);
  assert.equal(resolveProjectRoot(join(repo, "src", "deep"), "-slug"), repo);
});

test("resolveProjectRoot gives a worktree cwd and the main cwd the same root", () => {
  const repo = tempRepo();
  const worktree = join(realpathSync(mkdtempSync(join(tmpdir(), "meter-wt-"))), "wt");
  git(repo, "worktree", "add", "-q", worktree);
  assert.equal(resolveProjectRoot(worktree, "-slug"), repo);
  assert.equal(resolveProjectRoot(repo, "-slug"), repo);
});

test("resolveProjectRoot falls back to the slug for a cwd that no longer exists", () => {
  assert.equal(resolveProjectRoot("/vanished/for/good", "-vanished-app"), "-vanished-app");
});

test("resolveProjectRoot falls back to the slug for an existing directory outside any repo", () => {
  const plain = realpathSync(mkdtempSync(join(tmpdir(), "meter-plain-")));
  assert.equal(resolveProjectRoot(plain, "-plain-slug"), "-plain-slug");
});

test("resolveProjectRoot falls back to the slug when the cwd is missing", () => {
  assert.equal(resolveProjectRoot(undefined, "-slug"), "-slug");
  assert.equal(resolveProjectRoot(null, "-slug"), "-slug");
  assert.equal(resolveProjectRoot("", "-slug"), "-slug");
});

test("the resolver reports the origin url, NULL when the repo has none", () => {
  const repo = tempRepo();
  const resolve = createProjectResolver();
  assert.deepEqual(resolve(repo, "-slug"), { projectRoot: repo, gitRemote: null });
  git(repo, "remote", "add", "origin", "https://example.com/org/repo.git");
  const fresh = createProjectResolver();
  assert.deepEqual(fresh(repo, "-slug"), {
    projectRoot: repo,
    gitRemote: "https://example.com/org/repo.git",
  });
});

test("the resolver never keeps credentials from the origin url", () => {
  const repo = tempRepo();
  git(repo, "remote", "add", "origin", "https://user:ghp_secret@example.com/org/repo.git");
  const info = createProjectResolver()(repo, "-slug");
  assert.equal(info.gitRemote, "https://example.com/org/repo.git");
});

test("the resolver drops a password that holds an @ and a token in the query", () => {
  const repo = tempRepo();
  git(repo, "remote", "add", "origin", "https://user:p@ss@example.com/org/repo.git?token=ghp_secret");
  assert.equal(createProjectResolver()(repo, "-slug").gitRemote, "https://example.com/org/repo.git");
});

test("the resolver answers a repeated cwd from its cache", () => {
  const repo = tempRepo();
  const resolve = createProjectResolver();
  assert.equal(resolve(repo, "-slug").projectRoot, repo);
  rmSync(repo, { recursive: true });
  assert.equal(resolve(repo, "-slug").projectRoot, repo);
});

test("the resolver gives a vanished cwd the fallback and no remote", () => {
  const resolve = createProjectResolver();
  assert.deepEqual(resolve("/vanished/for/good", "-vanished-app"), {
    projectRoot: "-vanished-app",
    gitRemote: null,
  });
});

test("a removed worktree under <repo>/.claude/worktrees resolves to the repo root", () => {
  const repo = tempRepo();
  assert.equal(resolveProjectRoot(join(repo, ".claude", "worktrees", "w"), "-slug"), repo);
  assert.deepEqual(
    createProjectResolver()(join(repo, ".claude", "worktrees", "w"), "-slug").projectRoot,
    repo,
  );
});

test("a vanished subdirectory of a repo falls back to the slug: only .claude/worktrees folds into the repo", () => {
  const repo = tempRepo();
  mkdirSync(join(repo, "src"));
  assert.equal(resolveProjectRoot(join(repo, "src", "gone", "deeper"), "-slug"), "-slug");
});

test("a vanished checkout inside another repo's directory falls back to the slug, not to the enclosing repo", () => {
  const outer = tempRepo();
  mkdirSync(join(outer, "inner"));
  git(join(outer, "inner"), "init", "-q");
  assert.equal(resolveProjectRoot(join(outer, "inner-v7"), "-slug"), "-slug");
  assert.equal(createProjectResolver()(join(outer, "inner-v7"), "-slug").projectRoot, "-slug");
});

test("a removed worktree resolves to the prefix before /.claude/worktrees only when that is a git repo", () => {
  const plain = realpathSync(mkdtempSync(join(tmpdir(), "meter-plain-")));
  assert.equal(resolveProjectRoot(join(plain, ".claude", "worktrees", "w"), "-slug"), "-slug");
  assert.equal(resolveProjectRoot(join(plain, "gone", ".claude", "worktrees", "w"), "-slug"), "-slug");
});

test("a removed nested path under .claude/worktrees/<w> still resolves to the repo", () => {
  const repo = tempRepo();
  assert.equal(resolveProjectRoot(join(repo, ".claude", "worktrees", "w", "src", "deep"), "-slug"), repo);
});

test("a vanished directory whose existing ancestors are in no repo falls back to the slug", () => {
  const plain = realpathSync(mkdtempSync(join(tmpdir(), "meter-plain-")));
  assert.equal(resolveProjectRoot(join(plain, "gone", "deeper"), "-plain-slug"), "-plain-slug");
});

test("pathSlug turns a path into Claude Code's directory-name form", () => {
  assert.equal(pathSlug("/Users/you/.foo/Bar_baz-1"), "-Users-you--foo-Bar-baz-1");
});
