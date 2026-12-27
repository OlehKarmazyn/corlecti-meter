import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openStore } from "../../src/store/index.js";
import { INSTANCE_LOCK, withLock } from "../../src/store/lock.js";
import { validate } from "../contract/validate.js";
import { type Env, ingestFixtures, run, seedProject, tempEnv } from "./rollup-helpers.js";

// A Mac where Claude Code never ran: no `~/.claude`, or one without a transcript. Every command a new user tries says the
// same one line, and the menu bar file is written with `noLogs` so the title is not red.

const line = (env: Env): string =>
  `No Claude Code logs found at ${env.dir}/.claude. Use Claude Code once, then run \`meter sync\`.\n`;

const at = (env: Env, ...argv: string[]) => run([...argv, "--db", env.db, "--config", env.config], env);

const statusOf = (env: Env) => JSON.parse(readFileSync(join(env.dir, "status.json"), "utf8"));

test("no ~/.claude: ingest says the one line, exits 2 and creates no store", async () => {
  const env = tempEnv();
  assert.deepEqual(await at(env, "ingest"), { code: 2, out: "", err: line(env) });
  assert.deepEqual(await at(env, "ingest", "--dry-run"), { code: 2, out: "", err: line(env) });
  assert.equal(existsSync(env.db), false);
});

test("a ~/.claude with no transcript: ingest says the one line and exits 0, nothing failed", async () => {
  const env = tempEnv();
  mkdirSync(join(env.dir, ".claude", "projects"), { recursive: true });
  assert.deepEqual(await at(env, "ingest"), { code: 0, out: line(env), err: "" });
});

test("a ~/.claude with no transcript: ingest --json still prints its object", async () => {
  const env = tempEnv();
  mkdirSync(join(env.dir, ".claude"));
  const result = await at(env, "ingest", "--json");
  assert.equal(result.code, 0);
  assert.equal(JSON.parse(result.out).files, 0);
  assert.equal(result.err, line(env));
});

test("no logs and no store: query and report say the one line and exit 2", async () => {
  const env = tempEnv();
  assert.deepEqual(await at(env, "query"), { code: 2, out: "", err: line(env) });
  assert.deepEqual(await at(env, "report"), { code: 2, out: "", err: line(env) });
});

test("no logs and an empty store: query says the one line instead of a table of zeros", async () => {
  const env = tempEnv();
  mkdirSync(join(env.dir, ".claude"));
  await at(env, "ingest");
  assert.deepEqual(await at(env, "query"), { code: 2, out: "", err: line(env) });
});

test("no logs: dashboard writes the empty page (the menu's click needs one) and says the one line", async () => {
  const env = tempEnv();
  const out = join(env.dir, "d.html");
  const result = await at(env, "dashboard", "--out", out);
  assert.deepEqual(result, { code: 0, out: `wrote ${out}\n`, err: line(env) });
  assert.ok(existsSync(out));
});

test("logs that nothing has read yet: dashboard, query and report say what to run, not a store that is missing", async () => {
  const env = tempEnv();
  mkdirSync(join(env.dir, ".claude", "projects", "-work-alpha"), { recursive: true });
  writeFileSync(join(env.dir, ".claude", "projects", "-work-alpha", "s1.jsonl"), "");
  const said = "The logs are not read yet. Run `meter sync`, then this again.\n";
  const out = join(env.dir, "d.html");
  assert.deepEqual(await at(env, "query"), { code: 2, out: "", err: said });
  assert.deepEqual(await at(env, "report"), { code: 2, out: "", err: said });
  assert.deepEqual(await at(env, "dashboard", "--out", out), { code: 0, out: `wrote ${out}\n`, err: said });
  // a store that only `meter limits` made is no history either
  openStore(env.db).close();
  assert.deepEqual(await at(env, "query"), { code: 2, out: "", err: said });
});

test("logs that are being read for the first time: query says to wait", async () => {
  const env = tempEnv();
  mkdirSync(join(env.dir, ".claude", "projects", "-work-alpha"), { recursive: true });
  writeFileSync(join(env.dir, ".claude", "projects", "-work-alpha", "s1.jsonl"), "");
  await withLock(
    INSTANCE_LOCK,
    async () => {
      assert.deepEqual(await at(env, "query"), {
        code: 2,
        out: "",
        err: "The logs are being read for the first time. Run this again in a minute.\n",
      });
    },
    { dir: env.dir },
  );
});

test("a store that holds usage answers although ~/.claude is gone", async () => {
  const env = tempEnv();
  seedProject(env, "alpha", { tsUtc: "2026-10-09T09:00:00.000Z", input: 1_000_000 });
  const result = await at(env, "query", "--period", "today");
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /alpha/);
  assert.equal(result.err, "");
});

test("no ~/.claude: sync says the one line, still writes status.json with noLogs, and exits 2", async () => {
  const env = tempEnv();
  const result = await at(env, "sync");
  assert.equal(result.code, 2);
  assert.equal(result.err, line(env));
  const status = statusOf(env);
  assert.equal(status.noLogs, true);
  const schema = JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8"));
  assert.deepEqual(validate(schema, status), []);
  assert.ok(JSON.stringify(schema).includes('"noLogs"'), "the schema describes noLogs");
});

test("a ~/.claude with no transcript: sync exits 0 and status.json says noLogs", async () => {
  const env = tempEnv();
  mkdirSync(join(env.dir, ".claude"));
  const result = await at(env, "sync");
  assert.equal(result.code, 0, result.err);
  assert.ok(result.out.startsWith(line(env)), result.out);
  assert.equal(statusOf(env).noLogs, true);
});

test("noLogs is absent once a log was ever read, also when the folder is gone later", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  await at(env, "status");
  assert.equal("noLogs" in statusOf(env), false);
});

test("noLogs is absent for a claudeDir the config names itself: a wrong path stays an error", async () => {
  const env = tempEnv({ claudeDir: "/no/such/claude" });
  await at(env, "sync");
  assert.equal("noLogs" in statusOf(env), false);
});

test("noLogs is absent with a remote: its logs are the ones this Mac reads", async () => {
  const env = tempEnv({ remotes: [{ label: "pc", ssh: "pc" }] });
  await at(env, "status");
  assert.equal("noLogs" in statusOf(env), false);
});

test("the first transcript ends it: ingest counts it and query answers", async () => {
  const env = tempEnv();
  await at(env, "sync");
  const project = join(env.dir, ".claude", "projects", "-work-alpha");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "s.jsonl"), "");
  const ingest = await at(env, "ingest");
  assert.match(ingest.out, /^1 files read, /);
  assert.equal((await at(env, "query")).code, 0);
});

test("a store that `meter limits` alone made: dashboard, status and projects do not fail on its missing prices", async () => {
  const env = tempEnv();
  mkdirSync(join(env.dir, ".claude", "projects", "-work-alpha"), { recursive: true });
  writeFileSync(join(env.dir, ".claude", "projects", "-work-alpha", "s1.jsonl"), "");
  openStore(env.db).close();
  const said = "The logs are not read yet. Run `meter sync`, then this again.\n";
  const out = join(env.dir, "d.html");
  assert.deepEqual(await at(env, "dashboard", "--out", out), { code: 0, out: `wrote ${out}\n`, err: said });
  assert.ok(existsSync(out));
  assert.equal((await at(env, "dashboard", "--out", out, "--dry-run")).code, 0);
  assert.equal((await at(env, "status", "--out", join(env.dir, "status.json"))).code, 0);
  assert.deepEqual(statusOf(env).warnings, ["no store"]);
  const listed = await at(env, "projects");
  assert.deepEqual([listed.code, listed.err], [0, said]);
  assert.equal((await at(env, "projects", "--roots")).code, 0);
});
