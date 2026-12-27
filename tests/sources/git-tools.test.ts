import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { createClaudeCodeSource } from "../../src/sources/claude-code/index.js";
import { createProjectResolver } from "../../src/sources/claude-code/project.js";
import { gitGate, gitIsStub } from "../../src/sources/git-tools.js";
import { lookAt } from "../../src/store/sources.js";

// The git of macOS opens an install window when Apple's command line tools are not there. No test here starts it or asks the real
// `xcode-select`: the answer is given, and a git on the PATH is a file that is only looked at.

const top = (): string => realpathSync(mkdtempSync(join(tmpdir(), "meter-git-tools-")));

/** A repository as the files show it, without a git that made it. */
function repo(path: string): string {
  for (const dir of ["objects", "refs"]) mkdirSync(join(path, ".git", dir), { recursive: true });
  writeFileSync(join(path, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(
    join(path, ".git", "config"),
    '[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = https://example.com/a.git\n',
  );
  return path;
}

async function withPath<T>(path: string, body: () => T | Promise<T>): Promise<T> {
  const before = process.env.PATH;
  process.env.PATH = path;
  try {
    return await body();
  } finally {
    process.env.PATH = before;
  }
}

/** A folder whose `git` is a link to the one of macOS. */
function linked(): string {
  const dir = join(top(), "bin");
  mkdirSync(dir);
  symlinkSync("/usr/bin/git", join(dir, "git"));
  return dir;
}

test("the git of macOS is known by its own path, through a link, and when the PATH names none", () => {
  const bin = join(top(), "bin");
  mkdirSync(bin);
  assert.equal(gitIsStub("/usr/bin:/bin"), true);
  assert.equal(gitIsStub(linked()), true);
  assert.equal(gitIsStub(bin), true);
  assert.equal(gitIsStub(undefined), true);
  writeFileSync(join(bin, "git"), "", { mode: 0o644 });
  assert.equal(gitIsStub(`${bin}:/usr/bin`), true, "a file that cannot be run is not the git that runs");
  const other = join(top(), "other");
  mkdirSync(other);
  writeFileSync(join(other, "git"), "", { mode: 0o755 });
  assert.equal(gitIsStub(`${bin}:${other}:/usr/bin`), false);
});

test("without the tools git is not started: the root comes from the files, nothing is remembered, and it is asked once", async () => {
  const t = top();
  const first = repo(join(t, "first"));
  const second = repo(join(t, "second"));
  let asked = 0;
  const gate = gitGate(() => {
    asked++;
    return false;
  });
  await withPath(linked(), () => {
    // two sources of one run, as with a remote
    for (const resolve of [createProjectResolver(gate), createProjectResolver(gate)]) {
      assert.deepEqual(resolve(first, "-slug"), { projectRoot: first, gitRemote: null });
      assert.deepEqual(resolve(second, "-slug"), { projectRoot: second, gitRemote: null });
      assert.deepEqual(resolve.learned(), []);
    }
  });
  assert.equal(asked, 1);
});

test("another git on the PATH is started without asking for the tools", async () => {
  const t = top();
  const bin = join(t, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), "#!/bin/sh\necho .git\n", { mode: 0o755 });
  const main = repo(join(t, "main"));
  const gate = gitGate(() => {
    throw new Error("nobody is to be asked");
  });
  await withPath(bin, () => {
    assert.equal(createProjectResolver(gate)(main, "-slug").projectRoot, main);
  });
});

test("a run that asks git nothing does not ask for the tools", () => {
  const gate = gitGate(() => {
    throw new Error("nobody is to be asked");
  });
  createClaudeCodeSource({ mayRunGit: gate });
  assert.equal(createProjectResolver(gate)("/gone/for/good", "-slug").projectRoot, "-slug");
});

for (const command of ["ingest", "sync"]) {
  test(`meter ${command} asks once for the tools before the git of macOS, over the local logs and a remote's`, async () => {
    const home = top();
    const work = repo(join(home, "work"));
    const other = repo(join(home, "other"));
    const line = (id: string, cwd: string): string =>
      `${JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-22T10:00:00.000Z",
        sessionId: id,
        cwd,
        requestId: id,
        message: {
          id,
          model: "claude-opus-5-5",
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        },
      })}\n`;
    const support = join(home, "Library", "Application Support", "corlecti-meter");
    const mirror = join(support, "remotes", "box", "projects", "-other");
    mkdirSync(join(home, ".claude", "projects", "-work"), { recursive: true });
    mkdirSync(mirror, { recursive: true });
    writeFileSync(join(home, ".claude", "projects", "-work", "a.jsonl"), line("a", work));
    writeFileSync(join(mirror, "b.jsonl"), line("b", other));
    mkdirSync(join(home, ".config", "corlecti-meter"), { recursive: true });
    writeFileSync(
      join(home, ".config", "corlecti-meter", "config.json"),
      JSON.stringify({ remotes: [{ label: "box", ssh: "box" }], limits: { enabled: false } }),
    );
    let asked = 0;
    let err = "";
    const io = {
      out: () => {},
      err: (text: string) => {
        err += text;
      },
      env: { HOME: home },
      gitTools: () => {
        asked++;
        return false;
      },
    };
    const code = await withPath(linked(), () => main([command, "--no-remotes"], io));
    assert.equal(code, 0, err);
    assert.equal(asked, 1);
    // a git that ran would have told the remote
    const rows = lookAt(join(support, "meter.db"), (reader) =>
      reader?.db.prepare("SELECT project_root, git_remote FROM requests ORDER BY request_key").all(),
    );
    assert.deepEqual(
      rows?.map((row) => [row.project_root, row.git_remote]),
      [
        [work, null],
        [other, null],
      ],
    );
  });
}

test("the program itself passes the real question on", () => {
  assert.match(readFileSync("src/cli.ts", "utf8"), /gitTools: askXcodeSelect,/);
});
