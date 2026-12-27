import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { SUMMARIES } from "../../src/cli/help.js";
import { type Command, type CommandContext, commands, main } from "../../src/cli/index.js";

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
  return mkdtempSync(join(tmpdir(), "meter-cli-"));
}

test("unknown command exits 2 and prints usage on stderr", async () => {
  const result = await run(["frobnicate"], tempDir());
  assert.equal(result.code, 2);
  assert.match(result.err, /unknown command/);
  assert.match(result.err, /usage/i);
});

test("no command prints the help on stdout and exits 0", async () => {
  const result = await run([], tempDir());
  assert.equal(result.code, 0);
  assert.equal(result.err, "");
  assert.match(result.out, /^usage: meter <command>/);
});

test("--help says in one line what each command does, and describes no command that is not there", async () => {
  const names = commands.map((command) => command.name.join(" ")).sort();
  assert.deepEqual(Object.keys(SUMMARIES).sort(), names);
  const { out } = await run(["--help"], tempDir());
  assert.match(out, /^ {2}meter doctor +check that everything works/m);
  for (const line of out.split("\n")) assert.ok(line.length <= 100, line);
});

test("--help of publish and sync does not offer --from, which is always refused", async () => {
  for (const command of ["publish", "sync"]) {
    const { out } = await run([command, "--help"], tempDir());
    assert.match(out, /--target <value>/);
    assert.doesNotMatch(out, /--from/);
  }
});

for (const [typed, meant] of [
  [["docter"], "doctor"],
  [["dashbord", "--open"], "dashboard"],
  [["statusline", "instal"], "statusline install"],
  [["config", "st", "limits.publish"], "config set"],
  [["Setup"], "setup"],
] as [string[], string][]) {
  test(`a mistyped command: ${typed.join(" ")} names ${meant}`, async () => {
    const result = await run(typed, tempDir());
    assert.equal(result.code, 2);
    assert.ok(result.err.includes(`Did you mean meter ${meant}?`), result.err);
  });
}

test("--help prints usage on stdout and exits 0", async () => {
  const result = await run(["--help"], tempDir());
  assert.equal(result.code, 0);
  assert.match(result.out, /doctor/);
});

test("<command> --help prints that command's flags, exits 0 and runs nothing", async () => {
  const dir = tempDir();
  const result = await run(["ingest", "--help"], dir);
  assert.equal(result.code, 0);
  assert.equal(result.err, "");
  assert.match(result.out, /^usage: meter ingest \[flags\]$/m);
  assert.match(result.out, /--root <value>/);
  assert.match(result.out, /--dry-run/);
  assert.deepEqual(readdirSync(dir), []);
});

test("an undeclared flag on a registered command exits 2", async () => {
  const dir = tempDir();
  const result = await run(["doctor", "--nope"], dir);
  assert.equal(result.code, 2);
  assert.match(result.err, /--nope/);
});

test("a declared command flag passes and reaches run(), a two-word name matches", async () => {
  const seen: CommandContext[] = [];
  const mapInit: Command = {
    name: ["open", "file"],
    flags: { root: "string", json: "boolean" },
    positionals: 1,
    run(ctx) {
      seen.push(ctx);
      return 0;
    },
  };
  const result = await run(["open", "file", "--root", "/work", "--json", "extra"], tempDir(), [mapInit]);
  assert.equal(result.code, 0);
  assert.equal(seen[0]?.flags.root, "/work");
  assert.equal(seen[0]?.flags.json, true);
  assert.deepEqual(seen[0]?.args, ["extra"]);
});

test("--flag=value form is accepted for a string flag", async () => {
  let root: unknown = null;
  const mapInit: Command = {
    name: ["map", "init"],
    flags: { root: "string" },
    run(ctx) {
      root = ctx.flags.root;
      return 0;
    },
  };
  const result = await run(["map", "init", "--root=/work"], tempDir(), [mapInit]);
  assert.equal(result.code, 0);
  assert.equal(root, "/work");
});

test("a string flag without a value exits 2", async () => {
  const mapInit: Command = { name: ["map", "init"], flags: { root: "string" }, run: () => 0 };
  const result = await run(["map", "init", "--root"], tempDir(), [mapInit]);
  assert.equal(result.code, 2);
  assert.match(result.err, /--root/);
});

test("a flag of command A is not accepted by command B", async () => {
  const a: Command = { name: ["a"], flags: { only: "boolean" }, run: () => 0 };
  const b: Command = { name: ["b"], flags: {}, run: () => 0 };
  assert.equal((await run(["a", "--only"], tempDir(), [a, b])).code, 0);
  assert.equal((await run(["b", "--only"], tempDir(), [a, b])).code, 2);
});

test("a command's return value is the exit code", async () => {
  const failing: Command = { name: ["fail"], flags: {}, run: () => 1 };
  assert.equal((await run(["fail"], tempDir(), [failing])).code, 1);
});

test("a missing default config file means defaults", async () => {
  const dir = tempDir();
  const result = await run(["doctor", "--dry-run"], dir);
  assert.equal(result.code, 0);
});

test("an explicit --config path that does not exist exits 2", async () => {
  const dir = tempDir();
  const result = await run(["doctor", "--dry-run", "--config", join(dir, "typo.json")], dir);
  assert.equal(result.code, 2);
  assert.match(result.err, /typo\.json/);
});

test("an empty --config value exits 2", async () => {
  const dir = tempDir();
  assert.equal((await run(["doctor", "--dry-run", "--config", ""], dir)).code, 2);
  assert.equal((await run(["doctor", "--dry-run", "--config="], dir)).code, 2);
});

test("an empty --db value exits 2 and points to --help", async () => {
  const dir = tempDir();
  const spaced = await run(["doctor", "--dry-run", "--db", ""], dir);
  assert.equal(spaced.code, 2);
  assert.match(spaced.err, /meter doctor --help/);
  const inline = await run(["doctor", "--dry-run", "--db="], dir);
  assert.equal(inline.code, 2);
  assert.match(inline.err, /meter doctor --help/);
});

test("doctor --dry-run on a foreign SQLite file stays read-only", async () => {
  const dir = tempDir();
  const db = join(dir, "foreign.db");
  const foreign = new DatabaseSync(db);
  foreign.exec("CREATE TABLE notes (x)");
  foreign.close();
  const result = await run(["doctor", "--db", db, "--json", "--dry-run"], dir);
  assert.equal(result.code, 0);
  const check = new DatabaseSync(db);
  assert.deepEqual(
    check
      .prepare("SELECT name FROM sqlite_master")
      .all()
      .map((row) => row.name),
    ["notes"],
  );
  check.close();
});

test("an invalid config file exits 2 and names the key", async () => {
  const dir = tempDir();
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ bogusKey: 1 }));
  const result = await run(["query", "--config", config], dir);
  assert.equal(result.code, 2);
  assert.match(result.err, /bogusKey/);
  // `doctor` is there to say what is wrong: it goes on, and names the key
  const doctor = await run(["doctor", "--dry-run", "--config", config], dir);
  assert.match(doctor.out, /bogusKey/);
});

test("doctor --dry-run with no DB reports schemaVersion null and creates nothing", async () => {
  const dir = tempDir();
  const db = join(dir, "none.db");
  const result = await run(["doctor", "--db", db, "--json", "--dry-run"], dir);
  assert.equal(result.code, 0);
  assert.match(result.out, /"schemaVersion":null/);
  assert.equal(existsSync(db), false);
});

test("doctor: --db flag beats METER_DB", async () => {
  const dir = tempDir();
  const flagDb = join(dir, "flag.db");
  let out = "";
  const code = await main(["doctor", "--dry-run", "--db", flagDb, "--json"], {
    out: (text) => {
      out += text;
    },
    err: () => {},
    env: { HOME: dir, METER_LOCK_DIR: dir, METER_DB: join(dir, "env.db") },
  });
  assert.equal(code, 0);
  assert.equal(JSON.parse(out).dbPath, flagDb);
});
