import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

// `scripts/privacy-check.sh [--private <path>]... [<dir>]` reads the tracked text files of a git work tree and refuses a
// line that would leak the maintainer's machine or private notes: exit 0 clean, 1 hit(s) (`file:line: <kind>` each), 2
// cannot run. Every child gets a temp HOME: the private half reads `$HOME/.config/corlecti-meter/config.json`.
//
// The planted leaks are spelled in pieces ("/Users/" + "alice", Cyrillic by code point): this file is part of the public tree the same check
// reads, and a whole literal here would be a hit there.

const script = join(process.cwd(), "scripts/privacy-check.sh");
const GIT = [
  "-c",
  "user.name=t",
  "-c",
  "user.email=t@example.test",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "core.hooksPath=/dev/null",
];

/** A git work tree in a temp folder holding `files`, every one added to the index (tracked). */
function tree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "meter-privacy-"));
  const git = (args: string[]) => {
    const ran = spawnSync("git", [...GIT, "-C", dir, ...args], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1" },
    });
    assert.equal(ran.status, 0, ran.stderr);
  };
  git(["init", "-q"]);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  if (Object.keys(files).length > 0) git(["add", "--", ...Object.keys(files)]);
  return dir;
}

function check(args: string[], home = mkdtempSync(join(tmpdir(), "meter-privacy-home-"))) {
  return spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home },
  });
}

/** A temp HOME whose meter config holds `config`. */
function homeWithConfig(config: string): string {
  const home = mkdtempSync(join(tmpdir(), "meter-privacy-home-"));
  mkdirSync(join(home, ".config", "corlecti-meter"), { recursive: true });
  writeFileSync(join(home, ".config", "corlecti-meter", "config.json"), config);
  return home;
}

test("privacy check: a clean tree passes and says the private half was skipped", () => {
  const dir = tree({ "README.md": "# Meter\n\nA line.\n", "src/a.ts": "export const a = 1;\n" });
  const ran = check([dir]);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.ok(
    ran.stdout.includes("privacy-check: private half skipped (no owner config, no --private path)\n"),
    ran.stdout,
  );
});

test("privacy check: a home path /Users/<name> fails and names file:line", () => {
  const dir = tree({ "docs/a.md": "one\nthe store is in /Users/" + "alice/Library\n" });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("docs/a.md:2: home path\n"), ran.stdout);
});

test("privacy check: a Claude project folder -Users-<name>- fails and names file:line", () => {
  const dir = tree({ "src/a.ts": "const dir = '~/.claude/projects/-Users-" + "alice-code';\n" });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("src/a.ts:1: home path\n"), ran.stdout);
});

test("privacy check: a Cyrillic line fails and names file:line", () => {
  const dir = tree({ "docs/a.md": `one\ntwo\n${String.fromCodePoint(0x43f, 0x440, 0x438)}\n` });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("docs/a.md:3: Cyrillic\n"), ran.stdout);
});

test("privacy check: an internal step id METER-<n> fails and names file:line", () => {
  const dir = tree({ "src/a.ts": "// see METER" + "-123\n" });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("src/a.ts:1: internal id\n"), ran.stdout);
});

test("privacy check: an internal step id MAIN-<n> fails and names file:line", () => {
  const dir = tree({ "docs/a.md": "as MAIN" + "-12 says\n" });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("docs/a.md:1: internal id\n"), ran.stdout);
});

test("privacy check: another repository of the maintainer's account fails and names file:line", () => {
  const dir = tree({ "docs/a.md": "clone github.com/OlehKarma" + "zyn/Meter\n" });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("docs/a.md:1: private repository\n"), ran.stdout);
});

test("privacy check: a workspace path fails and names file:line", () => {
  const dir = tree({ "docs/a.md": "see _work" + "space/standards/x.md\n" });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("docs/a.md:1: workspace path\n"), ran.stdout);
});

test("privacy check: the bare workspace word fails in CLAUDE.md and passes in a test", () => {
  const word = "_work" + "space";
  const dir = tree({
    "CLAUDE.md": `# law\nthe ${word} rules\n`,
    "tests/a.test.ts": `const name = "${word}";\n`,
  });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("CLAUDE.md:2: workspace path\n"), ran.stdout);
  assert.ok(!ran.stdout.includes("tests/a.test.ts"), ran.stdout);
});

test("privacy check: the public repository, its address and the maintainer's name pass", () => {
  const dir = tree({
    "docs/a.md": "made by Oleh Karmazyn, github.com/OlehKarmazyn\n",
    "docs/b.md": "github.com/OlehKarmazyn/corlecti-meter/issues and OlehKarmazyn/corlecti-meter#readme\n",
  });
  const ran = check([dir]);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
});

test("privacy check: another repository whose name starts like the public one fails", () => {
  const dir = tree({ "docs/a.md": "clone github.com/OlehKarma" + "zyn/meter-notes\n" });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("docs/a.md:1: private repository\n"), ran.stdout);
});

test("privacy check: the public name corlecti-meter passes, as an address, a clone and a sentence end", () => {
  const dir = tree({
    "docs/a.md":
      "github.com/OlehKarmazyn/corlecti-meter/issues and OlehKarmazyn/corlecti-meter#readme\n" +
      "git clone https://github.com/OlehKarmazyn/corlecti-meter.git, or see OlehKarmazyn/corlecti-meter.\n",
  });
  const ran = check([dir]);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
});

test("privacy check: a repository whose name only looks like the public one fails, in any case of the account or the name", () => {
  const owner = "OlehKarma" + "zyn";
  const names = [
    `${owner}/meter`,
    `${owner}/Corlecti-Meter-private`,
    `${owner}/corlecti-meter-private`,
    `${owner}/CORLECTI-METER-PRIVATE`,
    `${owner}/Corlecti-Meter`,
    `${owner}/corlecti-meter-notes`,
    `${owner}/Corlecti-Meter-Notes`,
    `${owner}/corlecti-meter_old`,
    `${owner}/corlecti-meter2`,
    `${owner}/corlecti-meter.private`,
    `${owner}/corlecti-`,
    `${owner.toLowerCase()}/corlecti-meter-private`,
    `${owner.toUpperCase()}/corlecti-meter-notes`,
  ];
  const dir = tree({ "docs/a.md": names.map((name) => `clone github.com/${name}\n`).join("") });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  for (const [i, name] of names.entries()) {
    assert.ok(ran.stdout.includes(`docs/a.md:${i + 1}: private repository\n`), `${name}\n${ran.stdout}`);
  }
});

test("privacy check: a live-looking Map key fails and names file:line", () => {
  const dir = tree({ "tests/a.test.ts": 'const key = "mmap_' + 'live1";\n' });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("tests/a.test.ts:1: Map key\n"), ran.stdout);
});

test("privacy check: the allowances pass", () => {
  const dir = tree({
    "docs/a.md":
      "a path /Users/you/x and /Users/you, a bare /Users/ and -Users-you-code\n" +
      "a Linux home /home/you/x, a test home /home/test, a regex /\\/Users\\//\n" +
      "a key mmap_test_fake, a word `mmap_` alone, an id 00000000-0000-4000-8000-000000000001\n",
    "tests/service/plugin-click.test.ts": `const label = "${String.fromCodePoint(0x43c, 0x435, 0x43d, 0x44e)}";\n`,
    "tests/sinks/datasets-client.test.ts": `const name = "${String.fromCodePoint(0x434, 0x430, 0x43d)}";\n`,
    LICENSE: "MIT License\n\nCopyright (c) 2026 Oleh Karmazyn and contributors\n",
    "tests/docs/public-files.test.ts":
      'assert.ok(license.includes("\\nCopyright (c) 2026 Oleh Karmazyn and contributors\\n"));\n',
  });
  const ran = check([dir]);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
});

test("privacy check: a board id of the owner's config fails, and the output does not hold it", () => {
  const id = "3f2a9c41-7b1e-4d2a-9e55-0c8b6d1f4a77";
  const home = homeWithConfig(JSON.stringify({ publish: { boardId: id } }));
  const dir = tree({ "docs/a.md": "fine\n", "tests/a.test.ts": `const board = "${id}";\n` });
  const ran = check([dir], home);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("tests/a.test.ts:1: private id\n"), ran.stdout);
  assert.ok(!(ran.stdout + ran.stderr).includes(id));
  assert.ok(!(ran.stdout + ran.stderr).includes(id.toUpperCase()));
});

test("privacy check: a UUID and an e-mail found in a --private folder fail, and the output holds neither", () => {
  const notes = mkdtempSync(join(tmpdir(), "meter-privacy-notes-"));
  mkdirSync(join(notes, "deep"));
  writeFileSync(
    join(notes, "deep", "brief.md"),
    "board 8d1c2b3a-1111-4abc-8def-123456789abc\nwrite to someone@private-notes.org\n",
  );
  const dir = tree({
    "docs/a.md": "board 8d1c2b3a-1111-4abc-8def-123456789abc\n",
    "docs/b.md": "mail someone@private-notes.org\n",
  });
  const ran = check(["--private", notes, dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("docs/a.md:1: private id\n"), ran.stdout);
  assert.ok(ran.stdout.includes("docs/b.md:1: private id\n"), ran.stdout);
  assert.ok(!(ran.stdout + ran.stderr).includes("8d1c2b3a"));
  assert.ok(!(ran.stdout + ran.stderr).includes("someone@"));
});

test("privacy check: the commit address and reserved example domains of a --private file are not private", () => {
  const authors = join(mkdtempSync(join(tmpdir(), "meter-privacy-authors-")), "authors");
  writeFileSync(
    authors,
    "71514991+OlehKarmazyn@users.noreply.github.com\nhello@corlecti.com\nt@example.test\nu@example.com\n",
  );
  const dir = tree({
    "docs/a.md":
      "by 71514991+OlehKarmazyn@users.noreply.github.com, hello@corlecti.com, t@example.test and u@example.com\n",
  });
  const ran = check(["--private", authors, dir]);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
});

test("privacy check: a --private path that is not there is named in a note", () => {
  const dir = tree({ "docs/a.md": "fine\n" });
  const missing = join(dir, "no-such-folder");
  const ran = check(["--private", missing, dir]);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.ok(ran.stdout.includes(`privacy-check: note: --private ${missing} is not there\n`), ran.stdout);
});

test("privacy check: an untracked file is not read", () => {
  const dir = tree({ "docs/a.md": "fine\n" });
  writeFileSync(join(dir, "notes.md"), "/Users/" + "alice\n");
  const ran = check([dir]);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
});

test("privacy check: a folder that is not a git work tree cannot be checked: exit 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-privacy-plain-"));
  const ran = check([dir]);
  assert.equal(ran.status, 2);
});

test("privacy check: ci.yml has a privacy job guarded to the public repository that runs the check", () => {
  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  const job = ci.slice(ci.indexOf("\n  privacy:\n"));
  assert.ok(ci.includes("\n  privacy:\n"), "a job named privacy");
  assert.match(
    job,
    /^ {4}if: github\.repository == 'OlehKarmazyn\/corlecti-meter' && !github\.event\.repository\.private$/m,
  );
  assert.match(job, /^ {4}runs-on: ubuntu-latest$/m);
  assert.match(job, /^ {6}- run: scripts\/privacy-check\.sh$/m);
});

/** Runs the pre-commit hook in `dir`, a tree that holds a copy of the check, as git does: from the top of the work tree. */
function hook(dir: string) {
  mkdirSync(join(dir, "scripts"), { recursive: true });
  copyFileSync(script, join(dir, "scripts", "privacy-check.sh"));
  return spawnSync("sh", [join(process.cwd(), ".githooks/pre-commit")], {
    cwd: dir,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: mkdtempSync(join(tmpdir(), "meter-privacy-home-")) },
  });
}

test("privacy check: the pre-commit hook prints nothing in a clean clone without the private folders", () => {
  const ran = hook(tree({ "docs/a.md": "fine\n" }));
  assert.deepEqual([ran.status, ran.stdout, ran.stderr], [0, "", ""]);
});

test("privacy check: the pre-commit hook stops a commit with a hit and shows the line", () => {
  const ran = hook(tree({ "docs/a.md": `see /Users/${"alice"}/notes\n` }));
  assert.equal(ran.status, 1);
  assert.ok(ran.stderr.includes("docs/a.md:1: home path\n"), ran.stderr);
});

test("privacy check: the pre-commit hook reads the private folders that are there", () => {
  const dir = tree({ "docs/a.md": "board 9a8b7c6d-1234-4321-9abc-0fedcba98765\n" });
  mkdirSync(join(dir, "plans"));
  writeFileSync(join(dir, "plans", "notes.md"), "9a8b7c6d-1234-4321-9abc-0fedcba98765\n");
  const ran = hook(dir);
  assert.equal(ran.status, 1);
  assert.ok(ran.stderr.includes("docs/a.md:1: private id\n"), ran.stderr);
});

/** Adds what is already in `dir` to its index. */
function track(dir: string, names: string[]): void {
  const ran = spawnSync("git", [...GIT, "-C", dir, "add", "--", ...names], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1" },
  });
  assert.equal(ran.status, 0, ran.stderr);
}

test("privacy check: a tracked symlink to a home path fails", () => {
  const dir = tree({ "docs/a.md": "fine\n" });
  symlinkSync(`/Users/${"alice"}/notes`, join(dir, "link"));
  track(dir, ["link"]);
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("link:1: home path\n"), ran.stdout);
});

test("privacy check: a binary file with a home path fails", () => {
  const dir = tree({ "docs/a.md": "fine\n" });
  writeFileSync(
    join(dir, "img.bin"),
    Buffer.concat([Buffer.from([0x89, 0, 1, 2, 0x0a]), Buffer.from(`/Users/${"alice"}/x`)]),
  );
  track(dir, ["img.bin"]);
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("img.bin:2: home path\n"), ran.stdout);
});

test("privacy check: a lower-case /users/<name> fails", () => {
  const dir = tree({ "docs/a.md": "path /users/" + "alice/x\n" });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("docs/a.md:1: home path\n"), ran.stdout);
});

test("privacy check: a JSON-escaped home path fails", () => {
  const dir = tree({ "tests/a.json": '{"cwd": "\\/Users\\/' + 'alice\\/code"}\n' });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("tests/a.json:1: home path\n"), ran.stdout);
});

test("privacy check: a Windows home path fails, with one or two backslashes", () => {
  const dir = tree({ "docs/a.md": "C:\\Users\\" + "alice\nC:\\\\Users\\\\" + "alice\n" });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("docs/a.md:1: home path\n"), ran.stdout);
  assert.ok(ran.stdout.includes("docs/a.md:2: home path\n"), ran.stdout);
});

test("privacy check: a Linux home of a real-looking name fails", () => {
  const dir = tree({ "docs/a.md": "path /home/" + "carol/x\n" });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("docs/a.md:1: home path\n"), ran.stdout);
});

test("privacy check: a macOS temp folder under /var fails", () => {
  const dir = tree({ "docs/a.md": "tmp /var/" + "folders/xy/T/meter\n" });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("docs/a.md:1: home path\n"), ran.stdout);
});

test("privacy check: a lower-case Claude project folder -users-<name>- fails", () => {
  const dir = tree({ "docs/a.md": "dir -users-" + "alice-code\n" });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("docs/a.md:1: home path\n"), ran.stdout);
});

test("privacy check: a tracked file name with a home path or Cyrillic fails", () => {
  const dir = tree({
    [`tests/fixtures/-Users-${"alice"}-code/a.jsonl`]: "{}\n",
    [`docs/${String.fromCodePoint(0x43f, 0x440, 0x438)}.md`]: "fine\n",
  });
  const ran = check([dir]);
  assert.equal(ran.status, 1);
  assert.match(ran.stdout, /a\.jsonl:0: home path in the file name\n/);
  assert.match(ran.stdout, /\.md"?:0: Cyrillic in the file name\n/);
});

test("privacy check: a private UUID written without dashes fails", () => {
  const notes = join(mkdtempSync(join(tmpdir(), "meter-privacy-notes-")), "notes.md");
  writeFileSync(notes, "board 4c3b2a19-0f1e-4d2c-8b7a-6e5d4c3b2a19\n");
  const dir = tree({ "docs/a.md": "board 4c3b2a190f1e4d2c8b7a6e5d4c3b2a19\n" });
  const ran = check(["--private", notes, dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("docs/a.md:1: private id\n"), ran.stdout);
  assert.ok(!(ran.stdout + ran.stderr).includes("4c3b2a19"));
});

test("privacy check: a --private-word fails wherever it appears, case ignored, and is not printed", () => {
  const dir = tree({ "docs/a.md": "fine\n", "src/a.ts": "const who = 'Zorblax';\n" });
  const ran = check(["--private-word", "zorblax", dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("src/a.ts:1: private id\n"), ran.stdout);
  assert.ok(!(ran.stdout + ran.stderr).toLowerCase().includes("zorblax"));
});

test("privacy check: the words of a private folder's private-words.txt are private words; # starts a comment", () => {
  const notes = mkdtempSync(join(tmpdir(), "meter-privacy-notes-"));
  writeFileSync(join(notes, "private-words.txt"), "# names of private maps\n\n  Zorblax \r\nquuxmap");
  const dir = tree({
    "docs/a.md": "names of private maps\n",
    "src/a.ts": "const map = 'zorblax/spend';\n",
    "src/b.ts": "QuuxMap\n",
  });
  const ran = check(["--private", notes, dir]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("src/a.ts:1: private id\n"), ran.stdout);
  assert.ok(ran.stdout.includes("src/b.ts:1: private id\n"), ran.stdout);
  assert.ok(ran.stdout.includes("privacy-check: 2 hit(s)"), ran.stdout);
  assert.ok(!(ran.stdout + ran.stderr).toLowerCase().includes("zorblax"));
});
