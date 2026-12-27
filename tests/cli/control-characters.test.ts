import assert from "node:assert/strict";
import { test } from "node:test";
import type { Command } from "../../src/cli/index.js";
import { main } from "../../src/cli/index.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { openStore, upsertRequests } from "../../src/store/index.js";
import { recordFile } from "../../src/store/sources.js";
import { type Env, run, tempEnv } from "./rollup-helpers.js";

// A folder may be named anything, and a cloned repository brings its own names. A control character in one is printed as
// `\u001b`: seen by the reader, not obeyed by the terminal, and it does not break a line of a table.

const NAME = "app\u001b]0;gone\u0007\nx\u009b31m";
const SHOWN = "app\\u001b]0;gone\\u0007\\u000ax\\u009b31m";

function seed(env: Env): void {
  const store = openStore(env.db);
  ensurePricingVersion(store);
  upsertRequests(store, [
    {
      tsUtc: "2026-10-08T10:00:00.000Z",
      tool: "claude_code",
      sessionId: "s",
      model: "claude-opus-5-5",
      messageId: "msg_1",
      requestKey: "req_1",
      input: 1_000_000,
      projectRoot: `/work/${NAME}`,
      cwd: `/work/${NAME}`,
    },
  ]);
  recordFile(store, { path: "/logs/s.jsonl", size: 1, mtime: 1 });
  store.close();
}

for (const args of [
  ["query", "--period", "2026-10"],
  ["query", "--period", "2026-10", "--by", "folder"],
  ["report", "--period", "2026-10"],
  ["projects", "--roots"],
]) {
  test(`meter ${args.join(" ")} shows the control characters of a folder name and sends none to the terminal`, async () => {
    const env = tempEnv();
    seed(env);
    const result = await run([...args, "--db", env.db, "--config", env.config], env);
    assert.equal(result.code, 0, result.err);
    assert.doesNotMatch(result.out, /[^\P{Cc}\n]/u);
    assert.ok(
      result.out.includes(args[0] === "report" ? SHOWN.replace(/[\\\]]/g, "\\$&") : SHOWN),
      result.out,
    );
  });
}

test("--json keeps the name as it is: the escape is JSON's own", async () => {
  const env = tempEnv();
  seed(env);
  const args = [
    "query",
    "--period",
    "2026-10",
    "--by",
    "folder",
    "--json",
    "--db",
    env.db,
    "--config",
    env.config,
  ];
  const result = await run(args, env);
  assert.doesNotMatch(result.out, /[^\P{Cc}\n]/u);
  assert.equal(JSON.parse(result.out).folders[0].folders[0].folder, NAME);
});

test("an error that repeats a name is printed the same way", async () => {
  const failing: Command = {
    name: ["fail"],
    flags: {},
    config: false,
    run() {
      throw new Error("cannot read /work/a\u001b[31mb");
    },
  };
  let err = "";
  const io = { out: () => {}, err: (text: string) => (err += text), env: { HOME: "/nonexistent" } };
  assert.equal(await main(["fail"], io, [failing]), 1);
  assert.equal(err, "error: cannot read /work/a\\u001b[31mb\n");
});
