import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { StatusObject } from "../../src/contract/status.js";
import { readLastRun } from "../../src/store/last-run.js";
import { INSTANCE_LOCK, withLock } from "../../src/store/lock.js";
import { openReader } from "../../src/store/sources.js";
import { type Env, FIXTURES } from "../cli/rollup-helpers.js";
import { common, MAP_URL, registryFor, runWith, withOversizedPriceTable } from "../sinks/cli-helpers.js";
import { editTarget, KEYS, scene } from "../sinks/targets-helpers.js";

// `status.json.targets[].lastRun`: what the newest real `meter sync` did for each target, so a menu can show which one
// refused. Two targets (`default` shows everything, `public` shows the project `site`), both boards initialised.

const statusOf = (env: Env): StatusObject =>
  JSON.parse(readFileSync(join(env.dir, "status.json"), "utf8")) as StatusObject;

const lastRunOf = (status: StatusObject, name: string) =>
  status.targets?.find((target) => target.name === name)?.lastRun;

test("sync records ok per target", async () => {
  const s = await scene();
  const result = await runWith(s.registry, ["sync", "--root", FIXTURES, ...common(s.env)], s.env, {
    now: "2026-10-09T12:00:00Z",
  });
  assert.equal(result.code, 0, result.err);
  const status = statusOf(s.env);
  assert.deepEqual(lastRunOf(status, "default"), { at: "2026-10-09T12:00:00.000Z", outcome: "ok" });
  assert.deepEqual(lastRunOf(status, "public"), { at: "2026-10-09T12:00:00.000Z", outcome: "ok" });
});

test("sync records refused for a refused block and names each target", async () => {
  const s = await scene();
  await withOversizedPriceTable(async () => {
    const result = await runWith(s.registry, ["sync", "--root", FIXTURES, ...common(s.env)], s.env, {
      now: "2026-10-09T12:00:00Z",
    });
    assert.equal(result.code, 1, result.err);
    assert.match(result.err, /\[default\] refused: Pricing & basis/);
    assert.match(result.err, /\[public\] refused: Pricing & basis/);
    const status = statusOf(s.env);
    assert.deepEqual(lastRunOf(status, "default"), { at: "2026-10-09T12:00:00.000Z", outcome: "refused" });
    assert.deepEqual(lastRunOf(status, "public"), { at: "2026-10-09T12:00:00.000Z", outcome: "refused" });
  });
});

test("a key missing is refused: exit 2, lastRun refused, status.json shows it", async () => {
  const s = await scene();
  const registry = registryFor(s.fake, async (_env, account) =>
    account === "default" ? KEYS.default : null,
  );
  const result = await runWith(registry, ["sync", "--root", FIXTURES, ...common(s.env)], s.env, {
    now: "2026-10-09T12:00:00Z",
  });
  assert.equal(result.code, 2, result.err);
  assert.match(result.err, /\[public\] publish: no Map key/);
  const status = statusOf(s.env);
  assert.deepEqual(lastRunOf(status, "public"), { at: "2026-10-09T12:00:00.000Z", outcome: "refused" });
  assert.deepEqual(lastRunOf(status, "default"), { at: "2026-10-09T12:00:00.000Z", outcome: "ok" });
});

test("a target that fails for any other reason is recorded as failed, exit 1", async () => {
  const s = await scene();
  s.fake.failWith("get_board", 500);
  s.fake.failWith("get_board", 500);
  const result = await runWith(s.registry, ["sync", "--root", FIXTURES, ...common(s.env)], s.env, {
    now: "2026-10-09T12:00:00Z",
  });
  assert.equal(result.code, 1, result.err);
  const status = statusOf(s.env);
  assert.equal(lastRunOf(status, "default")?.outcome, "failed");
  assert.equal(lastRunOf(status, "public")?.outcome, "ok");
});

test("a dry run, a held lock and a skipped target leave lastRun untouched", async () => {
  const s = await scene();
  const first = await runWith(s.registry, ["sync", "--root", FIXTURES, ...common(s.env)], s.env, {
    now: "2026-10-09T12:00:00Z",
  });
  assert.equal(first.code, 0, first.err);
  const stored = (name: string) => {
    const reader = openReader(s.env.db);
    assert.ok(reader);
    try {
      return readLastRun(reader, name);
    } finally {
      reader.close();
    }
  };
  const untouched = { at: "2026-10-09T12:00:00.000Z", outcome: "ok" };

  // a dry run
  const dry = await runWith(s.registry, ["sync", "--dry-run", "--root", FIXTURES, ...common(s.env)], s.env, {
    now: "2026-10-09T13:00:00Z",
  });
  assert.equal(dry.code, 0, dry.err);
  assert.deepEqual(stored("default"), untouched);
  assert.deepEqual(stored("public"), untouched);

  // a run that finds the instance lock held
  await withLock(
    INSTANCE_LOCK,
    async () => {
      const held = await runWith(s.registry, ["sync", "--root", FIXTURES, ...common(s.env)], s.env, {
        now: "2026-10-09T14:00:00Z",
      });
      assert.equal(held.code, 1);
    },
    { dir: s.env.dir },
  );
  assert.deepEqual(stored("default"), untouched);
  assert.deepEqual(stored("public"), untouched);

  // a target without a board id: the publish stage is skipped
  const localOnly = join(s.env.dir, "local-only.json");
  writeFileSync(
    localOnly,
    JSON.stringify({ timezone: "UTC", hostLabel: "testhost", publish: { boardId: null, url: MAP_URL } }),
  );
  const skipped = await runWith(
    s.registry,
    ["sync", "--root", FIXTURES, "--db", s.env.db, "--config", localOnly],
    s.env,
    { now: "2026-10-09T15:00:00Z" },
  );
  assert.equal(skipped.code, 0, skipped.err);
  assert.match(skipped.out, /publish skipped: no board configured/);
  assert.deepEqual(stored("default"), untouched);
});

test("a second sync against a held lock exits 1 and writes neither status.json nor lastRun", async () => {
  const s = await scene();
  assert.equal(existsSync(join(s.env.dir, "status.json")), false);
  await withLock(
    INSTANCE_LOCK,
    async () => {
      const result = await runWith(s.registry, ["sync", "--root", FIXTURES, ...common(s.env)], s.env, {
        now: "2026-10-09T12:00:00Z",
      });
      assert.equal(result.code, 1);
      assert.match(result.err, /another meter run is in progress/);
    },
    { dir: s.env.dir },
  );
  assert.equal(existsSync(join(s.env.dir, "status.json")), false);
  const reader = openReader(s.env.db);
  assert.ok(reader);
  assert.equal(readLastRun(reader, "default"), null);
  assert.equal(readLastRun(reader, "public"), null);
  reader.close();
});

test("meter status keeps the lastRun a sync wrote", async () => {
  const s = await scene();
  const registry = registryFor(s.fake, async (_env, account) =>
    account === "default" ? KEYS.default : null,
  );
  const synced = await runWith(registry, ["sync", "--root", FIXTURES, ...common(s.env)], s.env, {
    now: "2026-10-09T12:00:00Z",
  });
  assert.equal(synced.code, 2, synced.err);
  const later = await runWith(registry, ["status", ...common(s.env)], s.env, { now: "2026-10-09T18:00:00Z" });
  assert.equal(later.code, 0, later.err);
  const status = statusOf(s.env);
  assert.equal(status.generatedAt, "2026-10-09T18:00:00.000Z");
  assert.deepEqual(lastRunOf(status, "public"), { at: "2026-10-09T12:00:00.000Z", outcome: "refused" });
});

test("status.json keeps lastRun after a meter status", async () => {
  // the menu's project click is `meter projects <target> add <name>` and then `meter status`
  const s = await scene();
  const synced = await runWith(s.registry, ["sync", "--root", FIXTURES, ...common(s.env)], s.env, {
    now: "2026-10-09T12:00:00Z",
  });
  assert.equal(synced.code, 0, synced.err);
  const added = await runWith(
    s.registry,
    ["projects", "public", "add", "secret-alpha", ...common(s.env)],
    s.env,
  );
  assert.equal(added.code, 0, added.err);
  const refreshed = await runWith(s.registry, ["status", ...common(s.env)], s.env, {
    now: "2026-10-09T12:05:00Z",
  });
  assert.equal(refreshed.code, 0, refreshed.err);
  const status = statusOf(s.env);
  assert.deepEqual(lastRunOf(status, "public"), { at: "2026-10-09T12:00:00.000Z", outcome: "ok" });
  const secret = status.targets
    ?.find((t) => t.name === "public")
    ?.projects.find((p) => p.name === "secret-alpha");
  assert.equal(secret?.on, true);
});

test("a target no sync ever ran has lastRun null", async () => {
  const s = await scene();
  const result = await runWith(s.registry, ["status", "--dry-run", ...common(s.env)], s.env);
  assert.equal(result.code, 0, result.err);
  const status = JSON.parse(result.out) as StatusObject;
  assert.deepEqual(
    status.targets?.map((target) => [target.name, target.lastRun]),
    [
      ["default", null],
      ["public", null],
    ],
  );
});

test("a renamed target does not inherit the lastRun of the old name", async () => {
  const s = await scene();
  const synced = await runWith(s.registry, ["sync", "--root", FIXTURES, ...common(s.env)], s.env, {
    now: "2026-10-09T12:00:00Z",
  });
  assert.equal(synced.code, 0, synced.err);
  editTarget(s.env, "public", (target) => {
    target.name = "landing";
  });
  const result = await runWith(s.registry, ["status", "--dry-run", ...common(s.env)], s.env);
  assert.equal(result.code, 0, result.err);
  const status = JSON.parse(result.out) as StatusObject;
  assert.deepEqual(
    status.targets?.map((target) => target.name),
    ["default", "landing"],
  );
  assert.equal(lastRunOf(status, "landing"), null);
  assert.equal(lastRunOf(status, "default")?.outcome, "ok");
});

test("meter projects --json has no lastRun key", async () => {
  const s = await scene();
  const synced = await runWith(s.registry, ["sync", "--root", FIXTURES, ...common(s.env)], s.env, {
    now: "2026-10-09T12:00:00Z",
  });
  assert.equal(synced.code, 0, synced.err);
  const listed = await runWith(s.registry, ["projects", "--json", ...common(s.env)], s.env);
  assert.equal(listed.code, 0, listed.err);
  const targets = (JSON.parse(listed.out) as { targets: Record<string, unknown>[] }).targets;
  assert.equal(targets.length, 2);
  for (const target of targets) assert.equal("lastRun" in target, false);
});
