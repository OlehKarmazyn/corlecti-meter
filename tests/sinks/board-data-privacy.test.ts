import assert from "node:assert/strict";
import { test } from "node:test";
import { openStore } from "../../src/store/index.js";
import { writeLimitSnapshot } from "../../src/store/limits.js";
import { ingestFixtures } from "../cli/rollup-helpers.js";
import { common, mapEnv, registryFor, runWith } from "./cli-helpers.js";
import { FakeMap } from "./fake-map.js";
import { TableServer } from "./table-server.js";
import { scene, tableRows } from "./targets-helpers.js";

// What the new tables can carry: counts, names the target already shows, and the limit windows. No path, no host on
// the account's windows, no minute or second of any work.

async function published() {
  const fake = new FakeMap();
  const server = new TableServer();
  fake.datasetHandler = server.handler;
  const board = fake.addBoard("AI Usage · test");
  const env = mapEnv(board, { limits: { publish: true } });
  await ingestFixtures(env);
  const store = openStore(env.db);
  writeLimitSnapshot(store, "2026-10-09T10:00:29.700Z", [
    { window: "seven_day", utilization: 41, resetsAt: "2026-10-14T19:59:59.815Z" },
    { window: "five_hour", utilization: 12, resetsAt: "2026-10-09T14:59:59.815Z" },
  ]);
  store.close();
  const registry = registryFor(fake);
  const init = await runWith(registry, ["map", "init", "--board-id", board, ...common(env)], env);
  assert.equal(init.code, 0, init.err);
  const run = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(run.code, 0, run.err);
  return { server, board };
}

test("hours rows carry only a date, a host and 24 counts", async () => {
  const { server } = await published();
  const rows = [...server.byTitle("Requests by hour").rows];
  assert.ok(rows.length > 0, "control: the table has rows");
  for (const [key, values] of rows) {
    assert.match(key, /^\d{4}-\d{2}-\d{2}\|[^|]+$/);
    for (const [column, cell] of Object.entries(values)) {
      if (/^h\d\d$/.test(column)) assert.equal(typeof cell === "number" || typeof cell === "string", true);
      else assert.ok(column === "date" || column === "host", column);
    }
    assert.ok(Object.keys(values).filter((c) => /^h\d\d$/.test(c)).length <= 24);
  }
});

test("limitsNow has no host column and its times sit on whole minutes", async () => {
  const { server } = await published();
  const table = server.byTitle("Plan limits now");
  assert.ok(!table.columns.some((c) => c.id === "host"));
  assert.equal(table.rows.size, 2, "control: a row per window");
  for (const values of table.rows.values()) {
    for (const column of ["resets_at", "fetched_at", "problem_since", "split_from", "split_to"]) {
      const cell = values[column];
      if (typeof cell === "string") assert.match(cell, /:00(\.000)?Z$/, column);
    }
  }
});

test("no new table holds a path", async () => {
  const { server } = await published();
  for (const title of ["Prompts by day", "Requests by hour", "Plan limits now"]) {
    const text = JSON.stringify([...server.byTitle(title).rows]);
    assert.doesNotMatch(text, /\/Users\/|\/work\/|\/home\//, title);
  }
});

test("a list target gets prompts folded and per model, and no hours, sessions or limits", async () => {
  const s = await scene();
  const run = await runWith(s.registry, ["publish", "--target", "public", ...common(s.env)], s.env);
  assert.equal(run.code, 0, run.err);
  const onB = [...s.server.tables.values()].filter((t) => t.boardId === s.boardB).map((t) => t.title);
  assert.ok(onB.includes("Prompts by day"));
  assert.ok(!onB.includes("Requests by hour"));
  assert.ok(!onB.includes("Plan limits now"));
  assert.ok(!onB.includes("Plan limits by week"));
  assert.ok(
    tableRows(s.server, s.boardB, "Activity by day").every(
      (r) => r.sessions === null || r.sessions === undefined,
    ),
  );
  assert.doesNotMatch(JSON.stringify(tableRows(s.server, s.boardB, "Prompts by day")), /secret-|"app"/);
});
