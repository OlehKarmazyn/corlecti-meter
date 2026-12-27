import assert from "node:assert/strict";
import { test } from "node:test";
import { type Env, run, seedProject, tempEnv } from "./rollup-helpers.js";

// `projectsMode` is built by the one builder `meter status` and `meter projects --json` share (`targetViews`).

const NOW = "2026-10-09T12:00:00Z";
const URL = "https://map.example.test/api/mcp";

function twoTargets(publicList: string[]): Env {
  const env = tempEnv({
    statusPath: "~/status.json",
    publish: [
      { name: "default", boardId: "brd_a", url: URL },
      { name: "public", boardId: "brd_b", url: URL, projects: publicList },
    ],
  });
  seedProject(env, "alpha", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  seedProject(env, "beta", { tsUtc: "2026-10-06T10:00:00.000Z", input: 250_000 });
  return env;
}

async function modes(env: Env, argv: string[]): Promise<unknown> {
  const result = await run([...argv, "--db", env.db, "--config", env.config], env, NOW);
  assert.equal(result.code, 0, result.err);
  return (JSON.parse(result.out) as { targets: { name: string; projectsMode?: string }[] }).targets.map(
    (t) => [t.name, t.projectsMode],
  );
}

test("projectsMode is all for a target without a list and list for a target with one, in status and in projects --json", async () => {
  const env = twoTargets(["alpha"]);
  const expected = [
    ["default", "all"],
    ["public", "list"],
  ];
  assert.deepEqual(await modes(env, ["status", "--dry-run"]), expected);
  assert.deepEqual(await modes(env, ["projects", "--json"]), expected);
});

test("a list that holds every project is still a list", async () => {
  const env = twoTargets(["alpha", "beta"]);
  assert.deepEqual(await modes(env, ["projects", "--json"]), [
    ["default", "all"],
    ["public", "list"],
  ]);
});

test("a list of one project is a list", async () => {
  const env = twoTargets(["beta"]);
  assert.deepEqual(await modes(env, ["status", "--dry-run"]), [
    ["default", "all"],
    ["public", "list"],
  ]);
});
