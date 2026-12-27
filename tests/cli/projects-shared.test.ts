import assert from "node:assert/strict";
import { test } from "node:test";
import { type Env, run, seedProject, tempEnv } from "./rollup-helpers.js";

// `meter projects` marks a display name that more than one project root carries, because the allowlist is by
// name and listing it publishes all of them summed. `--json` (and status.json, the same builder) carry `roots` only then.

const NOW = "2026-10-09T12:00:00Z";
const URL = "https://map.example.test/api/mcp";

function twoRootsNamedAlpha(extraRoots = 0): Env {
  const env = tempEnv({
    statusPath: "~/status.json",
    publish: [
      { name: "default", boardId: "brd_a", url: URL },
      { name: "public", boardId: "brd_b", url: URL, projects: ["alpha"] },
    ],
  });
  seedProject(env, "alpha", { tsUtc: "2026-10-05T10:00:00.000Z", input: 1_000_000 });
  seedProject(env, "clients/alpha", { tsUtc: "2026-10-06T10:00:00.000Z", input: 500_000 });
  for (let i = 0; i < extraRoots; i++) {
    seedProject(env, `more-${i}/alpha`, { tsUtc: "2026-10-07T10:00:00.000Z", input: 250_000 });
  }
  seedProject(env, "beta", { tsUtc: "2026-10-08T10:00:00.000Z", input: 250_000 });
  return env;
}

const projects = (env: Env, ...argv: string[]) =>
  run(["projects", ...argv, "--db", env.db, "--config", env.config], env, NOW);

test("projects: a name carried by two roots is marked in the list of every target", async () => {
  const env = twoRootsNamedAlpha();
  const result = await projects(env);
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out,
    [
      "default",
      "  on   alpha  $6.00  shared by 2 roots",
      "  on   beta  $1.00",
      "public",
      "  on   alpha  $6.00  shared by 2 roots",
      "  off  beta  $1.00",
      "",
    ].join("\n"),
  );
});

test("projects: the mark counts the roots", async () => {
  const env = twoRootsNamedAlpha(1);
  const result = await projects(env);
  assert.match(result.out, /alpha {2}\$7\.00 {2}shared by 3 roots/);
});

test("projects --json: roots is there only for a name that more than one root carries", async () => {
  const env = twoRootsNamedAlpha();
  const result = await projects(env, "--json");
  const targets = (JSON.parse(result.out) as { targets: { projects: { name: string }[] }[] }).targets;
  for (const target of targets) {
    assert.deepEqual(target.projects[0], { name: "alpha", cost30: 6, on: true, roots: 2 });
    assert.equal("roots" in (target.projects[1] as object), false, "beta has one root: no roots key");
  }
});

test("projects: status.json targets[] carries roots too, from the same builder", async () => {
  const env = twoRootsNamedAlpha();
  const listed = await projects(env, "--json");
  const status = await run(["status", "--dry-run", "--db", env.db, "--config", env.config], env, NOW);
  assert.equal(status.code, 0, status.err);
  // `lastRun` is the one field `meter status` adds to the shared builder's targets; `projects --json` has none
  const statusTargets = (JSON.parse(status.out) as { targets: { lastRun?: unknown; items?: unknown }[] })
    .targets;
  assert.deepEqual(
    statusTargets.map((target) => target.lastRun),
    [null, null],
  );
  assert.deepEqual(
    statusTargets.map(({ lastRun: _lastRun, items: _items, ...target }) => target),
    (JSON.parse(listed.out) as { targets: unknown }).targets,
  );
  assert.match(status.out, /"roots": 2/);
});
