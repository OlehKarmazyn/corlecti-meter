import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { openStore } from "../../src/store/index.js";
import { INSTANCE_LOCK, withLock } from "../../src/store/lock.js";
import { putSyncRow } from "../../src/store/sync-state.js";
import { type Env, ingestFixtures, type Result, run, seedProject, tempEnv } from "./rollup-helpers.js";

const NOW = "2026-10-09T12:00:00Z";
const URL = "https://map.example.test/api/mcp";

/** Two targets: `default` publishes everything, `public` only `alpha`. Store: alpha $4.00, beta $1.00, old $0 in the last 30 days, gamma unpriced, other $2.00. */
function picker(publish: unknown = undefined): Env {
  const env = tempEnv({
    statusPath: "~/status.json",
    publish: publish ?? [
      { name: "default", boardId: "brd_a", url: URL },
      { name: "public", boardId: "brd_b", url: URL, projects: ["alpha"] },
    ],
  });
  seedProject(env, "alpha", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  seedProject(env, "beta", { tsUtc: "2026-10-06T10:00:00.000Z", input: 250_000 });
  seedProject(env, "old", { tsUtc: "2026-07-01T10:00:00.000Z", input: 1_000_000 });
  seedProject(env, "gamma", {
    tsUtc: "2026-10-07T10:00:00.000Z",
    input: 1_000_000,
    model: "claude-unknown-9",
  });
  seedProject(env, "other", { tsUtc: "2026-10-08T10:00:00.000Z", input: 500_000 });
  return env;
}

function projects(env: Env, ...argv: string[]): Promise<Result> {
  return run(["projects", ...argv, "--db", env.db, "--config", env.config], env, NOW);
}

const configText = (env: Env): string => readFileSync(env.config, "utf8");
const listOf = (env: Env, target: number): unknown =>
  (JSON.parse(configText(env)) as { publish: { projects?: unknown }[] }).publish[target]?.projects;

test("projects: lists every name with cost30 and on per target", async () => {
  const env = picker();
  const result = await projects(env);
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out,
    [
      "default",
      "  on   alpha  $4.00",
      "  on   beta  $1.00",
      "  on   old  $0.00",
      "  on   gamma  n/a",
      "public",
      "  on   alpha  $4.00",
      "  off  beta  $1.00",
      "  off  old  $0.00",
      "  off  gamma  n/a",
      "",
    ].join("\n"),
  );
});

test("projects --json is the status targets[] projects shape", async () => {
  const env = picker();
  const listed = await projects(env, "--json");
  assert.equal(listed.code, 0, listed.err);
  const status = await run(["status", "--dry-run", "--db", env.db, "--config", env.config], env, NOW);
  assert.equal(status.code, 0, status.err);
  const targets = (JSON.parse(listed.out) as { targets: unknown }).targets;
  // `lastRun` is the one field `meter status` adds to the shared builder's targets; `projects --json` has none
  const statusTargets = (JSON.parse(status.out) as { targets: { lastRun?: unknown; items?: unknown }[] })
    .targets;
  assert.deepEqual(
    statusTargets.map(({ lastRun: _lastRun, items: _items, ...target }) => target),
    targets,
  );
  assert.deepEqual(
    (targets as { name: string; projects: unknown }[]).map((t) => t.name),
    ["default", "public"],
  );
  assert.deepEqual((targets as { projects: unknown[] }[])[1]?.projects[0], {
    name: "alpha",
    cost30: 4,
    on: true,
  });
});

test("projects: add and remove write the list atomically", async () => {
  const env = picker();
  const added = await projects(env, "public", "add", "beta", "old");
  assert.equal(added.code, 0, added.err);
  assert.equal(added.out, "public: projects alpha, beta, old\n");
  assert.deepEqual(listOf(env, 1), ["alpha", "beta", "old"]);
  const removed = await projects(env, "public", "remove", "alpha", "beta");
  assert.equal(removed.code, 0, removed.err);
  assert.equal(removed.out, "public: projects old\n");
  assert.deepEqual(listOf(env, 1), ["old"]);
  assert.deepEqual(
    readdirSync(env.dir).filter((name) => name.includes(".tmp")),
    [],
  );
  assert.deepEqual(JSON.parse(configText(env)).publish[0], { name: "default", boardId: "brd_a", url: URL });
});

test("projects: --dry-run writes nothing", async () => {
  const env = picker();
  const before = configText(env);
  const result = await projects(env, "public", "add", "beta", "--dry-run");
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "public: projects alpha, beta (dry run, config not written)\n");
  assert.equal(configText(env), before);
});

test("projects: a name the store never saw is refused", async () => {
  const env = picker();
  const before = configText(env);
  const result = await projects(env, "public", "add", "beta", "no-such-project");
  assert.equal(result.code, 2);
  assert.match(result.err, /no-such-project/);
  assert.equal(result.out, "");
  assert.equal(configText(env), before, "nothing of the command is written when one name is refused");
});

test('projects: remove on "all" is refused with a hint', async () => {
  const env = picker();
  const before = configText(env);
  const result = await projects(env, "default", "remove", "alpha");
  assert.equal(result.code, 2);
  assert.match(result.err, /publishes all projects/);
  assert.match(result.err, /write a list by hand/);
  assert.equal(configText(env), before);
});

test("projects: an unknown target exits 2", async () => {
  const env = picker();
  const result = await projects(env, "private", "add", "alpha");
  assert.equal(result.code, 2);
  assert.match(result.err, /private/);
  assert.match(result.err, /default, public/);
  const usage = await projects(env, "public", "show", "alpha");
  assert.equal(usage.code, 2);
  const bare = await projects(env, "public");
  assert.equal(bare.code, 2);
});

test("status: targets[] carries name, mapUrl, lastPublishAt, projects", async () => {
  const env = picker();
  const store = openStore(env.db);
  putSyncRow(
    store,
    "corlecti-map:brd_b",
    "month:2026-10",
    { remoteId: "r1", payloadHash: "h1" },
    "2026-10-09T10:00:00.000Z",
  );
  store.close();
  const result = await run(["status", "--dry-run", "--db", env.db, "--config", env.config], env, NOW);
  assert.equal(result.code, 0, result.err);
  const status = JSON.parse(result.out) as { mapUrl: string; lastPublishAt: string | null; targets: unknown };
  assert.equal(status.mapUrl, "https://map.example.test/board/brd_a");
  assert.equal(status.lastPublishAt, null, "the top-level time is the first target's");
  assert.deepEqual(
    (status.targets as { items?: unknown }[]).map(({ items: _items, ...target }) => target),
    [
      {
        name: "default",
        mapUrl: "https://map.example.test/board/brd_a",
        lastPublishAt: null,
        lastRun: null,
        projectsMode: "all",
        projects: [
          { name: "alpha", cost30: 4, on: true },
          { name: "beta", cost30: 1, on: true },
          { name: "old", cost30: 0, on: true },
          { name: "gamma", cost30: null, on: true },
        ],
      },
      {
        name: "public",
        mapUrl: "https://map.example.test/board/brd_b",
        lastPublishAt: "2026-10-09T10:00:00.000Z",
        lastRun: null,
        projectsMode: "list",
        projects: [
          { name: "alpha", cost30: 4, on: true },
          { name: "beta", cost30: 1, on: false },
          { name: "old", cost30: 0, on: false },
          { name: "gamma", cost30: null, on: false },
        ],
      },
    ],
  );
});

test("projects: add other is refused", async () => {
  const env = picker();
  const before = configText(env);
  const result = await projects(env, "public", "add", "other");
  assert.equal(result.code, 2);
  assert.match(result.err, /other/);
  assert.equal(configText(env), before);
});

test('projects: add on "all" is a no-op with a note', async () => {
  const env = picker();
  const before = configText(env);
  const result = await projects(env, "default", "add", "beta");
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "default: already publishes all projects; nothing to add\n");
  assert.equal(configText(env), before);
});

test("projects: cost30 is null when all usage is unpriced", async () => {
  const env = picker();
  const result = await projects(env, "--json");
  const gamma = (
    JSON.parse(result.out) as { targets: { projects: { name: string; cost30: number | null }[] }[] }
  ).targets[0]?.projects.find((p) => p.name === "gamma");
  assert.deepEqual(gamma, { name: "gamma", cost30: null, on: true });
  assert.match((await projects(env)).out, /gamma {2}n\/a/);
});

test("projects: remove of a name that is not in the list is refused, add of a name already in it changes nothing", async () => {
  const env = picker();
  const before = configText(env);
  const missing = await projects(env, "public", "remove", "beta");
  assert.equal(missing.code, 2);
  assert.match(missing.err, /beta/);
  assert.equal(configText(env), before);
  const again = await projects(env, "public", "add", "alpha");
  assert.equal(again.code, 0, again.err);
  assert.equal(again.out, "public: projects alpha\n");
  assert.deepEqual(listOf(env, 1), ["alpha"]);
});

test("projects: a single object publish is the target default and stays an object", async () => {
  const env = picker({ boardId: "brd_a", url: URL, projects: ["alpha"] });
  const result = await projects(env, "default", "add", "beta");
  assert.equal(result.code, 0, result.err);
  assert.deepEqual((JSON.parse(configText(env)) as { publish: unknown }).publish, {
    boardId: "brd_a",
    url: URL,
    projects: ["alpha", "beta"],
  });
});

test("projects: concurrent remove calls all take effect", async () => {
  const names = Array.from({ length: 16 }, (_, i) => `p${i}`);
  const env = tempEnv({
    statusPath: "~/status.json",
    publish: [
      { name: "default", boardId: "brd_a", url: URL },
      { name: "public", boardId: "brd_b", url: URL, projects: names },
    ],
  });
  for (const name of names) seedProject(env, name, { tsUtc: "2026-10-05T10:00:00.000Z", input: 1000 });
  const cli = join(process.cwd(), "build/test/src/cli.js");
  // sixteen real processes, one `remove` each, started together against one config file
  const exits = await Promise.all(
    names.map(
      (name) =>
        new Promise<number>((resolve) => {
          const child = spawn(
            process.execPath,
            [
              "--disable-warning=ExperimentalWarning",
              cli,
              "projects",
              "public",
              "remove",
              name,
              "--config",
              env.config,
              "--db",
              env.db,
            ],
            {
              env: { ...process.env, HOME: env.dir, METER_LOCK_DIR: env.dir, METER_NOW: NOW },
              stdio: "ignore",
            },
          );
          child.on("close", (code) => resolve(code ?? -1));
        }),
    ),
  );
  assert.deepEqual(
    exits,
    names.map(() => 0),
  );
  assert.deepEqual(listOf(env, 1), [], "every call that said it removed a project did");
});

test("projects: a held instance lock refuses the writer with exit 1", async () => {
  const env = picker();
  const before = configText(env);
  const result = await withLock(INSTANCE_LOCK, () => projects(env, "public", "add", "beta"), {
    dir: env.dir,
  });
  assert.equal(result.code, 1);
  assert.match(result.err, /another meter run is in progress/);
  assert.equal(result.out, "");
  assert.equal(configText(env), before);
});

test("projects: --dry-run and the list do not need the instance lock", async () => {
  const env = picker();
  const before = configText(env);
  const { dry, list } = await withLock(
    INSTANCE_LOCK,
    async () => ({
      dry: await projects(env, "public", "add", "beta", "--dry-run"),
      list: await projects(env),
    }),
    { dir: env.dir },
  );
  assert.equal(dry.code, 0, dry.err);
  assert.equal(list.code, 0, list.err);
  assert.equal(configText(env), before);
});

test("projects: with no board no row says on or off, and the head says this Mac shows everything", async () => {
  const env = tempEnv();
  await ingestFixtures(env);
  const result = await run(["projects", "--db", env.db, "--config", env.config], env);
  assert.match(
    result.out,
    /^default \(no board configured: nothing is published, and this Mac always shows all projects\)$/m,
  );
  assert.doesNotMatch(result.out, /^ {2}(on|off) /m);
});
