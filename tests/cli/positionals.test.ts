import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Command, commands, main } from "../../src/cli/index.js";
import { publishCommand } from "../../src/cli/publish.js";

interface Result {
  code: number;
  out: string;
  err: string;
}

async function run(argv: string[], dir: string, registry?: Command[]): Promise<Result> {
  let out = "";
  let err = "";
  const io = {
    out: (text: string) => {
      out += text;
    },
    err: (text: string) => {
      err += text;
    },
    env: { HOME: dir, METER_LOCK_DIR: dir },
  };
  const code = registry ? await main(argv, io, registry) : await main(argv, io);
  return { code, out, err };
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "meter-positionals-"));
}

test("a stray word after a command that takes none exits 2 and the command does not run", async () => {
  let ran = false;
  const quiet: Command = {
    name: ["quiet"],
    flags: {},
    run() {
      ran = true;
      return 0;
    },
  };
  const result = await run(["quiet", "dry-run"], tempDir(), [quiet]);
  assert.equal(result.code, 2);
  assert.match(result.err, /unexpected argument "dry-run"/);
  assert.equal(ran, false);
});

test("every registered command refuses a stray word with exit 2 and names it", async () => {
  for (const command of commands) {
    const dir = tempDir();
    const result = await run([...command.name, "stray"], dir);
    assert.equal(result.code, 2, `meter ${command.name.join(" ")} stray`);
    assert.match(result.err, /unexpected argument "stray"/, `meter ${command.name.join(" ")} stray`);
    assert.equal(result.out, "", `meter ${command.name.join(" ")} stray printed on stdout`);
  }
});

test("a stray word after a flag with its value is still refused", async () => {
  const dir = tempDir();
  const result = await run(["query", "--period", "2026-09", "2026-09"], dir);
  assert.equal(result.code, 2);
  assert.match(result.err, /unexpected argument "2026-09"/);
});

test("`meter query 2026-09` exits 2 instead of silently answering for the current month", async () => {
  const result = await run(["query", "2026-09", "--json"], tempDir());
  assert.equal(result.code, 2);
  assert.equal(result.out, "");
});

test("`meter publish dry-run` (forgotten dashes) exits 2 and sends nothing to the board", async () => {
  const dir = tempDir();
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ publish: { boardId: "board-1" } }));
  let calls = 0;
  const publish = publishCommand({
    fetch: async () => {
      calls += 1;
      throw new Error("the network must not be touched");
    },
    readKey: async () => "mmap_test_fake",
  });
  const result = await run(["publish", "dry-run", "--config", config, "--db", join(dir, "m.db")], dir, [
    publish,
  ]);
  assert.equal(result.code, 2);
  assert.match(result.err, /unexpected argument "dry-run"/);
  assert.equal(calls, 0);
});

test("a command that declares one positional receives it, a second one is refused", async () => {
  const seen: string[][] = [];
  const open: Command = {
    name: ["open"],
    flags: {},
    positionals: 1,
    run(ctx) {
      seen.push(ctx.args);
      return 0;
    },
  };
  assert.equal((await run(["open", "a"], tempDir(), [open])).code, 0);
  assert.deepEqual(seen, [["a"]]);
  const refused = await run(["open", "a", "b"], tempDir(), [open]);
  assert.equal(refused.code, 2);
  assert.match(refused.err, /unexpected argument "b"/);
  assert.equal(seen.length, 1);
});
