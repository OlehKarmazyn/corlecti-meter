import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { openStore } from "../../src/store/index.js";
import { writeLimitSnapshot } from "../../src/store/limits.js";
import { ingestFixtures } from "../cli/rollup-helpers.js";
import { common, MAP_URL, mapEnv, registryFor, runWith } from "./cli-helpers.js";
import { FakeMap } from "./fake-map.js";
import { TableServer } from "./table-server.js";

// The publish switch `tables`: a switched-off slot is not created, listed for, read, written or deleted from; the rows
// already on the board stay; the other slots publish.

async function board(tables: Record<string, boolean> | null) {
  const fake = new FakeMap();
  const server = new TableServer();
  fake.datasetHandler = server.handler;
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId, {
    limits: { publish: true },
    publish: { boardId, url: MAP_URL, ...(tables === null ? {} : { tables }) },
  });
  await ingestFixtures(env);
  const store = openStore(env.db);
  writeLimitSnapshot(store, "2026-10-09T10:00:00.000Z", [
    { window: "seven_day", utilization: 41, resetsAt: "2026-10-14T19:59:59.815Z" },
  ]);
  store.close();
  const registry = registryFor(fake);
  const init = await runWith(registry, ["map", "init", "--board-id", boardId, ...common(env)], env);
  assert.equal(init.code, 0, init.err);
  return { fake, server, env, registry, boardId };
}

const DATASET_TOOLS = new Set([
  "create_dataset",
  "list_datasets",
  "query_dataset",
  "upsert_rows",
  "delete_rows",
  "update_dataset",
]);

const TITLES = [
  "Prompts by day",
  "Requests by hour",
  "Plan limits by week",
  "Plan limits now",
  "Plan limit by hour of week",
];

test("every switch on (the default): all seven tables exist", async () => {
  const { server, env, registry } = await board(null);
  const run = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(run.code, 0, run.err);
  assert.deepEqual(
    [...server.tables.values()].map((t) => t.title).sort(),
    ["Activity by day", ...TITLES, "Usage by day"].sort(),
  );
});

test("a slot switched off from the start is never created and nothing on the wire names it", async () => {
  const { fake, server, env, registry } = await board({
    prompts: false,
    hours: false,
    limitsNow: false,
    limitCurve: false,
  });
  const run = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(run.code, 0, run.err);
  assert.deepEqual([...server.tables.values()].map((t) => t.title).sort(), [
    "Activity by day",
    "Plan limits by week",
    "Usage by day",
  ]);
  assert.doesNotMatch(run.out, /Prompts by day|Requests by hour|Plan limits now/);
  // the agent doc, a text block, names every table on every board; only the dataset tools are scanned
  for (const call of fake.wire.filter((c) => DATASET_TOOLS.has(c.tool))) {
    assert.doesNotMatch(JSON.stringify(call.args), /Prompts by day|Requests by hour|Plan limits now/);
  }
});

test("a slot switched off later: its rows stay and no request names its table; the others still publish", async () => {
  const { fake, server, env, registry } = await board(null);
  const first = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(first.code, 0, first.err);
  const ids = Object.fromEntries(
    ["Prompts by day", "Requests by hour", "Plan limits now"].map((t) => [t, server.byTitle(t).id]),
  );
  const held = Object.fromEntries(
    Object.keys(ids).map((t) => [t, JSON.stringify([...server.byTitle(t).rows])]),
  );
  assert.ok(
    Object.values(held).every((rows) => rows.length > 4),
    "control: the three tables hold rows",
  );

  const config = JSON.parse(readFileSync(env.config, "utf8")) as { publish: Record<string, unknown> };
  config.publish.tables = { prompts: false, hours: false, limitsNow: false };
  writeFileSync(env.config, JSON.stringify(config));
  const store = openStore(env.db);
  writeLimitSnapshot(store, "2026-10-09T11:00:00.000Z", [
    { window: "seven_day", utilization: 55, resetsAt: "2026-10-14T19:59:59.815Z" },
  ]);
  store.close();
  fake.wire.length = 0;
  const second = await runWith(registry, ["publish", ...common(env)], env, { now: "2026-10-09T13:00:00Z" });
  assert.equal(second.code, 0, second.err);

  for (const call of fake.wire) {
    const text = JSON.stringify(call.args);
    for (const id of Object.values(ids))
      assert.ok(!text.includes(id), `${call.tool} named a switched-off table`);
  }
  for (const [title, rows] of Object.entries(held)) {
    assert.equal(JSON.stringify([...server.byTitle(title).rows]), rows, `${title} is untouched`);
  }
  const weeks = [...server.byTitle("Plan limits by week").rows];
  assert.equal(weeks[0]?.[1].used_pct, 55, "the limits table still publishes");
});
