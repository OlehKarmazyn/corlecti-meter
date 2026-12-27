import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

// The positive and negative control of `scripts/check-docs.sh`. The script is aimed at a temp tree
// of documents (its CLI table and the embedded agent doc come from this repository's `dist/`, so `npm run build` comes first).

const AGENT_DOC = readFileSync("docs/how-agents-read-the-map.md", "utf8");

/** A minimal tree the script accepts: every required document, a claim with its test, a valid command in a fence. */
function validTree(): Record<string, string> {
  return {
    "README.md": [
      "# Corlecti Meter",
      "",
      "Clone it with `git clone <REPO_URL>` and read [the claims](docs/security.md#claims).",
      "",
      "```sh",
      "node dist/cli.js doctor --dry-run",
      "meter publish --dry-run",
      "```",
      "",
      "The key travels only in the Authorization header. <!-- claim: key-header-only -->",
      "",
    ].join("\n"),
    "SECURITY.md": "# Security policy\n\nReport a problem on the issue page of <REPO_URL>.\n",
    "CONTRIBUTING.md": "# Contributing\n\nRun the gate first.\n",
    LICENSE: "MIT License\n\nCopyright (c) 2026 Corlecti\n",
    "CHANGELOG.md": "# Changelog\n\n## Unreleased\n\n- first line\n",
    "docs/architecture.md": "# Architecture\n",
    "docs/data-model.md": "# Data model\n",
    "docs/contract-period-v1.md": "# Contract\n",
    "docs/change-the-map-layout.md": "# Change the map layout\n",
    "docs/add-a-source.md": "# Add a source\n",
    "docs/add-a-sink.md": "# Add a sink\n",
    "docs/security.md": securityDoc("the key is only in the header"),
    "docs/troubleshooting.md": "# Troubleshooting\n",
    "docs/how-agents-read-the-map.md": AGENT_DOC,
    "tests/sample.test.ts": 'test("the key is only in the header", () => {});\n',
  };
}

function securityDoc(title: string): string {
  return [
    "# Security",
    "",
    "## Claims",
    "",
    "| claim | what is claimed | enforced by |",
    "|---|---|---|",
    `| key-header-only | The key is sent in the Authorization header and nowhere else. | \`tests/sample.test.ts\` "${title}" |`,
    "",
  ].join("\n");
}

function check(files: Record<string, string>): { code: number | null; out: string; err: string } {
  const root = mkdtempSync(join(tmpdir(), "check-docs-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  assert.ok(existsSync("dist/cli/index.js"), "run `npm run build` first: check-docs.sh reads dist/");
  const run = spawnSync("/bin/bash", ["scripts/check-docs.sh", root], { encoding: "utf8" });
  return { code: run.status, out: run.stdout, err: run.stderr };
}

test("check-docs: a minimal valid tree passes and says the one placeholder it allows", () => {
  const run = check(validTree());
  assert.equal(run.code, 0, run.err);
  assert.match(run.out, /^check-docs: ok \(/m);
  assert.match(run.out, /<REPO_URL> is the one placeholder allowed: 1 in README\.md/);
  assert.match(run.out, /1 claims\)/);
});

test("check-docs: a relative link to a file that does not exist fails and names file and line", () => {
  const tree = validTree();
  tree["README.md"] += "\n[gone](docs/gone.md)\n";
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(run.err, /^README\.md:\d+: link target docs\/gone\.md does not exist$/m);
});

test("check-docs: an unknown flag in a code block fails", () => {
  const tree = validTree();
  tree["README.md"] += "\n```sh\nmeter publish --nope\n```\n";
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(run.err, /^README\.md:\d+: unknown flag --nope for `meter publish`/m);
});

test("check-docs: a second URL placeholder fails; <REPO_URL> stays the only one", () => {
  const tree = validTree();
  tree["README.md"] += "\nSee <OTHER_URL>.\n";
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(run.err, /^README\.md:\d+: placeholder <OTHER_URL>: <REPO_URL> is the only one allowed$/m);
});

test("check-docs: an agent doc copy that differs by one byte from the embedded text fails", () => {
  const changed = AGENT_DOC.replace("Read in this order", "Read in this ordeR");
  assert.notEqual(changed, AGENT_DOC);
  assert.equal(changed.length, AGENT_DOC.length);
  const tree = validTree();
  tree["docs/how-agents-read-the-map.md"] = changed;
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(run.err, /^docs\/how-agents-read-the-map\.md: the agent doc differs from ROOT_BODY/m);
});

test("check-docs: a sentence that says never, with no claim tag, fails", () => {
  const tree = validTree();
  tree["README.md"] += "\nThe meter never sends your prompts.\n";
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(
    run.err,
    /^README\.md:\d+: "The meter never sends your prompts\." says "never" without a claim/m,
  );
});

test("check-docs: a claim row whose test title is not in the test file fails", () => {
  const tree = validTree();
  tree["docs/security.md"] = securityDoc("a title that no test has");
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(
    run.err,
    /claim "key-header-only": the title "a title that no test has" is not found in tests\/sample\.test\.ts/,
  );
});

// The three checks of a project skill (`checkSkill`, run on every folder of `.claude/skills/` that holds a SKILL.md). The control is `skillTree()`: the valid tree plus a
// CLAUDE.md with a Structure block, a SKILL.md that names every directory of it, the three references and the files they cite.

const SKILL = ".claude/skills/meter-dev";
const SKILL_MD = `${SKILL}/SKILL.md`;
const ROUTING_MD = `${SKILL}/references/routing.md`;
const PRACTICES_MD = `${SKILL}/references/practices.md`;
const ISSUES_MD = `${SKILL}/references/issues.md`;

function skillTree(): Record<string, string> {
  return {
    ...validTree(),
    "CLAUDE.md": [
      "# Project law",
      "",
      "## Structure",
      "```",
      "src/cli/        commands",
      "pricing/        price tables",
      "docs/           for humans and agents",
      "```",
      "",
      "## Security",
      "",
      "The key is read from the Keychain and is never written to a file, a log or an error message.",
      "",
    ].join("\n"),
    [SKILL_MD]: [
      "# Skill",
      "",
      "| I need to change | Go to |",
      "|---|---|",
      "| a command | `src/cli/` |",
      "| a price | `pricing/` |",
      "| a document | `docs/` |",
      "",
      "Details: `references/routing.md`.",
      "",
    ].join("\n"),
    [ROUTING_MD]: "# Routing\n\n## src/cli/\n\nThe table of commands is `commands` in `src/cli/index.ts`.\n",
    [PRACTICES_MD]: "# Practices\n\n- 2026-10-10 — a technique.\n",
    [ISSUES_MD]: "# Issues\n\n- 2026-10-10 — an oddity.\n",
    "src/cli/index.ts": "export const commands = [];\n",
    "pricing/anthropic.json": "{}\n",
  };
}

/** Replaces `from` by `to` in one file of a tree; fails the test when the text is not there (a mutation that changed nothing proves nothing). */
function replaceIn(tree: Record<string, string>, path: string, from: string, to: string): void {
  const text = tree[path];
  if (text === undefined || !text.includes(from))
    assert.fail(`${path} does not contain ${JSON.stringify(from)}`);
  tree[path] = text.replace(from, to);
}

test("check-docs skill: a tree with CLAUDE.md and a skill that names every Structure directory passes, and the pair is checked", () => {
  const run = check(skillTree());
  assert.equal(run.code, 0, run.err);
  assert.match(run.out, /^check-docs: ok \(/m);
  assert.match(run.out, /, 1 symbols,/);
  assert.doesNotMatch(run.out, /CLAUDE\.md is not in this tree/);
});

test("check-docs skill: a Structure directory that no backtick span of SKILL.md names fails and names SKILL.md and the directory", () => {
  const tree = skillTree();
  replaceIn(tree, SKILL_MD, "| a document | `docs/` |\n", "");
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(
    run.err,
    /^\.claude\/skills\/meter-dev\/SKILL\.md: `docs\/` is a directory of the Structure in CLAUDE\.md that no backtick span of this file names/m,
  );
});

test("check-docs skill: a file under the directory names the directory", () => {
  const tree = skillTree();
  replaceIn(tree, SKILL_MD, "`src/cli/`", "`src/cli/index.ts`");
  const run = check(tree);
  assert.equal(run.code, 0, run.err);
});

test("check-docs skill: a directory written without backticks does not count", () => {
  const tree = skillTree();
  replaceIn(tree, SKILL_MD, "| a document | `docs/` |", "| a document | docs/ |");
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(run.err, /^\.claude\/skills\/meter-dev\/SKILL\.md: `docs\/` is a directory of the Structure/m);
});

test("check-docs skill: src/pricing/ does not name pricing/", () => {
  const tree = skillTree();
  tree["src/pricing/table.ts"] = "export {};\n";
  replaceIn(tree, SKILL_MD, "`pricing/`", "`src/pricing/`");
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(
    run.err,
    /^\.claude\/skills\/meter-dev\/SKILL\.md: `pricing\/` is a directory of the Structure/m,
  );
});

test("check-docs skill: without CLAUDE.md the Structure check is skipped with a note", () => {
  const tree = skillTree();
  delete tree["CLAUDE.md"];
  replaceIn(tree, SKILL_MD, "| a document | `docs/` |\n", "");
  const run = check(tree);
  assert.equal(run.code, 0, run.err);
  assert.match(
    run.out,
    /^note: CLAUDE\.md is not in this tree: the Structure directories are not checked against SKILL\.md$/m,
  );
});

test("check-docs skill: a CLAUDE.md with no Structure code block fails and names CLAUDE.md", () => {
  const tree = skillTree();
  tree["CLAUDE.md"] = "# Project law\n\n## Security\n\nThe key stays in the Keychain.\n";
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(
    run.err,
    /^CLAUDE\.md: no `Structure` code block: the routing table of the skill cannot be checked against it$/m,
  );
});

test("check-docs skill: a skill folder without SKILL.md fails", () => {
  const tree = skillTree();
  delete tree[SKILL_MD];
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(run.err, /^\.claude\/skills\/meter-dev: the skill has no SKILL\.md$/m);
});

test("check-docs skill: a line of CLAUDE.md copied into practices.md fails and names file, line and the CLAUDE.md line", () => {
  const tree = skillTree();
  tree[PRACTICES_MD] +=
    "The key is read from the Keychain and is never written to a file, a log or an error message.\n";
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(
    run.err,
    /^\.claude\/skills\/meter-dev\/references\/practices\.md:4: this line is line 12 of CLAUDE\.md: link CLAUDE\.md instead of restating it$/m,
  );
});

test("check-docs skill: a line of CLAUDE.md copied into issues.md fails", () => {
  const tree = skillTree();
  tree[ISSUES_MD] +=
    "The key is read from the Keychain and is never written to a file, a log or an error message.\n";
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(
    run.err,
    /^\.claude\/skills\/meter-dev\/references\/issues\.md:4: this line is line 12 of CLAUDE\.md/m,
  );
});

test("check-docs skill: the copy is caught behind a list marker and an indent", () => {
  const tree = skillTree();
  tree[PRACTICES_MD] +=
    "  - The key is read from the Keychain and is never written to a file, a log or an error message.\n";
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(
    run.err,
    /^\.claude\/skills\/meter-dev\/references\/practices\.md:4: this line is line 12 of CLAUDE\.md/m,
  );
});

test("check-docs skill: a shared line of 60 characters fails", () => {
  const line = "The store is the only place in this repository with any SQL.";
  assert.equal(line.length, 60);
  const tree = skillTree();
  tree["CLAUDE.md"] += `${line}\n`;
  tree[PRACTICES_MD] += `${line}\n`;
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(
    run.err,
    /^\.claude\/skills\/meter-dev\/references\/practices\.md:4: this line is line 13 of CLAUDE\.md/m,
  );
});

test("check-docs skill: a shared line of 59 characters passes", () => {
  const line = "The store is the only place in this repository with any SQL";
  assert.equal(line.length, 59);
  const tree = skillTree();
  tree["CLAUDE.md"] += `${line}\n`;
  tree[PRACTICES_MD] += `${line}\n`;
  const run = check(tree);
  assert.equal(run.code, 0, run.err);
});

test("check-docs skill: a symbol that is not in the file SKILL.md names fails", () => {
  const tree = skillTree();
  tree[SKILL_MD] += "\nThe registry is `ghostSymbol` in `src/cli/index.ts`.\n";
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(
    run.err,
    /^\.claude\/skills\/meter-dev\/SKILL\.md:\d+: `ghostSymbol` is not found in `src\/cli\/index\.ts`$/m,
  );
});

test("check-docs skill: a symbol that is not in the file routing.md names fails", () => {
  const tree = skillTree();
  tree[ROUTING_MD] += "\nThe registry is `ghostSymbol` in `src/cli/index.ts`.\n";
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(
    run.err,
    /^\.claude\/skills\/meter-dev\/references\/routing\.md:\d+: `ghostSymbol` is not found in `src\/cli\/index\.ts`$/m,
  );
});

test("check-docs: a picture named by its raw.githubusercontent.com address has to be a file of the tree", () => {
  const raw = "https://raw.githubusercontent.com/OlehKarmazyn/corlecti-meter/main";
  const good = validTree();
  good["README.md"] += `\n<img src="${raw}/docs/security.md" alt="there">\n`;
  assert.equal(check(good).code, 0);
  const bad = validTree();
  bad["README.md"] += `\n<img src="${raw}/docs/img/gone.png" alt="gone">\n`;
  const said = check(bad);
  assert.equal(said.code, 1);
  assert.match(said.err, /^README\.md:\d+: the picture docs\/img\/gone\.png does not exist$/m);
});

test("check-docs: a broken link in docs/artifact/README.md fails and names file and line", () => {
  const tree = validTree();
  tree["docs/artifact/README.md"] = "# Artifact kit\n\n[gone](tables.gone.json)\n";
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(run.err, /docs\/artifact\/README\.md:3: /);
});

test("check-docs: a broken link in skills/<name>/SKILL.md fails and names file and line", () => {
  const tree = validTree();
  tree["skills/setup/SKILL.md"] = "# Setup\n\n[gone](../../docs/gone.md)\n";
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(run.err, /skills\/setup\/SKILL\.md:3: /);
});

test("check-docs: a path under .claude-plugin/ that does not exist fails and names file and line", () => {
  const tree = validTree();
  tree["CONTRIBUTING.md"] = "# Contributing\n\nSee `.claude-plugin/gone.json`.\n";
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(run.err, /CONTRIBUTING\.md:3: /);
});

test("check-docs skill: every skill folder is checked; a dead path in a second skill fails and names it", () => {
  const tree = skillTree();
  tree[".claude/skills/another/SKILL.md"] = [
    "# Another skill",
    "",
    "| I need to change | Go to |",
    "|---|---|",
    "| a command | `src/cli/` |",
    "| a price | `pricing/` |",
    "| a document | `docs/` |",
    "| a gone file | `src/cli/gone.ts` |",
    "",
  ].join("\n");
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(run.err, /^\.claude\/skills\/another\/SKILL\.md:8: `src\/cli\/gone\.ts` does not exist$/m);
  assert.doesNotMatch(run.err, /^\.claude\/skills\/meter-dev\//m);
});

test("check-docs: a command of two words has its own flags: `limits record` takes --resets, `limits` does not", () => {
  const good = validTree();
  good["README.md"] += "\n```sh\nmeter limits record 42 --resets 2026-12-24T09:00:00Z\n```\n";
  assert.equal(check(good).code, 0, check(good).err);
  const bad = validTree();
  bad["README.md"] += "\n```sh\nmeter limits --resets 2026-12-24T09:00:00Z\n```\n";
  assert.match(check(bad).err, /unknown flag --resets for `meter limits`/);
});

test("check-docs: `corlecti-meter` is the CLI too: an unknown flag after it fails", () => {
  const tree = validTree();
  tree["README.md"] += "\n```sh\ncorlecti-meter doctor --bogus\n```\n";
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(run.err, /^README\.md:\d+: unknown flag --bogus for `meter doctor`/m);
});

test("check-docs: a dead link in CONTRIBUTING.md fails and names file and line", () => {
  const tree = validTree();
  tree["CONTRIBUTING.md"] += "\n[gone](docs/gone.md)\n";
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(run.err, /^CONTRIBUTING\.md:\d+: link target docs\/gone\.md does not exist$/m);
});

test("check-docs: CONTRIBUTING.md is a required document", () => {
  const tree = validTree();
  delete tree["CONTRIBUTING.md"];
  const run = check(tree);
  assert.equal(run.code, 1);
  assert.match(run.err, /^CONTRIBUTING\.md: this document is missing$/m);
});
