import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

// `scripts/export-public.sh` stages the public tree: the allowlisted paths of HEAD, `private` dropped from package.json,
// checked by `scripts/privacy-check.sh`, then one commit by `Oleh Karmazyn <71514991+OlehKarmazyn@users.noreply.github.com>` dated at the source commit's
// time in +0000. Each test builds a source repository in a temp folder that holds a copy of the two scripts, and runs the
// copy (`--no-gate`: the gate of a fixture tree is not the point here). Every child gets a temp HOME.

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
const PACKAGE = {
  name: "corlecti-meter",
  version: "0.1.0",
  private: true,
  description: "A meter.",
  license: "MIT",
  scripts: { gate: "true" },
};

function git(dir: string, args: string[], env: Record<string, string> = {}): string {
  const ran = spawnSync("git", [...GIT, "-C", dir, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", ...env },
  });
  assert.equal(ran.status, 0, ran.stderr);
  return ran.stdout.trim();
}

function write(dir: string, name: string, text: string): void {
  mkdirSync(dirname(join(dir, name)), { recursive: true });
  writeFileSync(join(dir, name), text);
}

/** Commits everything in `dir` at 2026-12-01 10:00 +0300 (07:00 UTC). */
function commitAll(dir: string, message: string): void {
  git(dir, ["add", "--all"]);
  git(dir, ["commit", "-q", "-m", message], {
    GIT_AUTHOR_DATE: "2026-12-01T10:00:00+0300",
    GIT_COMMITTER_DATE: "2026-12-01T10:00:00+0300",
  });
}

/** A source repository with every allowlisted and every known private path, committed once. */
function source(): string {
  const dir = mkdtempSync(join(tmpdir(), "meter-export-src-"));
  git(dir, ["init", "-q", "-b", "main"]);
  mkdirSync(join(dir, "scripts"));
  for (const name of ["export-public.sh", "privacy-check.sh"]) {
    copyFileSync(join(process.cwd(), "scripts", name), join(dir, "scripts", name));
    chmodSync(join(dir, "scripts", name), 0o755);
  }
  write(dir, "src/cli.ts", "export const cli = 1;\n");
  write(dir, "tests/cli.test.ts", "// a test\n");
  write(dir, "swiftbar/plugin.sh", "#!/bin/sh\n");
  write(dir, "pricing/anthropic.json", "{}\n");
  write(dir, "fonts/a.woff2", "a font\n");
  write(dir, "docs/architecture.md", "# Architecture\n");
  write(dir, "docs/history.md", "# History\n\n- an internal line\n");
  write(dir, "skills/setup/SKILL.md", "# Setup\n");
  write(dir, ".claude-plugin/plugin.json", "{}\n");
  write(dir, ".github/workflows/ci.yml", "name: ci\n");
  write(dir, ".githooks/pre-commit", "#!/bin/sh\n");
  write(dir, ".claude/skills/meter-dev/SKILL.md", "# Dev\n");
  write(dir, ".claude/skills/corlecti-meter/SKILL.md", "# Owner\n");
  for (const name of [
    "README.md",
    "SECURITY.md",
    "CONTRIBUTING.md",
    "CHANGELOG.md",
    "CLAUDE.md",
    "AGENTS.md",
  ]) {
    write(dir, name, `# ${name}\n`);
  }
  write(dir, "LICENSE", "MIT License\n");
  write(dir, "THIRD_PARTY_NOTICES", "A notice\n");
  write(dir, "package.json", `${JSON.stringify(PACKAGE, null, 2)}\n`);
  write(dir, "package-lock.json", "{}\n");
  write(dir, "biome.json", "{}\n");
  write(dir, "tsconfig.json", "{}\n");
  write(dir, ".gitignore", "node_modules/\n.runs/\n");
  write(dir, "tasks/brief.md", "# A brief\n");
  write(dir, "design/decision.md", "# A decision\n");
  write(dir, "plans/steps.md", "# Steps\n");
  commitAll(dir, "the source");
  return dir;
}

function exportRun(
  src: string,
  args: string[],
  home = mkdtempSync(join(tmpdir(), "meter-export-home-")),
  path = process.env.PATH,
) {
  return spawnSync("bash", [join(src, "scripts", "export-public.sh"), ...args], {
    encoding: "utf8",
    cwd: tmpdir(),
    env: { PATH: path, HOME: home },
  });
}

const outDir = (): string => join(mkdtempSync(join(tmpdir(), "meter-export-out-")), "public-tree");

/** Whether the folder is a git repository with a commit. */
function hasCommit(dir: string): boolean {
  return (
    spawnSync("git", ["-C", dir, "rev-parse", "--verify", "-q", "HEAD"], { encoding: "utf8" }).status === 0
  );
}

test("export: --dry-run lists every file that would go and every excluded path, and writes nothing", () => {
  const src = source();
  const out = outDir();
  const ran = exportRun(src, ["--dry-run", "--out", out]);
  assert.equal(ran.status, 0, ran.stderr);
  assert.ok(ran.stdout.includes("would export: src/cli.ts\n"), ran.stdout);
  assert.ok(ran.stdout.includes("would export: scripts/export-public.sh\n"), ran.stdout);
  assert.ok(ran.stdout.includes("would export: .claude-plugin/plugin.json\n"), ran.stdout);
  assert.ok(ran.stdout.includes("excluded: docs/history.md\n"), ran.stdout);
  assert.ok(ran.stdout.includes("excluded: tasks/brief.md\n"), ran.stdout);
  assert.ok(ran.stdout.includes("excluded: .claude/skills/corlecti-meter/SKILL.md\n"), ran.stdout);
  assert.ok(
    ran.stdout.endsWith("dry run: 26 files would go, 5 tracked paths excluded; nothing written\n"),
    ran.stdout,
  );
  assert.equal(existsSync(out), false);
});

test("export: a clean source gives exactly one commit by the maintainer at the source time in +0000", () => {
  const src = source();
  const out = outDir();
  const ran = exportRun(src, ["--no-gate", "--out", out]);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.equal(git(out, ["rev-list", "--count", "HEAD"]), "1");
  assert.equal(
    git(out, ["log", "-1", "--format=%an <%ae>|%cn <%ce>|%ad|%cd|%s", "--date=raw"]),
    "Oleh Karmazyn <71514991+OlehKarmazyn@users.noreply.github.com>|Oleh Karmazyn <71514991+OlehKarmazyn@users.noreply.github.com>|1796108400 +0000|1796108400 +0000|Corlecti Meter 0.1.0",
  );
  assert.ok(ran.stdout.includes("gate: SKIPPED\n"), ran.stdout);
  assert.match(
    ran.stdout,
    /\nexport: 26 files, \d+ KB, commit [0-9a-f]{40} by Oleh Karmazyn <71514991\+OlehKarmazyn@users\.noreply\.github\.com> at 2026-12-01T07:00:00Z, source [0-9a-f]{40}, private literals checked \d+, gate SKIPPED\n$/,
  );
  assert.equal(git(out, ["status", "--porcelain"]), "");
});

test("export: package.json loses private and is otherwise equal, key order kept", () => {
  const src = source();
  const out = outDir();
  assert.equal(exportRun(src, ["--no-gate", "--out", out]).status, 0);
  const { private: _dropped, ...rest } = PACKAGE;
  assert.equal(readFileSync(join(out, "package.json"), "utf8"), `${JSON.stringify(rest, null, 2)}\n`);
});

test("export: no private path reaches the tree", () => {
  const src = source();
  const out = outDir();
  assert.equal(exportRun(src, ["--no-gate", "--out", out]).status, 0);
  const files = git(out, ["ls-tree", "-r", "--name-only", "HEAD"]).split("\n");
  for (const path of ["tasks/", "design/", "plans/", ".claude/skills/corlecti-meter/", "docs/history.md"]) {
    assert.ok(!files.some((file) => file.startsWith(path)), path);
  }
  assert.ok(files.includes(".claude/skills/meter-dev/SKILL.md"));
  assert.ok(files.includes("docs/architecture.md"));
});

test("export: two runs of the same source give the same commit", () => {
  const src = source();
  const out = outDir();
  assert.equal(exportRun(src, ["--no-gate", "--out", out]).status, 0);
  const first = git(out, ["rev-parse", "HEAD"]);
  assert.equal(exportRun(src, ["--no-gate", "--out", out]).status, 0);
  assert.equal(git(out, ["rev-parse", "HEAD"]), first);
});

test("export: a planted home path exits 1 and leaves no commit", () => {
  const src = source();
  write(src, "docs/architecture.md", "# Architecture\n\nThe store: /Users/" + "alice/Library\n");
  commitAll(src, "a leak");
  const out = outDir();
  const ran = exportRun(src, ["--no-gate", "--out", out]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("docs/architecture.md:3: home path\n"), ran.stdout);
  assert.equal(hasCommit(out), false);
});

test("export: a planted Cyrillic line exits 1 and leaves no commit", () => {
  const src = source();
  write(src, "src/cli.ts", `export const cli = '${String.fromCodePoint(0x43f, 0x440, 0x438)}';\n`);
  commitAll(src, "a leak");
  const out = outDir();
  const ran = exportRun(src, ["--no-gate", "--out", out]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("src/cli.ts:1: Cyrillic\n"), ran.stdout);
  assert.equal(hasCommit(out), false);
});

test("export: a board id of the owner's config exits 1, leaves no commit and is not printed", () => {
  const id = "5b7e0d2c-4f1a-4e8b-a3c9-2d6f8e1b0a44";
  const home = mkdtempSync(join(tmpdir(), "meter-export-home-"));
  mkdirSync(join(home, ".config", "corlecti-meter"), { recursive: true });
  writeFileSync(
    join(home, ".config", "corlecti-meter", "config.json"),
    JSON.stringify({ publish: { boardId: id } }),
  );
  const src = source();
  write(src, "tests/cli.test.ts", `const board = "${id}";\n`);
  commitAll(src, "a leak");
  const out = outDir();
  const ran = exportRun(src, ["--no-gate", "--out", out], home);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("tests/cli.test.ts:1: private id\n"), ran.stdout);
  assert.ok(!(ran.stdout + ran.stderr).includes(id));
  assert.equal(hasCommit(out), false);
});

test("export: an id from a private folder of the source exits 1", () => {
  const src = source();
  write(src, "tasks/brief.md", "# A brief\n\nboard 9a8b7c6d-1234-4321-9abc-0fedcba98765\n");
  write(src, "docs/architecture.md", "# Architecture\n\nboard 9a8b7c6d-1234-4321-9abc-0fedcba98765\n");
  commitAll(src, "a leak");
  const out = outDir();
  const ran = exportRun(src, ["--no-gate", "--out", out]);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("docs/architecture.md:3: private id\n"), ran.stdout);
  assert.equal(hasCommit(out), false);
});

test("export: a tracked path in neither list exits 2 and names it", () => {
  const src = source();
  write(src, "notes.txt", "a new top-level file\n");
  commitAll(src, "a new file");
  const out = outDir();
  const ran = exportRun(src, ["--no-gate", "--out", out]);
  assert.equal(ran.status, 2);
  assert.match(ran.stderr, /notes\.txt/);
  assert.equal(existsSync(out), false);
});

test("export: an allowlisted path missing from HEAD exits 2 and names it", () => {
  const src = source();
  git(src, ["rm", "-q", "-r", "swiftbar"]);
  commitAll(src, "no swiftbar");
  const out = outDir();
  const ran = exportRun(src, ["--no-gate", "--out", out]);
  assert.equal(ran.status, 2);
  assert.match(ran.stderr, /swiftbar/);
  assert.equal(existsSync(out), false);
});

test("export: an uncommitted change under the allowlist exits 2", () => {
  const src = source();
  write(src, "src/cli.ts", "export const cli = 2;\n");
  const out = outDir();
  const ran = exportRun(src, ["--no-gate", "--out", out]);
  assert.equal(ran.status, 2);
  assert.match(ran.stderr, /src\/cli\.ts/);
  assert.equal(existsSync(out), false);
});

test("export: an out folder holding somebody else's files is left untouched: exit 2", () => {
  const src = source();
  const out = outDir();
  mkdirSync(out);
  writeFileSync(join(out, "mine.txt"), "keep me\n");
  const ran = exportRun(src, ["--no-gate", "--out", out]);
  assert.equal(ran.status, 2);
  assert.equal(readFileSync(join(out, "mine.txt"), "utf8"), "keep me\n");
});

test("export: an out repository with a commit by somebody else is left untouched: exit 2", () => {
  const src = source();
  const out = outDir();
  mkdirSync(out);
  git(out, ["init", "-q"]);
  write(out, "mine.txt", "keep me\n");
  commitAll(out, "mine");
  const head = git(out, ["rev-parse", "HEAD"]);
  const ran = exportRun(src, ["--no-gate", "--out", out]);
  assert.equal(ran.status, 2);
  assert.equal(git(out, ["rev-parse", "HEAD"]), head);
  assert.equal(readFileSync(join(out, "mine.txt"), "utf8"), "keep me\n");
});

test("export: --onto a clone of the public repository adds one commit on top of its history", () => {
  const src = source();
  const first = outDir();
  assert.equal(exportRun(src, ["--no-gate", "--out", first]).status, 0);
  const firstSha = git(first, ["rev-parse", "HEAD"]);
  const clone = join(mkdtempSync(join(tmpdir(), "meter-export-clone-")), "meter");
  const cloned = spawnSync("git", ["clone", "-q", first, clone], { encoding: "utf8" });
  assert.equal(cloned.status, 0, cloned.stderr);
  write(src, "src/cli.ts", "export const cli = 2;\n");
  rmSync(join(src, "docs/architecture.md"));
  commitAll(src, "the next version");
  const out = outDir();
  const ran = exportRun(src, ["--no-gate", "--onto", clone, "--out", out]);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.equal(git(out, ["rev-list", "--count", "HEAD"]), "2");
  assert.equal(git(out, ["rev-parse", "HEAD~1"]), firstSha);
  assert.equal(readFileSync(join(out, "src/cli.ts"), "utf8"), "export const cli = 2;\n");
  assert.equal(existsSync(join(out, "docs/architecture.md")), false);
  assert.equal(
    git(out, ["log", "-1", "--format=%an <%ae>"]),
    "Oleh Karmazyn <71514991+OlehKarmazyn@users.noreply.github.com>",
  );
});

test("export: --onto refuses when the public repository holds a merged change, names it, and --carried goes on", () => {
  const src = source();
  const first = outDir();
  assert.equal(exportRun(src, ["--no-gate", "--out", first]).status, 0);
  const clone = join(mkdtempSync(join(tmpdir(), "meter-export-clone-")), "meter");
  const cloned = spawnSync("git", ["clone", "-q", first, clone], { encoding: "utf8" });
  assert.equal(cloned.status, 0, cloned.stderr);
  write(clone, "src/cli.ts", "export const cli = 'fixed by a stranger';\n");
  commitAll(clone, "Fix the cli (#7)");
  write(src, "README.md", "# The next version\n");
  commitAll(src, "the next version");
  const out = outDir();

  const refused = exportRun(src, ["--no-gate", "--onto", clone, "--out", out]);
  assert.equal(refused.status, 2, refused.stdout + refused.stderr);
  assert.ok(refused.stderr.includes("Fix the cli (#7)"), refused.stderr);
  assert.ok(refused.stderr.includes("--carried"), refused.stderr);
  assert.equal(existsSync(out), false);

  const carried = exportRun(src, ["--no-gate", "--onto", clone, "--carried", "--out", out]);
  assert.equal(carried.status, 0, carried.stdout + carried.stderr);
  assert.equal(git(out, ["rev-list", "--count", "HEAD"]), "3");
});

/** The shell of one step of release.yml, as GitHub runs it (`bash -e`). */
function stepOf(name: string): string {
  const lines = readFileSync(".github/workflows/release.yml", "utf8").split("\n");
  const at = lines.indexOf(`      - name: ${name}`);
  assert.notEqual(at, -1, `release.yml has the step ${name}`);
  assert.equal(lines[at + 1], "        run: |");
  const body: string[] = [];
  for (const line of lines.slice(at + 2)) {
    if (line.trim() !== "" && !line.startsWith("          ")) break;
    body.push(line.slice(10));
  }
  return body.join("\n");
}

/**
 * Runs a step for the tag v0.1.0 with a fake `npm` that knows the version `published` and a fake `gh` that has a release of the
 * tag or not; returns the commands it saw.
 */
function runStep(name: string, published: string, released = false): string {
  const dir = mkdtempSync(join(tmpdir(), "meter-release-"));
  write(
    dir,
    "bin/npm",
    `#!/bin/sh\necho "npm $*" >> "${dir}/calls"\nif [ "$1" = view ]; then\n  case "$2" in *@${published}) echo "${published}" ;; *) exit 1 ;; esac\nfi\n`,
  );
  write(
    dir,
    "bin/gh",
    `#!/bin/sh\necho "gh $*" >> "${dir}/calls"\nif [ "$2" = view ]; then exit ${released ? 0 : 1}; fi\n`,
  );
  chmodSync(join(dir, "bin/npm"), 0o755);
  chmodSync(join(dir, "bin/gh"), 0o755);
  writeFileSync(join(dir, "calls"), "");
  const ran = spawnSync("bash", ["-e", "-c", stepOf(name)], {
    cwd: dir,
    encoding: "utf8",
    env: {
      PATH: `${join(dir, "bin")}:${process.env.PATH}`,
      HOME: dir,
      GITHUB_REF_NAME: "v0.1.0",
      GITHUB_STEP_SUMMARY: join(dir, "summary"),
    },
  });
  assert.equal(ran.status, 0, ran.stderr);
  return readFileSync(join(dir, "calls"), "utf8");
}

const STAGE = "Stage, unless this version is on npm already";
const RELEASE = "A release, or a draft until npm has the version";

test("export: release.yml stages nothing for a version npm already has", () => {
  assert.equal(runStep(STAGE, "0.1.0"), "npm view corlecti-meter@0.1.0 version\n");
});

test("export: release.yml stages a version npm does not have, for a person to approve", () => {
  assert.equal(
    runStep(STAGE, "0.0.9"),
    "npm view corlecti-meter@0.1.0 version\nnpm stage publish ./corlecti-meter-0.1.0.tgz\n",
  );
});

test("export: release.yml makes a GitHub release of a version that is on npm, and a draft of one that waits", () => {
  const create = "gh release create v0.1.0 --verify-tag --title 0.1.0 --notes-file release-notes.md";
  assert.ok(runStep(RELEASE, "0.1.0").endsWith(`${create} --draft=false\n`));
  assert.ok(runStep(RELEASE, "0.0.9").endsWith(`${create} --draft=true\n`));
});

test("export: release.yml, run again, publishes the draft once npm has the version, and never takes a release back", () => {
  assert.ok(runStep(RELEASE, "0.1.0", true).endsWith("gh release edit v0.1.0 --draft=false\n"));
  assert.ok(runStep(RELEASE, "0.0.9", true).endsWith("gh release view v0.1.0\n"));
});

test("export: the notes of a release are the changelog of its version alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-notes-"));
  writeFileSync(
    join(dir, "CHANGELOG.md"),
    "# Changelog\n\n## [Unreleased]\n\n- later\n\n## [0.1.0] - 2026-12-28\n\n- this one\n\n## [0.0.9] - 2026-12-01\n\n- before\n",
  );
  const env = { PATH: process.env.PATH, GITHUB_REF_NAME: "v0.1.0" };
  const step = stepOf("The notes of this version, from the changelog");
  assert.equal(spawnSync("bash", ["-e", "-c", step], { cwd: dir, env }).status, 0);
  assert.equal(readFileSync(join(dir, "release-notes.md"), "utf8").trim(), "- this one");
});

test("export: the user name of this machine is a private word: exit 1, no commit, not printed", () => {
  // a made-up user: the script leaves a short or generic name out ("runner" on CI), so the machine's own would not do
  const name = "wilhelmina";
  const bin = mkdtempSync(join(tmpdir(), "meter-export-bin-"));
  writeFileSync(join(bin, "id"), `#!/bin/sh\necho ${name}\n`, { mode: 0o755 });
  const src = source();
  write(src, "docs/architecture.md", `# Architecture\n\nby ${name}\n`);
  commitAll(src, "a leak");
  const out = outDir();
  const ran = exportRun(src, ["--no-gate", "--out", out], undefined, `${bin}:${process.env.PATH}`);
  assert.equal(ran.status, 1);
  assert.ok(ran.stdout.includes("docs/architecture.md:3: private id\n"), ran.stdout);
  assert.equal(hasCommit(out), false);
});

test("export: CODE_OF_CONDUCT.md is optional: exported when the source has it", () => {
  const src = source();
  write(src, "CODE_OF_CONDUCT.md", "# Code of conduct\n");
  commitAll(src, "a code of conduct");
  const out = outDir();
  const ran = exportRun(src, ["--no-gate", "--out", out]);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.ok(git(out, ["ls-files"]).split("\n").includes("CODE_OF_CONDUCT.md"));
});
