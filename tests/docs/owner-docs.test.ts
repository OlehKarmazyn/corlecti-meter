import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { commands } from "../../src/cli/index.js";

// What the owner is told to type, and the reference of every config key, are checked like code: the sentences
// below are the ones an owner follows, so a rewrite that loses a step fails here, next to `scripts/check-docs.sh`.

const collapse = (text: string): string => text.replace(/\s+/g, " ");
const read = (path: string): string => collapse(readFileSync(path, "utf8"));

test("docs/configuration.md reads the key without a shell history line and says why", () => {
  const page = read("docs/configuration.md");
  assert.ok(page.includes("read -rs CORLECTI_MAP_KEY && export CORLECTI_MAP_KEY"));
  assert.ok(!page.includes("export CORLECTI_MAP_KEY=<"), "no command that puts the key on the command line");
  assert.match(page, /shell history/);
});

test("docs/public-board.md seats a key under -a public before map init --target public", () => {
  const section = read("docs/public-board.md");
  assert.ok(section.length > 200);
  const seat = section.indexOf("-a public -T /usr/bin/security -w");
  const init = section.indexOf("map init --target public --board-name");
  const again = section.indexOf("-a public -T /usr/bin/security -w", seat + 1);
  const projects = section.indexOf("projects public add");
  assert.ok(seat !== -1 && init !== -1 && again !== -1 && projects !== -1, section);
  assert.ok(
    seat < init && init < again && again < projects,
    "seat, init, seat again, projects, in that order",
  );
  assert.match(section, /may create boards/);
  assert.match(section, /seated on that board/);
  assert.match(section, /[Aa] Map key is shown once/);
  assert.match(section, /`CORLECTI_MAP_KEY` is refused/);
  assert.ok(section.includes("--parent"));
});

test("docs/security.md says that -T /usr/bin/security lets any process of the same user read the key silently", () => {
  const security = read("docs/security.md");
  assert.match(security, /any process of the same macOS user read the key silently from the login Keychain/);
  assert.match(security, /the login session/);
});

test("docs/README.md has one row for every command, and names no other", () => {
  const page = readFileSync("docs/README.md", "utf8");
  const names = commands.map((command) => command.name.join(" ")).sort((a, b) => b.length - a.length);
  const rows = [...page.matchAll(/^\| `meter ([^`]+)` \|/gm)].map((row) => row[1] as string);
  // the longest name wins, as in the CLI: `limits record <percent>` is not a row of `limits`
  const named = rows.map((row) => names.find((name) => row === name || row.startsWith(`${name} `)) ?? row);
  assert.deepEqual(named.sort(), [...names].sort());
});

// every key the schema accepts, found in the arrays of string literals of src/config/schema.ts
function schemaKeys(): Set<string> {
  const source = readFileSync("src/config/schema.ts", "utf8");
  const keys = new Set<string>(["name"]);
  for (const array of source.matchAll(/\[\s*("[A-Za-z]+"(?:\s*,\s*"[A-Za-z]+")*)\s*,?\s*\]/g)) {
    for (const word of (array[1] as string).matchAll(/"([A-Za-z]+)"/g)) keys.add(word[1] as string);
  }
  return keys;
}

function documentedKeys(): string[] {
  const doc = readFileSync("docs/configuration.md", "utf8");
  return [...doc.matchAll(/^\| `([A-Za-z.[\]]+)` \|/gm)].map((row) => row[1] as string);
}

test("docs/configuration.md exists and the README links to it", () => {
  assert.ok(existsSync("docs/configuration.md"));
  assert.ok(read("README.md").includes("(docs/configuration.md)"));
});

test("docs/configuration.md has a row for every key of src/config/schema.ts", () => {
  const words = new Set(
    documentedKeys().flatMap((key) => key.split(/[.[\]]+/).filter((part) => part !== "")),
  );
  const missing = [...schemaKeys()].filter((key) => !words.has(key));
  assert.deepEqual(missing, []);
});

test("docs/configuration.md names no key that src/config/schema.ts lacks", () => {
  const known = schemaKeys();
  const unknown = documentedKeys().filter((key) =>
    key.split(/[.[\]]+/).some((part) => part !== "" && !known.has(part)),
  );
  assert.deepEqual(unknown, []);
});

test("the scan of schema.ts finds every key the loader accepts (the control of the two tests above)", () => {
  const known = schemaKeys();
  for (const key of [
    "dbPath",
    "statusPath",
    "appDir",
    "lockDir",
    "claudeDir",
    "timezone",
    "hostLabel",
    "aliases",
    "sources",
    "publish",
    "service",
    "planPriceUsd",
    "claudeCode",
    "enabled",
    "intervalSeconds",
    "swiftbarPluginDir",
    "name",
    "boardId",
    "url",
    "projects",
    "byHour",
  ]) {
    assert.ok(known.has(key), `the scan of schema.ts finds ${key}`);
  }
});
