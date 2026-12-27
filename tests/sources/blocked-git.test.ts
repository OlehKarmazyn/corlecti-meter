import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createClaudeCodeSource } from "../../src/sources/claude-code/index.js";
import { pathSlug } from "../../src/sources/claude-code/project.js";
import { runIngest } from "../../src/sources/ingest.js";
import { openStore, type Store } from "../../src/store/index.js";

// git answers `fatal: not a git repository` (with no word about permission) when the `.git` of a repo, or the main checkout
// behind a worktree, may not be read. The source then looks at what git looked at: `<dir>/.git` and the `.git` of every
// ancestor, and a gitfile's `gitdir:` target. Permissions are taken away with chmod 000 in a temp dir and restored in a `finally`.

function top(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "meter-blocked-git-")));
}

function git(dir: string, ...args: string[]): void {
  execFileSync(
    "git",
    ["-C", dir, "-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args],
    { stdio: "ignore" },
  );
}

function repo(path: string): string {
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q");
  git(path, "commit", "-q", "--allow-empty", "-m", "first");
  return path;
}

function transcript(claude: string, name: string, cwd: string): void {
  const dir = join(claude, "projects", pathSlug(cwd));
  mkdirSync(dir, { recursive: true });
  const line = {
    type: "assistant",
    uuid: `u-${name}`,
    timestamp: "2026-10-01T10:00:00.000Z",
    sessionId: `session-${name}`,
    cwd,
    message: {
      id: `msg_${name}`,
      model: "claude-opus-5",
      role: "assistant",
      usage: {
        input_tokens: 100,
        output_tokens: 5,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
    requestId: `req_${name}`,
  };
  writeFileSync(join(dir, `${name}.jsonl`), `${JSON.stringify(line)}\n`);
}

function lockOut(path: string): () => void {
  chmodSync(path, 0o000);
  return () => chmodSync(path, 0o755);
}

function ingest(store: Store, root: string) {
  return runIngest(createClaudeCodeSource(), root, { reader: store, writer: store });
}

function count(store: Store, table: string): number {
  return Number(store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
}

function rootOf(store: Store): unknown {
  return store.db.prepare("SELECT project_root AS root FROM requests").get()?.root;
}

test("a repo whose .git may not be read is blocked, and stored under its root once it can be", () => {
  const t = top();
  const project = repo(join(t, "proj"));
  transcript(join(t, "claude"), "a", project);
  const store = openStore(join(t, "m.db"));
  const restore = lockOut(join(project, ".git"));
  try {
    const result = ingest(store, join(t, "claude"));
    assert.equal(result.blocked, 1);
    assert.equal(result.files, 0);
  } finally {
    restore();
  }
  assert.equal(count(store, "requests"), 0);
  assert.equal(count(store, "files"), 0);
  const again = ingest(store, join(t, "claude"));
  assert.equal(again.blocked, 0);
  assert.equal(rootOf(store), project);
  store.close();
});

test("a subdirectory of a repo whose .git may not be read is blocked too", () => {
  const t = top();
  const project = repo(join(t, "proj"));
  const sub = join(project, "src", "deep");
  mkdirSync(sub, { recursive: true });
  transcript(join(t, "claude"), "a", sub);
  const store = openStore(join(t, "m.db"));
  const restore = lockOut(join(project, ".git"));
  try {
    assert.equal(ingest(store, join(t, "claude")).blocked, 1);
  } finally {
    restore();
  }
  assert.equal(count(store, "requests"), 0);
  store.close();
});

test("a worktree whose main checkout .git may not be read is blocked", () => {
  const t = top();
  const main = repo(join(t, "main"));
  const wt = join(t, "wt");
  git(main, "worktree", "add", "-q", wt);
  transcript(join(t, "claude"), "a", wt);
  const store = openStore(join(t, "m.db"));
  const restore = lockOut(join(main, ".git"));
  try {
    const result = ingest(store, join(t, "claude"));
    assert.equal(result.blocked, 1);
    assert.equal(result.files, 0);
  } finally {
    restore();
  }
  assert.equal(count(store, "requests"), 0);
  assert.equal(count(store, "files"), 0);
  store.close();
});

test("a worktree beside a main checkout folder that may not be entered is blocked", () => {
  const t = top();
  const main = repo(join(t, "main"));
  const wt = join(t, "wt");
  git(main, "worktree", "add", "-q", wt);
  transcript(join(t, "claude"), "a", wt);
  const store = openStore(join(t, "m.db"));
  const restore = lockOut(main);
  try {
    const result = ingest(store, join(t, "claude"));
    assert.equal(result.blocked, 1);
    assert.equal(result.files, 0);
  } finally {
    restore();
  }
  assert.equal(count(store, "requests"), 0);
  assert.equal(count(store, "files"), 0);
  store.close();
});

test("control: a worktree whose main checkout can be read gets the main root", () => {
  const t = top();
  const main = repo(join(t, "main"));
  const wt = join(t, "wt");
  git(main, "worktree", "add", "-q", wt);
  transcript(join(t, "claude"), "a", wt);
  const store = openStore(join(t, "m.db"));
  const result = ingest(store, join(t, "claude"));
  assert.equal(result.blocked, 0);
  assert.equal(result.files, 1);
  assert.equal(rootOf(store), main);
  store.close();
});

test("a gitfile whose gitdir target may not be opened is blocked", () => {
  const t = top();
  const project = join(t, "proj");
  const target = join(t, "target");
  mkdirSync(project);
  mkdirSync(target);
  writeFileSync(join(project, ".git"), `gitdir: ${target}\n`);
  transcript(join(t, "claude"), "a", project);
  const store = openStore(join(t, "m.db"));
  const restore = lockOut(target);
  try {
    assert.equal(ingest(store, join(t, "claude")).blocked, 1);
  } finally {
    restore();
  }
  assert.equal(count(store, "requests"), 0);
  store.close();
});

test("a relative gitdir is read from the folder of the gitfile, not from the cwd", () => {
  const t = top();
  const project = join(t, "proj");
  const sub = join(project, "sub");
  const target = join(t, "locked");
  mkdirSync(sub, { recursive: true });
  mkdirSync(target);
  writeFileSync(join(project, ".git"), "gitdir: ../locked\n");
  transcript(join(t, "claude"), "a", sub);
  const store = openStore(join(t, "m.db"));
  const restore = lockOut(target);
  try {
    assert.equal(ingest(store, join(t, "claude")).blocked, 1);
  } finally {
    restore();
  }
  store.close();
});

test("control: a gitfile that points at a folder that is gone keeps the slug fallback", () => {
  const t = top();
  const project = join(t, "proj");
  mkdirSync(project);
  writeFileSync(join(project, ".git"), `gitdir: ${join(t, "gone")}\n`);
  transcript(join(t, "claude"), "a", project);
  const store = openStore(join(t, "m.db"));
  const result = ingest(store, join(t, "claude"));
  assert.equal(result.blocked, 0);
  assert.equal(result.files, 1);
  assert.equal(rootOf(store), pathSlug(project));
  store.close();
});

test("control: a gitfile that is not a gitfile keeps the slug fallback", () => {
  const t = top();
  const project = join(t, "proj");
  mkdirSync(project);
  writeFileSync(join(project, ".git"), "this is not a gitfile\n");
  transcript(join(t, "claude"), "a", project);
  const store = openStore(join(t, "m.db"));
  const result = ingest(store, join(t, "claude"));
  assert.equal(result.blocked, 0);
  assert.equal(rootOf(store), pathSlug(project));
  store.close();
});

test("a repo whose HEAD or config may not be read is blocked", () => {
  for (const name of ["HEAD", "config"]) {
    const t = top();
    const project = repo(join(t, "proj"));
    transcript(join(t, "claude"), "a", project);
    const store = openStore(join(t, "m.db"));
    const restore = lockOut(join(project, ".git", name));
    try {
      assert.equal(ingest(store, join(t, "claude")).blocked, 1, name);
    } finally {
      restore();
    }
    assert.equal(count(store, "requests"), 0, name);
    store.close();
  }
});

test("a repo whose name says that something was denied is no blocked folder", () => {
  const t = top();
  const project = repo(join(t, "permission denied, operation not permitted"));
  // git refuses this repo and names it in its message
  execFileSync("git", ["-C", project, "config", "core.repositoryformatversion", "99"]);
  mkdirSync(join(t, "wt"));
  writeFileSync(join(t, "wt", ".git"), `gitdir: ${join(t, "permission denied", "gone")}\n`);
  transcript(join(t, "claude"), "a", project);
  transcript(join(t, "claude"), "b", join(t, "wt"));
  const store = openStore(join(t, "m.db"));
  const result = ingest(store, join(t, "claude"));
  assert.equal(result.blocked, 0);
  assert.equal(result.files, 2);
  store.close();
});
