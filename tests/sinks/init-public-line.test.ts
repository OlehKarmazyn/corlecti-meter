import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { ingestFixtures, seedProject, tempEnv } from "../cli/rollup-helpers.js";
import { common, MAP_URL, registryFor, runWith } from "./cli-helpers.js";
import { FakeMap } from "./fake-map.js";
import { TableServer } from "./table-server.js";
import { boardText, KEYS, keyFor, wireText } from "./targets-helpers.js";

// The line `meter map init --target <name>` prints is pasted by the owner as it
// is, so it must be safe for a PUBLIC board: no project name, no hour-of-day pattern, no computer name. These tests follow
// the owner's flow through the real commands against the fake map, with nothing typed by hand except the paste.

interface Flow {
  fake: FakeMap;
  /** the data tables of both boards */
  server: TableServer;
  boardA: string;
  boardB: string;
  /** what `map init --target public` printed */
  initOut: string;
  /** the element that line carries, parsed */
  element: { [key: string]: unknown };
}

/** The owner's flow up to the paste: a config with the full board only, the full board initialised, then `map init --target public`. */
async function afterInit(): Promise<
  Flow & { env: ReturnType<typeof tempEnv>; registry: ReturnType<typeof registryFor> }
> {
  const fake = new FakeMap();
  const server = new TableServer();
  fake.datasetHandler = server.handler;
  const boardA = fake.addBoard("AI Usage · full", null, KEYS.default);
  const boardB = fake.addBoard("AI Usage · public", null, KEYS.public);
  const env = tempEnv({ statusPath: "~/status.json", publish: { boardId: boardA, url: MAP_URL } });
  await ingestFixtures(env);
  seedProject(env, "secret-alpha", { tsUtc: "2026-10-03T10:00:00.000Z", input: 1_000_000 });
  seedProject(env, "site", { tsUtc: "2026-10-05T10:00:00.000Z", input: 500_000 });
  const registry = registryFor(fake, async (_env, account) => keyFor(account));
  const full = await runWith(registry, ["map", "init", "--board-id", boardA, ...common(env)], env);
  assert.equal(full.code, 0, full.err);
  const init = await runWith(
    registry,
    ["map", "init", "--target", "public", "--board-id", boardB, ...common(env)],
    env,
  );
  assert.equal(init.code, 0, init.err);
  const printed = init.out.split("\n").find((line) => line.startsWith('{"name":"public"'));
  assert.ok(printed, `no target line in: ${init.out}`);
  return { fake, server, boardA, boardB, env, registry, initOut: init.out, element: JSON.parse(printed) };
}

test("init public line: the owner's flow puts no computer name, no by_hour and no other project on the public board", async () => {
  const s = await afterInit();
  // the owner pastes the printed element as the second target (the first, the full board, becomes the target default)
  const config = JSON.parse(readFileSync(s.env.config, "utf8")) as { publish: { [key: string]: unknown } };
  writeFileSync(
    s.env.config,
    JSON.stringify({
      ...config,
      publish: [{ name: "default", ...config.publish }, s.element],
    }),
  );
  const added = await runWith(s.registry, ["projects", "public", "add", "site", ...common(s.env)], s.env);
  assert.equal(added.code, 0, added.err);
  const published = await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  assert.equal(published.code, 0, published.err);

  // control: the same store on the full board does carry the computer name and every project, in its tables
  const rowsOf = (board: string): Record<string, unknown>[] =>
    [...s.server.tables.values()]
      .filter((table) => table.boardId === board)
      .flatMap((table) => [...table.rows.values()]);
  const fullRows = JSON.stringify(rowsOf(s.boardA));
  assert.ok(fullRows.includes("testhost"), "control: the full board names the computer");
  assert.ok(fullRows.includes("secret-alpha"), "control: the full board has every project");

  const everything = [
    boardText(s.fake, s.boardB),
    JSON.stringify(rowsOf(s.boardB)),
    wireText(s.fake, s.boardB),
    published.out,
    published.err,
  ].join("\n");
  assert.ok(!everything.includes("testhost"), "the computer name reached the public board");
  assert.ok(!everything.includes('"by_hour"'), "by_hour reached the public board");
  assert.ok(!everything.includes("secret-alpha"), "a project that was not added reached the public board");
  assert.ok(everything.includes("site"), "the project that was added is there");
  const publicRows = rowsOf(s.boardB);
  assert.ok(publicRows.length >= 2, "there are rows to check");
  for (const row of publicRows) assert.equal(row.host, "public", "every host is the target's label");
});

test("init public line: the element carries the closed defaults and the url actually used", async () => {
  const s = await afterInit();
  assert.deepEqual(s.element, {
    name: "public",
    boardId: s.boardB,
    url: MAP_URL,
    projects: [],
    hostLabel: "public",
    byHour: false,
  });
});

test("init public line: the printed note says why each key is there and that they can be loosened by hand", async () => {
  const s = await afterInit();
  assert.match(s.initOut, /"projects"/);
  assert.match(s.initOut, /"byHour"/);
  assert.match(s.initOut, /"hostLabel"/);
  assert.match(s.initOut, /"url"/);
  assert.match(s.initOut, /by hand/);
  assert.match(s.initOut, /meter projects public add <project\.\.\.>/);
});
