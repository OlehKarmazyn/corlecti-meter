import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commands } from "../../src/cli/index.js";
import { publishCommand } from "../../src/cli/publish.js";
import { loadConfig } from "../../src/config/index.js";
import { installPlan } from "../../src/service/plan.js";
import { openReader } from "../../src/store/sources.js";
import { readRepublishPending } from "../../src/store/sync-state.js";
import { type Env, FIXTURES, ingestFixtures, staleStorePrices, tempEnv } from "../cli/rollup-helpers.js";
import { common, MAP_URL, registryFor, runWith } from "./cli-helpers.js";
import { FakeMap } from "./fake-map.js";
import { TableServer } from "./table-server.js";
import { editTarget, tableRows } from "./targets-helpers.js";

// Each target goes to the sink of its kind; one target's failure does not stop the next; a disabled target is
// skipped; a `file` target is a target like any other for `sync`, the key rule, `status.json` and the install plan.

interface MapAndFile {
  fake: FakeMap;
  server: TableServer;
  board: string;
  env: Env;
  /** the folder of target `file` (`~/export`, HOME is the env's dir) */
  dir: string;
}

/**
 * One store (the fixtures), a fake map with one board, and two targets in the given order: `map` (that board) and `file`
 * (`~/export`). The board is initialised through `map init --target map` with the fake's key.
 */
async function mapAndFile(
  order: ("map" | "file")[],
  extra: { map?: Record<string, unknown>; file?: Record<string, unknown> } = {},
): Promise<MapAndFile> {
  const fake = new FakeMap();
  const server = new TableServer();
  fake.datasetHandler = server.handler;
  const board = fake.addBoard("AI Usage · test");
  const elements = {
    map: { name: "map", boardId: board, url: MAP_URL, ...extra.map },
    file: { name: "file", kind: "file", dir: "~/export", ...extra.file },
  };
  const env = tempEnv({ statusPath: "~/status.json", publish: order.map((name) => elements[name]) });
  await ingestFixtures(env);
  const init = await runWith(
    registryFor(fake),
    ["map", "init", "--target", "map", "--board-id", board, ...common(env)],
    env,
  );
  assert.equal(init.code, 0, init.err);
  return { fake, server, board, env, dir: join(env.dir, "export") };
}

/** The sink commands talking to `fake`, with a key only for the accounts in `keyed`. */
function keyedRegistry(fake: FakeMap, keyed: string[]) {
  return registryFor(fake, async (_env, account) => (keyed.includes(account) ? fake.key : null));
}

test("sink targets: publish — a failing file target does not stop the Map target after it", async () => {
  const { fake, server, board, env, dir } = await mapAndFile(["file", "map"]);
  mkdirSync(dir);
  chmodSync(dir, 0o500);
  try {
    const result = await runWith(registryFor(fake), ["publish", ...common(env)], env);
    assert.equal(result.code, 1);
    assert.match(result.err, /^\[file\] publish: /m);
    assert.ok(tableRows(server, board, "Usage by day").length > 0);
  } finally {
    chmodSync(dir, 0o700);
  }
});

test("sink targets: publish — a refused Map target (no key) does not stop the file target after it", async () => {
  const { fake, env, dir } = await mapAndFile(["map", "file"]);
  const result = await runWith(keyedRegistry(fake, []), ["publish", ...common(env)], env);
  assert.equal(result.code, 2);
  assert.match(result.err, /^\[map\] publish: no Map key/m);
  assert.ok(existsSync(join(dir, "manifest.json")));
});

test("sink targets: sync — a failing file target does not stop the Map target after it", async () => {
  const { fake, server, board, env, dir } = await mapAndFile(["file", "map"]);
  mkdirSync(dir);
  chmodSync(dir, 0o500);
  try {
    const result = await runWith(registryFor(fake), ["sync", "--root", FIXTURES, ...common(env)], env);
    assert.equal(result.code, 1);
    assert.match(result.err, /^\[file\] publish: /m);
    assert.ok(tableRows(server, board, "Usage by day").length > 0);
  } finally {
    chmodSync(dir, 0o700);
  }
});

test("sink targets: sync — a refused Map target (no key) does not stop the file target after it", async () => {
  const { fake, env, dir } = await mapAndFile(["map", "file"]);
  const result = await runWith(keyedRegistry(fake, []), ["sync", "--root", FIXTURES, ...common(env)], env);
  assert.equal(result.code, 2);
  assert.match(result.err, /^\[map\] publish: no Map key/m);
  assert.ok(existsSync(join(dir, "manifest.json")));
});

test("sink targets: publish skips a disabled target with one line and sends nothing to its board", async () => {
  const { fake, board, env, dir } = await mapAndFile(["map", "file"], { map: { enabled: false } });
  const before = fake.wire.length;
  const result = await runWith(registryFor(fake), ["publish", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^\[map\] publish skipped: target map is disabled$/m);
  assert.equal(
    fake.wire.slice(before).some((call) => call.args.boardId === board),
    false,
  );
  assert.ok(existsSync(join(dir, "manifest.json")));
});

test("sink targets: sync skips a disabled target and status writes its lastRun as null", async () => {
  const { fake, env } = await mapAndFile(["map", "file"]);
  const refused = await runWith(keyedRegistry(fake, []), ["sync", "--root", FIXTURES, ...common(env)], env);
  assert.equal(refused.code, 2);
  const red = JSON.parse(readFileSync(join(env.dir, "status.json"), "utf8"));
  assert.equal(red.targets[0].lastRun.outcome, "refused");

  editTarget(env, "map", (target) => {
    target.enabled = false;
  });
  const result = await runWith(keyedRegistry(fake, []), ["sync", "--root", FIXTURES, ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^\[map\] publish skipped: target map is disabled$/m);
  const status = JSON.parse(readFileSync(join(env.dir, "status.json"), "utf8"));
  assert.equal(status.targets[0].name, "map");
  assert.equal(status.targets[0].lastRun, null);
  assert.equal(status.targets[1].lastRun.outcome, "ok");
});

test("sink targets: a lone file target in sync is published, not skipped as having no board", async () => {
  const env = tempEnv({ statusPath: "~/status.json", publish: { kind: "file", dir: "~/export" } });
  const result = await runWith(commands, ["sync", "--root", FIXTURES, ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  assert.doesNotMatch(result.out, /publish skipped/);
  assert.ok(existsSync(join(env.dir, "export", "manifest.json")));
});

test("sink targets: CORLECTI_MAP_KEY is accepted with one Map target and one file target", async () => {
  const { fake, server, board, env, dir } = await mapAndFile(["map", "file"]);
  const envKeyOnly = [
    ...registryFor(fake).filter((c) => c.name.join(" ") !== "publish"),
    publishCommand({ fetch: fake.fetch }),
  ];
  const result = await runWith(envKeyOnly, ["publish", ...common(env)], env, {
    extraEnv: { CORLECTI_MAP_KEY: "mmap_test_fake" },
  });
  assert.equal(result.code, 0, result.err);
  assert.ok(tableRows(server, board, "Usage by day").length > 0);
  assert.ok(existsSync(join(dir, "manifest.json")));
});

test("sink targets: reprice --publish skips a disabled target", async () => {
  const { fake, env, dir } = await mapAndFile(["map", "file"], { map: { enabled: false } });
  const result = await runWith(keyedRegistry(fake, []), ["reprice", "--publish", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^\[map\] publish skipped: target map is disabled$/m);
  assert.ok(existsSync(join(dir, "manifest.json")));
});

test("sink targets: status.json names kind file on a file target and no kind on a Map target", async () => {
  const { fake, env } = await mapAndFile(["map", "file"]);
  const result = await runWith(registryFor(fake), ["status", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  const status = JSON.parse(readFileSync(join(env.dir, "status.json"), "utf8"));
  assert.equal("kind" in status.targets[0], false);
  assert.equal(status.targets[1].kind, "file");
  assert.equal(status.targets[1].mapUrl, null);
  assert.equal(status.targets[1].lastPublishAt, null);
  assert.equal("dir" in status.targets[1], false);
});

test("sink targets: projects --json names kind file on a file target and no kind on a Map target", async () => {
  const { fake, env } = await mapAndFile(["map", "file"]);
  const result = await runWith(registryFor(fake), ["projects", "--json", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  const listed = JSON.parse(result.out);
  assert.equal("kind" in listed.targets[0], false);
  assert.equal(listed.targets[1].kind, "file");
});

test("sink targets: the install plan seats a Keychain account for Map targets only", () => {
  const env = tempEnv({
    publish: [
      { name: "full", boardId: "brd_1" },
      { name: "export", kind: "file", dir: "~/export" },
    ],
  });
  const config = loadConfig({ path: env.config, env: { HOME: "/Users/you" } });
  const plan = installPlan(
    config,
    { HOME: "/Users/you" },
    {
      nodePath: "/Users/you/.nvm/versions/node/v22.20.0/bin/node",
      uid: 501,
      appFiles: ["cli.js"],
      configPath: "/Users/you/.config/corlecti-meter/config.json",
    },
  );
  assert.deepEqual(plan.accounts, ["full"]);
});

test("sink targets: reprice --publish keeps the republish flag while a Map target is disabled", async () => {
  const { fake, env, dir } = await mapAndFile(["map", "file"], { map: { enabled: false } });
  staleStorePrices(env);
  const result = await runWith(keyedRegistry(fake, []), ["reprice", "--publish", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  assert.ok(existsSync(join(dir, "manifest.json")));
  const reader = openReader(env.db);
  assert.ok(reader);
  try {
    assert.notEqual(readRepublishPending(reader), null);
  } finally {
    reader.close();
  }
});

test("sink targets: no inner layer imports from src/cli/", () => {
  const offenders: string[] = [];
  for (const folder of ["service", "store", "config", "tables", "sinks", "rollup", "sources"]) {
    const root = join("src", folder);
    for (const name of readdirSync(root, { recursive: true }) as string[]) {
      if (!name.endsWith(".ts")) continue;
      const text = readFileSync(join(root, name), "utf8");
      if (/from "(\.\.\/)+cli\//.test(text)) offenders.push(join(root, name));
    }
  }
  assert.deepEqual(offenders, []);
});
