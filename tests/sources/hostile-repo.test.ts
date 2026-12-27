import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

// A repository of a stranger can hold anything where git keeps its files: a link to a device, a pipe nobody writes to, a file
// of gigabytes. A read of such a thing may never return, and the run would hold the lock for ever. Each case runs in a process
// of its own with a time limit, so a read that hangs is a red test and not a hung suite.

const PROJECT = pathToFileURL(join(process.cwd(), "build/test/src/sources/claude-code/project.js")).href;

function top(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "meter-hostile-")));
}

/** The root of `cwd` as a process of its own finds it, with a git that answers nothing unless `realGit`. */
function rootOf(cwd: string, realGit = false): string {
  const shims = join(top(), "shims");
  mkdirSync(shims);
  if (!realGit) writeFileSync(join(shims, "git"), "#!/bin/sh\nexit 69\n", { mode: 0o755 });
  const script = `import { resolveProjectRoot } from ${JSON.stringify(PROJECT)};
    process.stdout.write(resolveProjectRoot(${JSON.stringify(cwd)}, "-slug"));`;
  return execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 12_000,
    killSignal: "SIGKILL",
    env: { ...process.env, PATH: `${shims}:${process.env.PATH}` },
  });
}

/** A folder that git takes for a bare repository. */
function bare(dir: string): string {
  mkdirSync(join(dir, "objects"), { recursive: true });
  mkdirSync(join(dir, "refs"));
  writeFileSync(join(dir, "HEAD"), "ref: refs/heads/main\n");
  return dir;
}

test("commondir is a link to a terminal device: the run goes on", () => {
  const dir = bare(join(top(), "looks-bare"));
  symlinkSync("/dev/ptmx", join(dir, "commondir"));
  assert.equal(rootOf(dir), dir);
});

test("the same with the git of this Mac, which waits for the device until it is stopped", () => {
  const dir = bare(join(top(), "looks-bare"));
  symlinkSync("/dev/ptmx", join(dir, "commondir"));
  assert.equal(rootOf(dir, true), dir);
});

test("commondir is a pipe nobody writes to: the run goes on", () => {
  const dir = bare(join(top(), "looks-bare"));
  execFileSync("mkfifo", [join(dir, "commondir")]);
  assert.equal(rootOf(dir), dir);
});

test(".git is a pipe, or a link to a device: no repository", () => {
  const pipe = join(top(), "pipe");
  mkdirSync(pipe);
  execFileSync("mkfifo", [join(pipe, ".git")]);
  assert.equal(rootOf(pipe), "-slug");
  const device = join(top(), "device");
  mkdirSync(device);
  symlinkSync("/dev/ptmx", join(device, ".git"));
  assert.equal(rootOf(device), "-slug");
});

test("a .git file over 64 KB is not read", () => {
  const t = top();
  const real = bare(join(t, "real"));
  const small = join(t, "small");
  mkdirSync(small);
  writeFileSync(join(small, ".git"), `gitdir: ${real}\n`);
  assert.equal(rootOf(small), real, "control: a small one leads to its repository");
  const big = join(t, "big");
  mkdirSync(big);
  writeFileSync(join(big, ".git"), `gitdir: ${real}\n${" ".repeat(64 * 1024)}`);
  assert.equal(rootOf(big), "-slug");
});

test("a .git file made of blanks is read in no time", () => {
  const dir = join(top(), "blanks");
  mkdirSync(dir);
  writeFileSync(join(dir, ".git"), `gitdir: ${" ".repeat(60_000)}\u0000 x`);
  const started = Date.now();
  assert.equal(rootOf(dir), "-slug");
  assert.ok(Date.now() - started < 5000);
});

test("commondir or config is a link to a file only the system may read: not a folder macOS keeps closed", () => {
  const dir = bare(join(top(), "looks-bare"));
  symlinkSync("/etc/master.passwd", join(dir, "commondir"));
  symlinkSync("/etc/master.passwd", join(dir, "config"));
  assert.equal(rootOf(dir), dir);
});

// Somebody who unpacks an archive can get a `.git` that points anywhere. A folder of the system is closed for every program of the
// user, so it is no folder that a permission given to Node would open, and the run must not end as if there were one.
test("a gitfile or a link .git that points into a closed folder of root: no repository, and no blocked folder", () => {
  const closed = "/private/var/root";
  for (const target of [closed, `${closed}/repo`]) {
    const file = join(top(), "file");
    mkdirSync(file);
    writeFileSync(join(file, ".git"), `gitdir: ${target}\n`);
    assert.equal(rootOf(file), "-slug");
    const link = join(top(), "link");
    mkdirSync(link);
    symlinkSync(target, join(link, ".git"));
    assert.equal(rootOf(link), "-slug");
  }
});
