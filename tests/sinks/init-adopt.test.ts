import assert from "node:assert/strict";
import { test } from "node:test";
import { tempEnv } from "../cli/rollup-helpers.js";
import { common, MAP_URL, registryFor, runWith } from "./cli-helpers.js";
import { FakeMap } from "./fake-map.js";
import { KEYS, keyFor } from "./targets-helpers.js";

// `map init --board-name X` that finds a board by name adopts it. It says so, and it
// refuses (exit 2, nothing written) a board that is already the board of another configured target: pasted as the line for
// this target, the same board would be written by two targets (the owner's full board published as the public one).

const WRITES = ["create_board", "apply_map", "update_blocks"];

const writesOf = (fake: FakeMap): string[] =>
  fake.wire.filter((call) => WRITES.includes(call.tool)).map((call) => call.tool);

/** The full board (target `default`) and a board named "AI Usage · public" that exists already; config holds `default` only. */
function owner() {
  const fake = new FakeMap();
  const boardA = fake.addBoard("AI Usage · full", null, KEYS.default);
  const boardB = fake.addBoard("AI Usage · public", null, KEYS.public);
  const env = tempEnv({ statusPath: "~/status.json", publish: { boardId: boardA, url: MAP_URL } });
  const registry = registryFor(fake, async (_env, account) => keyFor(account));
  return { fake, boardA, boardB, env, registry };
}

test("init adopt: a board found by name is said to be adopted, with its name and id", async () => {
  const s = owner();
  const init = await runWith(
    s.registry,
    ["map", "init", "--target", "public", "--board-name", "AI Usage · public", ...common(s.env)],
    s.env,
  );
  assert.equal(init.code, 0, init.err);
  assert.match(init.out, new RegExp(`^adopted existing board "AI Usage · public" \\(${s.boardB}\\)$`, "m"));
  assert.doesNotMatch(init.out, /^created board/m);
  assert.deepEqual(writesOf(s.fake).includes("create_board"), false);
});

test("init adopt: a board made by this run is created, not adopted", async () => {
  const s = owner();
  // a board the run makes has no key of its own in the fake: the one key of the fake opens it
  const registry = registryFor(s.fake);
  const init = await runWith(
    registry,
    ["map", "init", "--target", "public", "--board-name", "AI Usage · brand new", ...common(s.env)],
    s.env,
  );
  assert.equal(init.code, 0, init.err);
  assert.match(init.out, /^created board AI Usage · brand new$/m);
  assert.doesNotMatch(init.out, /adopted/);
});

test("init adopt: the full board found by name is refused for another target, and nothing is written", async () => {
  const s = owner();
  const init = await runWith(
    s.registry,
    ["map", "init", "--target", "public", "--board-name", "AI Usage · full", ...common(s.env)],
    s.env,
  );
  assert.equal(init.code, 2, init.err);
  assert.match(init.err, /AI Usage · full/);
  assert.match(init.err, /"default"/);
  assert.match(init.err, /"public"/);
  assert.doesNotMatch(init.out, /^\{"name"/m, "no line to paste");
  assert.deepEqual(writesOf(s.fake), []);
  assert.deepEqual(s.fake.titles(s.boardA), [], "the full board got no skeleton block");
});

test("init adopt: the refusal also holds in a dry run", async () => {
  const s = owner();
  const init = await runWith(
    s.registry,
    ["map", "init", "--target", "public", "--board-name", "AI Usage · full", "--dry-run", ...common(s.env)],
    s.env,
  );
  assert.equal(init.code, 2, init.err);
  assert.doesNotMatch(init.out, /^\{"name"/m);
  assert.deepEqual(writesOf(s.fake), []);
});

test("init adopt: the same id in another letter case is the same board", async () => {
  const fake = new FakeMap();
  const boardA = fake.addBoard("AI Usage · full", null, KEYS.default);
  fake.addBoard("AI Usage · public", null, KEYS.public); // the fake knows the key of target public
  const env = tempEnv({
    statusPath: "~/status.json",
    publish: { boardId: boardA.toUpperCase(), url: MAP_URL },
  });
  const registry = registryFor(fake, async (_env, account) => keyFor(account));
  const init = await runWith(
    registry,
    ["map", "init", "--target", "public", "--board-name", "AI Usage · full", ...common(env)],
    env,
  );
  assert.equal(init.code, 2, init.err);
  assert.deepEqual(writesOf(fake), []);
});

test("init adopt: a target may adopt its own board by name", async () => {
  const s = owner();
  const init = await runWith(
    s.registry,
    ["map", "init", "--target", "default", "--board-name", "AI Usage · full", ...common(s.env)],
    s.env,
  );
  assert.equal(init.code, 0, init.err);
  assert.match(init.out, new RegExp(`^adopted existing board "AI Usage · full" \\(${s.boardA}\\)$`, "m"));
});

test("init adopt: without --target the board of another target is refused too", async () => {
  const fake = new FakeMap();
  const boardA = fake.addBoard("AI Usage · full", null, KEYS.default);
  const boardB = fake.addBoard("AI Usage · public", null, KEYS.public);
  const env = tempEnv({
    statusPath: "~/status.json",
    publish: [
      { name: "default", boardId: boardA, url: MAP_URL },
      { name: "public", boardId: boardB, url: MAP_URL },
    ],
  });
  const registry = registryFor(fake, async (_env, account) => keyFor(account));
  const init = await runWith(
    registry,
    ["map", "init", "--board-name", "AI Usage · public", ...common(env)],
    env,
  );
  assert.equal(init.code, 2, init.err);
  assert.match(init.err, /"public"/);
  assert.deepEqual(writesOf(fake), []);
});
