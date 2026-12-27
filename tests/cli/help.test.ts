import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { run, tempEnv } from "./rollup-helpers.js";

// What a person who does not know the words is told: `--help`, a mistyped flag, a mistyped setting.

test("help: a command whose arguments cannot be guessed names its words and one example", async () => {
  const env = tempEnv();
  for (const command of ["query", "menubar", "projects", "config get", "config set", "limits record"]) {
    const result = await run([...command.split(" "), "--help"], env);
    assert.match(result.out, new RegExp(`^example: meter ${command}`, "m"), command);
  }
  assert.match((await run(["query", "--help"], env)).out, /today, last7, last30 or activity/);
});

test("help: an unknown flag is two lines with a pointer to --help", async () => {
  const result = await run(["query", "--perod", "today"], tempEnv());
  assert.deepEqual(result, {
    code: 2,
    out: "",
    err: "unknown flag --perod\nIts words and flags: meter query --help\n",
  });
});

test("help: an unknown setting names the nearest one", async () => {
  const env = tempEnv();
  const got = await run(["config", "get", "timezon", "--config", env.config], env);
  assert.match(got.err, /Did you mean timezone\?/);
  const set = await run(["config", "set", "limits.enable", "true", "--config", env.config], env);
  assert.match(set.err, /Did you mean limits\.enabled\?/);
});

test("help: an unknown key of the config file names the nearest one", async () => {
  const env = tempEnv({ planPriceUSD: 100 });
  const result = await run(["config", "get", "--config", env.config], env);
  assert.equal(result.code, 2);
  assert.match(result.err, /config\.planPriceUSD: unknown key\. Did you mean planPriceUsd\?/);
});

/** GitHub's anchor of a heading: lower case, punctuation dropped, each space a hyphen. */
const anchorOf = (heading: string): string =>
  heading
    .replace(/`/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");

const filesUnder = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });

test("help: every anchor of this repository that the program prints is a heading of that document", () => {
  const link =
    /github\.com\/OlehKarmazyn\/corlecti-meter(?:\/blob\/main\/([A-Za-z0-9_./-]+))?#([a-z0-9_-]+)/g;
  let found = 0;
  for (const file of [...filesUnder("src"), ...filesUnder("swiftbar")]) {
    for (const [, path = "README.md", anchor] of readFileSync(file, "utf8").matchAll(link)) {
      const headings = [...readFileSync(path, "utf8").matchAll(/^#{1,6}\s+(.*)$/gm)].map((m) =>
        anchorOf(m[1] as string),
      );
      assert.ok(headings.includes(anchor as string), `${file}: ${path}#${anchor}`);
      found += 1;
    }
  }
  assert.ok(found > 0);
});

test("help: the first word of a command of two lists the commands under it", async () => {
  const env = tempEnv();
  const asked = await run(["config", "--help"], env);
  assert.equal(asked.code, 0);
  assert.equal(asked.err, "");
  assert.match(asked.out, /^usage: meter config <command>/);
  for (const name of ["config get", "config set", "config boards"]) {
    assert.match(asked.out, new RegExp(`^ {2}meter ${name} +[a-z]`, "m"));
  }
  assert.doesNotMatch(asked.out, /meter doctor|meter notify/);
  // alone it is no command: the same words, as an error
  const alone = await run(["notify"], env);
  assert.equal(alone.code, 2);
  assert.equal(alone.out, "");
  assert.match(alone.err, /^usage: meter notify <command>[\s\S]*^ {2}meter notify test +[a-z]/m);
});

test("help: config set names every key that takes a number", async () => {
  const { out } = await run(["config", "set", "--help"], tempEnv());
  for (const key of ["planPriceUsd", "limits.notify.speedPoints", "service.intervalSeconds"]) {
    assert.ok(out.includes(key), key);
  }
});
