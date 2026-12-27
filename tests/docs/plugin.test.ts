import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { doctorCommand } from "../../src/cli/doctor.js";
import { type Command, commands, main } from "../../src/cli/index.js";
import { setupCommand } from "../../src/cli/setup.js";
import type { Exec } from "../../src/secrets/index.js";
import { forbidden, machine, NVM_NODE, recorder } from "../service/helpers.js";

// The Claude Code plugin is the folder `skills/`; the marketplace that lists it is the repository. A skill is a text that an agent follows word by
// word, so every command, flag, check id and field it names is held against the program here.

const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const skill = (name: string): string => readFileSync(`skills/${name}/SKILL.md`, "utf8");
/** Every text of a skill: SKILL.md and the pages it links, not what it runs or fills in. */
const pages = (name: string): string =>
  readdirSync(`skills/${name}`)
    .filter((file) => file.endsWith(".md"))
    .map((file) => readFileSync(`skills/${name}/${file}`, "utf8"))
    .join("\n");
const SKILLS = ["ask", "doctor", "setup"];
const MANIFEST = "skills/.claude-plugin/plugin.json";

test("plugin: the manifest names corlecti-meter with the version of the npm package", () => {
  const manifest = json(MANIFEST);
  assert.equal(manifest.name, "corlecti-meter");
  assert.equal(manifest.version, json("package.json").version);
  assert.equal(manifest.license, "MIT");
  assert.equal(manifest.repository, "https://github.com/OlehKarmazyn/corlecti-meter");
});

test("plugin: the marketplace lists one plugin, the folder skills/, under one name and with no second version", () => {
  const market = json(".claude-plugin/marketplace.json");
  assert.equal(market.name, "corlecti-meter");
  assert.equal(market.owner.name, "Oleh Karmazyn");
  assert.equal(market.plugins.length, 1);
  assert.equal(market.plugins[0].name, json(MANIFEST).name);
  assert.equal(market.plugins[0].source, "./skills");
  assert.equal(market.plugins[0].version, undefined);
});

test("plugin: it carries skills and nothing that runs by itself", () => {
  const manifest = json(MANIFEST);
  assert.deepEqual(Object.keys(manifest).sort(), [
    "author",
    "description",
    "displayName",
    "homepage",
    "keywords",
    "license",
    "name",
    "repository",
    "skills",
    "version",
  ]);
  assert.equal(manifest.skills, "./");
  assert.deepEqual(readdirSync("skills").sort(), [".claude-plugin", ...SKILLS]);
});

test("plugin: each skill is named as its folder, short, with its triggers in the description, and grants itself no tool", () => {
  for (const name of SKILLS) {
    const text = skill(name);
    const head = text.match(/^---\n(.*?)\n---\n/s)?.[1] ?? "";
    assert.match(head, new RegExp(`^name: ${name}$`, "m"));
    assert.match(head, /Corlecti Meter/);
    assert.match(head, /Use it when/);
    assert.ok(head.length < 1024, `${name}: the head has ${head.length} characters`);
    assert.doesNotMatch(head, /allowed-tools/);
    assert.ok(text.split("\n").length <= 150, `${name}: ${text.split("\n").length} lines`);
  }
});

// Claude Code runs npm in a plugin folder that holds a package.json with a lock file: with the repository root as the plugin a
// person would get its 118 MB of development tools.
test("plugin: its folder has no package.json and no lock file, so installing it downloads no npm package", () => {
  const root = json(".claude-plugin/marketplace.json").plugins[0].source;
  assert.ok(existsSync(`${root}/.claude-plugin/plugin.json`), root);
  assert.equal(existsSync(`${root}/package.json`), false);
  assert.equal(existsSync(`${root}/package-lock.json`), false);
});

/** The pieces of code in a Markdown text: each line of a fence, and each inline span. */
function code(text: string): string[] {
  const found: string[] = [];
  let fenced = false;
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    else if (fenced) found.push(line.trim());
    else for (const span of line.matchAll(/`([^`]+)`/g)) found.push(span[1] as string);
  }
  return found;
}

/** What is wrong with the `corlecti-meter` commands of a text, against the commands of the program. */
function wrongCommands(text: string): string[] {
  const wrong: string[] = [];
  for (const piece of code(text)) {
    for (const call of piece.split(/[|;&]+/).map((part) => part.trim())) {
      if (!call.startsWith("corlecti-meter ")) continue;
      const words = call.split(/\s+/).slice(1);
      if (words[0] === "--version") continue;
      const named = commands
        .filter((command) => command.name.every((word, i) => words[i] === word))
        .sort((a, b) => b.name.length - a.name.length)[0];
      if (named === undefined) {
        wrong.push(`no command: ${piece}`);
        continue;
      }
      const flags = ["db", "config", "json", "dry-run", ...Object.keys((named as Command).flags ?? {})];
      for (const word of words) {
        if (word.startsWith("--") && !flags.includes(word.slice(2))) wrong.push(`no flag ${word}: ${piece}`);
      }
    }
  }
  return wrong;
}

/** Flags of other programs that a skill may name; `--keep-names` is the one of `skills/ask/fill.mjs`. */
const FOREIGN = ["--cask", "--install", "--keep-names", "--prefix", "--version"];

/** Every flag of a text that no command of the program has. */
function wrongFlags(text: string): string[] {
  const known = new Set([
    ...FOREIGN,
    ...["db", "config", "json", "dry-run", ...commands.flatMap((c) => Object.keys(c.flags ?? {}))].map(
      (name) => `--${name}`,
    ),
  ]);
  return [...new Set(text.match(/(?<![\w-])--[a-z][a-z-]*/g) ?? [])].filter((flag) => !known.has(flag));
}

test("plugin: every command and flag a skill names is one the program has", () => {
  for (const name of SKILLS) {
    assert.deepEqual(wrongCommands(pages(name)), [], name);
    assert.deepEqual(wrongFlags(pages(name)), [], name);
  }
});

test("plugin: a command or flag the program lacks is found (negative control)", () => {
  assert.deepEqual(wrongCommands("run `corlecti-meter heal`"), ["no command: corlecti-meter heal"]);
  assert.deepEqual(wrongCommands("```sh\ncorlecti-meter doctor --fix\n```"), [
    "no flag --fix: corlecti-meter doctor --fix",
  ]);
  assert.deepEqual(wrongFlags("give `--keep-chat 90`"), ["--keep-chat"]);
});

/** A Mac where Claude Code has run once. */
function mac() {
  const m = machine();
  writeFileSync(join(m.dist, "statusline.js"), "// the entry\n");
  mkdirSync(join(m.home, ".claude", "projects", "-work-alpha"), { recursive: true });
  writeFileSync(join(m.home, ".claude", "projects", "-work-alpha", "s1.jsonl"), "");
  return m;
}

/** Runs `argv` of setup or doctor on that Mac; no program is started unless `exec` is given. */
async function run(m: ReturnType<typeof mac>, argv: string[], exec: Exec = forbidden) {
  const deps = {
    exec,
    nodePath: NVM_NODE,
    distDir: m.dist,
    pluginSource: m.plugin,
    uid: 501,
    wait: async () => {},
    applications: [],
    managedSettings: join(m.home, "managed.json"),
    fetch: async () => {
      throw new Error("fetch must not be called");
    },
  };
  let out = "";
  let err = "";
  const io = {
    out: (text: string) => {
      out += text;
    },
    err: (text: string) => {
      err += text;
    },
    env: { HOME: m.home, USER: "tester" },
  };
  const code = await main(argv, io, [setupCommand(deps), doctorCommand(deps)]);
  return { code, out, err };
}

/** The ids in the first column of the table under `heading`. */
function tableIds(text: string, heading: string): string[] {
  const section = text.slice(text.indexOf(`\n${heading}\n`)).split(/\n#+ /)[1] ?? "";
  return [...section.matchAll(/^\| `([a-z-]+)` \|/gm)].map((row) => row[1] as string);
}

test("plugin: the doctor skill explains every check of `doctor`, and no other", async () => {
  const { out } = await run(mac(), ["doctor", "--dry-run", "--json"]);
  const ids = JSON.parse(out).checks.map((check: { id: string }) => check.id);
  assert.deepEqual(tableIds(skill("doctor"), "## The checks").sort(), ids.sort());
});

test("plugin: the setup skill says how to leave out every change that can be left out, and no other", async () => {
  const m = mac();
  const flags =
    "--where folder --dir ~/figures --limits yes --notify yes --keep-chats 90 --job yes --menu-bar yes";
  const { out } = await run(m, ["setup", "--dry-run", "--json", ...flags.split(" ")]);
  const can = JSON.parse(out)
    .changes.filter((change: { canLeaveOut: boolean }) => change.canLeaveOut)
    .map((change: { id: string }) => change.id);
  assert.deepEqual(tableIds(skill("setup"), "## 5. Show the changes, get one yes").sort(), can.sort());
});

test("plugin: the line that applies in the setup skill answers everything", async () => {
  const line = code(skill("setup")).find((piece) => /^corlecti-meter setup --where .* --yes$/.test(piece));
  assert.ok(line, "the skill has the line");
  const argv = line.replace("corlecti-meter ", "").replace("--yes", "--dry-run --json").split(" ");
  const { code: exit, out, err } = await run(mac(), argv);
  assert.equal(exit, 0, err);
  assert.deepEqual(JSON.parse(out).missing, []);
});

test("plugin: the fields the setup skill reads are in the output of the dry run", async () => {
  const text = skill("setup");
  const { out } = await run(mac(), ["setup", "--dry-run", "--json"]);
  const plan = JSON.parse(out);
  for (const field of ["checks", "questions", "answers", "changes", "notes"]) {
    assert.ok(text.includes(`\`${field}\``), `the skill names ${field}`);
    assert.ok(field in plan, field);
  }
  for (const field of ["title", "text", "options", "suggested"]) {
    assert.ok(text.includes(`\`${field}\``), `the skill names ${field}`);
    assert.ok(field in plan.questions[0], field);
  }
  for (const field of ["what", "paths", "canLeaveOut"]) {
    assert.ok(text.includes(`\`${field}\``), `the skill names ${field}`);
    assert.ok(field in plan.changes[0], field);
  }
});

test("plugin: the commands of board.md are the ones `setup` prints when it has no key", async () => {
  const fence =
    readFileSync("skills/setup/board.md", "utf8").match(
      /```sh\n([^`]*read -rs CORLECTI_MAP_KEY[^`]*)```/,
    )?.[1] ?? "";
  const m = mac();
  const flags = "--where map --limits no --notify no --keep-chats leave --job no --menu-bar no --yes";
  const { out } = await run(m, ["setup", ...flags.split(" ")], recorder(({ file }) => file !== "git").exec);
  const lines = fence.trim().split("\n");
  assert.equal(lines.length, 4);
  for (const line of lines) {
    assert.ok(out.includes(`  ${line.trim().replace(/^corlecti-meter /, "meter ")}\n`), `${line}\n${out}`);
  }
});

test("plugin: what an issue gets from the doctor skill is ids and states, with no path, name or key", async () => {
  const piece = code(skill("doctor")).find((line) => line.includes("| node -p "));
  assert.ok(piece, "the skill has the line");
  const script = piece.match(/node -p '([^']+)'/)?.[1] as string;
  const { out } = await run(mac(), ["doctor", "--dry-run", "--json"]);
  const printed = new Function("require", `return ${script}`)(() => ({ readFileSync: () => out })) as string;
  assert.match(printed, /^logs ok\n/);
  for (const line of printed.split("\n")) assert.match(line, /^[a-z-]+ (ok|fix|info)$/);
});

test("plugin: the skills run nothing as root, turn on no usage endpoint and publish nothing", () => {
  for (const name of SKILLS) {
    for (const piece of code(pages(name))) {
      assert.doesNotMatch(piece, /^sudo ./, name);
      assert.doesNotMatch(piece, /oauthUsage true/, name);
      assert.doesNotMatch(piece, /corlecti-meter publish(?! --dry-run)/, name);
    }
  }
});

test("plugin: the skills link the public repository by its new name", () => {
  for (const name of SKILLS) {
    const repositories = [...pages(name).matchAll(/OlehKarmazyn\/([A-Za-z0-9_-]+)/g)].map((hit) => hit[1]);
    assert.ok(repositories.length > 0, name);
    assert.deepEqual([...new Set(repositories)], ["corlecti-meter"], name);
  }
});

/** Every name of a field in a schema, and every word a field can hold. */
function namesIn(schema: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) for (const one of schema) namesIn(one, found);
  else if (typeof schema === "object" && schema !== null) {
    for (const [key, value] of Object.entries(schema)) {
      if (key === "properties") for (const name of Object.keys(value)) found.add(name);
      if (key === "enum") for (const word of value) found.add(String(word));
      namesIn(value, found);
    }
  }
  return found;
}

const SHAPES = ["period", "session", "status", "waiting", "window"];

/** The code spans of a text that look like a field, `use.points` or `agents`, and are none of any output. */
function wrongFields(text: string): string[] {
  const known = new Set(SHAPES.flatMap((name) => [...namesIn(json(`src/contract/${name}.v1.schema.json`))]));
  const commandWords = new Set(["meter", ...commands.flatMap((command) => command.name)]);
  return code(text)
    .filter((piece) => /^[a-z]\w*(\.[a-z]\w*)*$/i.test(piece) && !/\.(html|mjs|json|md)$/.test(piece))
    .filter((piece) => !commandWords.has(piece) && !SKILLS.includes(piece))
    .filter((piece) => !piece.split(".").every((part) => known.has(part)));
}

test("plugin: every field the ask skill names is one that an output has", () => {
  assert.deepEqual(wrongFields(skill("ask")), []);
  assert.deepEqual(wrongFields("`use.points`, `use.guilt`, `wasted_usd`"), ["use.guilt", "wasted_usd"]);
});

test("plugin: the ask skill sends each question to its command", () => {
  const text = skill("ask");
  for (const command of [
    "corlecti-meter window",
    "corlecti-meter window --at 13:00",
    "corlecti-meter window --list",
    "corlecti-meter session current",
    "corlecti-meter session 1a2b3c4d",
    "corlecti-meter session 1a2b3c4d --calls",
    "corlecti-meter waiting",
    "corlecti-meter query --period last7 --by project",
    "corlecti-meter status --dry-run",
  ]) {
    assert.ok(code(text).includes(command), command);
  }
});

test("plugin: the ask skill runs one command that writes, and that is ingest", () => {
  const writers = /^(sync|limits|publish|(un)?install|setup|reprice|restore|dashboard)$/;
  const run = code(skill("ask")).flatMap((piece) => piece.match(/^corlecti-meter ([a-z]+)/)?.[1] ?? []);
  assert.deepEqual(
    run.filter((name) => writers.test(name)),
    [],
  );
  assert.ok(run.includes("ingest"));
  for (const piece of code(skill("ask"))) {
    if (/^corlecti-meter status/.test(piece)) assert.match(piece, /--dry-run/);
  }
});

test("plugin: the ask skill judges nobody's work", () => {
  // the three words stand in it once, in the line that keeps them out of an answer
  const lines = skill("ask")
    .split("\n")
    .filter((line) => /wasted|inefficient|mistake/i.test(line));
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0] as string, /"wasted", "inefficient" and "mistake"/);
});

test("plugin: setup and doctor send a question about use to ask, and ask sends theirs to them", () => {
  const head = (name: string): string => skill(name).split("\n---\n")[0] as string;
  assert.match(head("doctor"), /the skill ask\b/);
  assert.match(head("setup"), /the skill ask\b/);
  assert.match(head("ask"), /the skill doctor\b/);
  assert.match(head("ask"), /the skill setup\b/);
});

test("plugin: what lists the skills names all three", () => {
  assert.match(json(".claude-plugin/marketplace.json").description, /three skills, setup, doctor and ask/);
  const packed = readFileSync("scripts/pack-smoke.sh", "utf8");
  for (const file of ["SKILL.md", "page.html", "fill.mjs"]) {
    assert.ok(packed.includes(`package/skills/ask/${file}`), file);
  }
});
