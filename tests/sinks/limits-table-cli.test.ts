import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { openStore } from "../../src/store/index.js";
import { writeLimitSnapshot } from "../../src/store/limits.js";
import { ingestFixtures } from "../cli/rollup-helpers.js";
import { common, mapEnv, registryFor, runWith } from "./cli-helpers.js";
import { FakeMap } from "./fake-map.js";
import { TableServer } from "./table-server.js";
import { scene } from "./targets-helpers.js";

// C2: the plan-limits table exists only when `limits.publish` and the store holds at least one week.

async function boardWith(limits: { publish: boolean } | null, snapshots: boolean) {
  const fake = new FakeMap();
  const server = new TableServer();
  fake.datasetHandler = server.handler;
  const board = fake.addBoard("AI Usage · test");
  const env = mapEnv(board, limits === null ? {} : { limits });
  await ingestFixtures(env);
  if (snapshots) {
    const store = openStore(env.db);
    writeLimitSnapshot(store, "2026-10-09T10:00:00.000Z", [
      { window: "seven_day", utilization: 41, resetsAt: "2026-10-14T19:59:59.815Z" },
    ]);
    store.close();
  }
  const registry = registryFor(fake);
  const init = await runWith(registry, ["map", "init", "--board-id", board, ...common(env)], env);
  assert.equal(init.code, 0, init.err);
  return { fake, server, env, registry };
}

test("limits off (the default) with stored weeks: publish makes no third table and prints no third line", async () => {
  const { server, env, registry } = await boardWith(null, true);
  const result = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  assert.equal(server.tables.size, 4, "usage, activity, prompts and hours; no limits table");
  assert.doesNotMatch(result.out, /Plan limits by week|Plan limits now/);
});

test("limits on without a stored week: no third table", async () => {
  const { server, env, registry } = await boardWith({ publish: true }, false);
  const result = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  assert.equal(server.tables.size, 4, "usage, activity, prompts and hours; no limits table");
  assert.doesNotMatch(result.out, /Plan limits by week|Plan limits now/);
});

test("limits on with a stored week: the third table gets one row; the next run leaves it unchanged", async () => {
  const { server, env, registry } = await boardWith({ publish: true }, true);
  const first = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(first.code, 0, first.err);
  assert.match(
    first.out,
    /^Plan limits by week: rows added 1, changed 0, unchanged 0, deleted 0, refused 0$/m,
  );
  const rows = [...server.byTitle("Plan limits by week").rows];
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.[0], "2026-10-14");
  assert.equal(rows[0]?.[1].used_pct, 41);
  assert.equal(rows[0]?.[1].complete, false);
  const second = await runWith(registry, ["publish", ...common(env)], env);
  assert.match(
    second.out,
    /^Plan limits by week: rows added 0, changed 0, unchanged 1, deleted 0, refused 0$/m,
  );
});

test("views in the text: a dry run prints `would set view <title>` and sends none; a real run `set view`; the next none", async () => {
  const { fake, env, registry } = await boardWith({ publish: true }, true);
  const dry = await runWith(registry, ["publish", "--dry-run", ...common(env)], env);
  assert.equal(dry.code, 0, dry.err);
  assert.match(dry.out, /^would set view Usage by day$/m);
  assert.match(dry.out, /^would set view Activity by day$/m);
  assert.match(dry.out, /^would set view Plan limits by week$/m);
  assert.match(dry.out, /^would set view Plan limits now$/m);
  assert.equal(fake.calls("update_dataset").length, 0);
  const real = await runWith(registry, ["publish", ...common(env)], env);
  assert.match(real.out, /^set view Usage by day$/m);
  assert.match(real.out, /^set view Activity by day$/m);
  assert.match(real.out, /^set view Plan limits by week$/m);
  assert.equal(fake.calls("update_dataset").length, 7);
  const again = await runWith(registry, ["publish", ...common(env)], env);
  assert.doesNotMatch(again.out, /set view/);
  assert.equal(fake.calls("update_dataset").length, 7);
});

/** the data-table tools; the agent doc text block names the table on every board, so text blocks are not scanned */
const TABLE_TOOLS = new Set([
  "create_dataset",
  "list_datasets",
  "query_dataset",
  "upsert_rows",
  "delete_rows",
  "update_dataset",
]);

test("privacy: limits off, no table request names the plan-limits table or a weekly percentage (positive control: on, one does)", async () => {
  const off = await boardWith(null, true);
  await runWith(off.registry, ["publish", ...common(off.env)], off.env);
  const offWire = JSON.stringify(off.fake.wire.filter((c) => TABLE_TOOLS.has(c.tool)).map((c) => c.args));
  assert.doesNotMatch(offWire, /corlecti-meter:limits|Plan limits by week|used_pct/);
  const on = await boardWith({ publish: true }, true);
  await runWith(on.registry, ["publish", ...common(on.env)], on.env);
  const onWire = JSON.stringify(on.fake.wire.filter((c) => TABLE_TOOLS.has(c.tool)).map((c) => c.args));
  assert.match(onWire, /corlecti-meter:limits@1/);
  assert.match(onWire, /"used_pct":41/);
});

test("privacy: a plan-limits row holds no host, no path, and no time but the latest reading's", async () => {
  const { server, env, registry } = await boardWith({ publish: true }, true);
  await runWith(registry, ["publish", ...common(env)], env);
  const [, row] = [...server.byTitle("Plan limits by week").rows][0] ?? [];
  assert.deepEqual(Object.keys(row ?? {}), [
    "week_end",
    "week_start",
    "used_pct",
    "cost_usd",
    "usd_per_pct",
    "claude_code_pct",
    "cowork_pct",
    "chat_pct",
    "other_pct",
    "complete",
    "readings",
    "last_reading_at",
    "plan",
    "delta_pct",
    "pace_pct",
    "staleness_h",
    "first_reading_at",
    "plan_origin",
    "level_pct",
    "granted_pct",
  ]);
  const times = Object.entries(row ?? {}).filter(([, v]) => typeof v === "string" && /T\d{2}:/.test(v));
  assert.deepEqual(
    times.map(([k]) => k),
    ["last_reading_at", "first_reading_at"],
  );
  assert.doesNotMatch(JSON.stringify(row), /\/|-Users-/);
});

test("privacy: with limits on, a target with a project list gets no Plan limits by week, not even a create (control: the all-projects board has it)", async () => {
  const s = await scene();
  const config = JSON.parse(readFileSync(s.env.config, "utf8"));
  writeFileSync(s.env.config, JSON.stringify({ ...config, limits: { publish: true } }));
  const store = openStore(s.env.db);
  writeLimitSnapshot(store, "2026-10-09T10:00:00.000Z", [
    { window: "seven_day", utilization: 41, resetsAt: "2026-10-14T19:59:59.815Z" },
  ]);
  store.close();
  const result = await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  assert.equal(result.code, 0, result.err);
  const titles = (board: string) =>
    [...s.server.tables.values()]
      .filter((t) => t.boardId === board)
      .map((t) => t.title)
      .sort();
  assert.deepEqual(titles(s.boardA), [
    "Activity by day",
    "Plan limit by hour of week",
    "Plan limits by week",
    "Plan limits now",
    "Prompts by day",
    "Requests by hour",
    "Usage by day",
  ]);
  assert.deepEqual(titles(s.boardB), ["Activity by day", "Prompts by day", "Usage by day"]);
  const toPublic = s.fake.wire.filter((c) => c.args.boardId === s.boardB);
  assert.doesNotMatch(
    JSON.stringify(
      toPublic.filter((c) => c.tool !== "update_blocks" && c.tool !== "apply_map").map((c) => c.args),
    ),
    /corlecti-meter:limits|Plan limits by week|Plan limits now|used_pct/,
  );
  assert.doesNotMatch(result.out, /^\[public\] Plan limits (by week|now)/m);
});

test("a reset that moves within one local day: one row for that week, nothing deleted, the run is not refused", async () => {
  const { server, env, registry } = await boardWith({ publish: true }, true);
  const first = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(first.code, 0, first.err);
  const store = openStore(env.db);
  writeLimitSnapshot(store, "2026-10-09T11:00:00.000Z", [
    { window: "seven_day", utilization: 43, resetsAt: "2026-10-14T21:00:00.000Z" },
  ]);
  store.close();
  const second = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(second.code, 0, second.err);
  assert.match(
    second.out,
    /^Plan limits by week: rows added 0, changed 1, unchanged 0, deleted 0, refused 0$/m,
  );
  const rows = [...server.byTitle("Plan limits by week").rows];
  assert.deepEqual(
    rows.map(([key, values]) => [key, values.used_pct, values.readings]),
    [["2026-10-14", 43, "2"]],
  );
});
