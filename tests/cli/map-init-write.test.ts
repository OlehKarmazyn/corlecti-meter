import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { mapInitCommand } from "../../src/cli/map.js";
import { MAP_URL, registryFor, runWith } from "../sinks/cli-helpers.js";
import { FakeMap } from "../sinks/fake-map.js";
import type { Env } from "./rollup-helpers.js";

/** A temp dir whose config.json holds exactly `file`. */
function envWith(file: unknown): Env {
  const dir = mkdtempSync(join(tmpdir(), "meter-map-write-"));
  const config = join(dir, "config.json");
  writeFileSync(config, `${JSON.stringify(file, null, 2)}\n`);
  return { dir, db: join(dir, "m.db"), config };
}

const fileOf = (env: Env): unknown => JSON.parse(readFileSync(env.config, "utf8"));

test("settings: map init --write puts the board id into the object form", async () => {
  const fake = new FakeMap();
  const env = envWith({ timezone: "UTC", publish: { url: MAP_URL } });
  const result = await runWith(
    registryFor(fake),
    ["map", "init", "--board-name", "AI Usage", "--write", "--config", env.config],
    env,
  );
  assert.equal(result.code, 0, result.err);
  const boardId = [...fake.boards.values()].find((b) => b.name === "AI Usage")?.id;
  assert.ok(boardId);
  assert.deepEqual(fileOf(env), { timezone: "UTC", publish: { url: MAP_URL, boardId } });
  assert.match(result.out, new RegExp(`^wrote boardId to ${env.config}$`, "m"));
});

test("settings: map init --write creates the object form when the file has no publish", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage");
  const env = envWith({ timezone: "UTC" });
  const result = await runWith(
    registryFor(fake),
    ["map", "init", "--board-id", boardId, "--write", "--config", env.config],
    env,
  );
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(fileOf(env), { timezone: "UTC", publish: { boardId } });
});

test("settings: map init --target --write appends the target the list lacks", async () => {
  const fake = new FakeMap();
  const work = fake.addBoard("AI Usage");
  const fresh = fake.addBoard("AI Usage · staging");
  const env = envWith({ publish: [{ name: "work", boardId: work, url: MAP_URL }] });
  const result = await runWith(
    registryFor(fake),
    ["map", "init", "--target", "staging", "--board-id", fresh, "--write", "--config", env.config],
    env,
  );
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(fileOf(env), {
    publish: [
      { name: "work", boardId: work, url: MAP_URL },
      { name: "staging", boardId: fresh, url: MAP_URL, projects: [], hostLabel: "staging", byHour: false },
    ],
  });
});

test("settings: map init --target --write on a list element of the same board writes nothing", async () => {
  const fake = new FakeMap();
  const work = fake.addBoard("AI Usage");
  const env = envWith({ publish: [{ name: "work", boardId: work, url: MAP_URL }] });
  const before = readFileSync(env.config, "utf8");
  const result = await runWith(
    registryFor(fake),
    ["map", "init", "--target", "work", "--board-id", work, "--write", "--config", env.config],
    env,
  );
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /already names this board/);
  assert.equal(readFileSync(env.config, "utf8"), before);
});

test("settings: map init --write refuses a target that already names another board", async () => {
  const fake = new FakeMap();
  const old = fake.addBoard("AI Usage");
  const fresh = fake.addBoard("AI Usage 2");
  const env = envWith({ publish: { boardId: old, url: MAP_URL } });
  const before = readFileSync(env.config, "utf8");
  const result = await runWith(
    registryFor(fake),
    ["map", "init", "--board-id", fresh, "--write", "--config", env.config],
    env,
  );
  assert.equal(result.code, 2);
  assert.match(result.err, new RegExp(`already names the board ${old}`));
  assert.equal(readFileSync(env.config, "utf8"), before);
});

test("settings: map init --target --write refuses a new target when publish is the object form", async () => {
  const fake = new FakeMap();
  const work = fake.addBoard("AI Usage");
  const fresh = fake.addBoard("AI Usage · staging");
  const env = envWith({ publish: { boardId: work, url: MAP_URL } });
  const before = readFileSync(env.config, "utf8");
  const result = await runWith(
    registryFor(fake),
    ["map", "init", "--target", "staging", "--board-id", fresh, "--write", "--config", env.config],
    env,
  );
  assert.equal(result.code, 2);
  assert.match(result.err, /becomes a list by hand/);
  assert.equal(readFileSync(env.config, "utf8"), before);
});

test("settings: map init --dry-run --write says what it would write and writes nothing", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage");
  const env = envWith({ publish: { url: MAP_URL } });
  const before = readFileSync(env.config, "utf8");
  const result = await runWith(
    registryFor(fake),
    ["map", "init", "--board-id", boardId, "--dry-run", "--write", "--config", env.config],
    env,
  );
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, new RegExp(`^would write boardId to ${env.config}$`, "m"));
  assert.equal(readFileSync(env.config, "utf8"), before);
});

test("settings: map init --target <file target> exits 2 before any key is read", async () => {
  const fake = new FakeMap();
  const env = envWith({
    publish: [{ name: "files", kind: "file", dir: "~/out" }],
  });
  let asked = 0;
  const registry = registryFor(fake, async () => {
    asked++;
    return fake.key;
  });
  const result = await runWith(
    registry,
    ["map", "init", "--target", "files", "--board-name", "AI Usage", "--config", env.config],
    env,
  );
  assert.equal(result.code, 2);
  assert.equal(result.err, `files is a file target: it writes to ${join(env.dir, "out")} and has no board\n`);
  assert.equal(asked, 0);
  assert.equal(fake.wire.length, 0);
});

test("settings: map init takes CORLECTI_MAP_KEY with one Map target and one file target", async () => {
  const fake = new FakeMap();
  const work = fake.addBoard("AI Usage");
  const env = envWith({
    publish: [
      { name: "work", boardId: work, url: MAP_URL },
      { name: "files", kind: "file", dir: "~/out" },
    ],
  });
  const registry = [
    ...registryFor(fake).filter((c) => c.name.join(" ") !== "map init"),
    mapInitCommand({ fetch: fake.fetch }),
  ];
  const result = await runWith(
    registry,
    ["map", "init", "--target", "work", "--board-id", work, "--config", env.config],
    env,
    { extraEnv: { CORLECTI_MAP_KEY: fake.key } },
  );
  assert.equal(result.code, 0, result.err);
});

test("settings: map init --write refuses before creating a board when the target names another one", async () => {
  const fake = new FakeMap();
  const old = fake.addBoard("AI Usage");
  const env = envWith({ publish: { boardId: old, url: MAP_URL } });
  const before = readFileSync(env.config, "utf8");
  const boards = fake.boards.size;
  const result = await runWith(
    registryFor(fake),
    ["map", "init", "--board-name", "AI Usage 2", "--write", "--config", env.config],
    env,
  );
  assert.equal(result.code, 2);
  assert.match(result.err, new RegExp(`already names the board ${old}`));
  assert.equal(fake.boards.size, boards, "no board was created");
  assert.equal(readFileSync(env.config, "utf8"), before);
});

test("settings: map init --target --write refuses the object form before creating a board", async () => {
  const fake = new FakeMap();
  const work = fake.addBoard("AI Usage");
  const env = envWith({ publish: { boardId: work, url: MAP_URL } });
  const boards = fake.boards.size;
  const result = await runWith(
    registryFor(fake),
    [
      "map",
      "init",
      "--target",
      "staging",
      "--board-name",
      "AI Usage · staging",
      "--write",
      "--config",
      env.config,
    ],
    env,
  );
  assert.equal(result.code, 2);
  assert.match(result.err, /becomes a list by hand/);
  assert.equal(fake.boards.size, boards, "no board was created");
  assert.equal(fake.wire.length, 0, "nothing was sent to the Map");
});

test("settings: map init --write adopting the board the target already names writes nothing", async () => {
  const fake = new FakeMap();
  const old = fake.addBoard("AI Usage");
  const env = envWith({ publish: { boardId: old, url: MAP_URL } });
  const before = readFileSync(env.config, "utf8");
  const result = await runWith(
    registryFor(fake),
    ["map", "init", "--board-name", "AI Usage", "--write", "--config", env.config],
    env,
  );
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /already names this board/);
  assert.equal(readFileSync(env.config, "utf8"), before);
});
