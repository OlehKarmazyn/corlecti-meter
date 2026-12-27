import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { openStore } from "../../src/store/index.js";
import { type LimitReading, writeLimitReadings } from "../../src/store/limits.js";
import { type Env, ingestFixtures, tempEnv } from "../cli/rollup-helpers.js";
import { common, MAP_URL, mapEnv, registryFor, runWith } from "./cli-helpers.js";
import { FakeMap } from "./fake-map.js";
import { TableServer } from "./table-server.js";

// The call budget on a fixture store: 9 complete weeks of hourly readings (the 8 newest kept = 8 × 168 = 1 344 rows), a
// backfill of at most 3 `upsert_rows` (500 rows a call), nothing on a run with no new reading, one call for a reading in a
// new hour, and the oldest kept week's rows deleted when a new week starts. Now is 2026-10-09T12:00Z (runWith's default).

const TITLE = "Plan limit by hour of week";
const HOUR_MS = 3_600_000;
const WEEK_MS = 7 * 24 * HOUR_MS;

/** One reading at half past every hour of each of 9 weeks, the newest resetting 2026-10-07T20:00Z (before now). */
function nineWeeks(): LimitReading[] {
  const readings: LimitReading[] = [];
  for (let week = 0; week < 9; week++) {
    const reset = Date.parse("2026-10-07T20:00:00.000Z") - (8 - week) * WEEK_MS;
    for (let hour = 0; hour < 168; hour++) {
      readings.push({
        at: new Date(reset - WEEK_MS + hour * HOUR_MS + 30 * 60_000).toISOString(),
        window: "seven_day",
        utilization: Math.round((hour * 100) / 168),
        resetsAt: new Date(reset).toISOString(),
        source: "statusline",
      });
    }
  }
  return readings;
}

function write(env: Env, readings: LimitReading[]): void {
  const store = openStore(env.db);
  ensurePricingVersion(store);
  writeLimitReadings(store, readings, { tier: null, name: "Max 5x", origin: "claude_code" });
  store.close();
}

async function board() {
  const fake = new FakeMap();
  const server = new TableServer();
  fake.datasetHandler = server.handler;
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId, { limits: { publish: true } });
  await ingestFixtures(env);
  write(env, nineWeeks());
  const registry = registryFor(fake);
  const init = await runWith(registry, ["map", "init", "--board-id", boardId, ...common(env)], env);
  assert.equal(init.code, 0, init.err);
  return { fake, server, env, registry };
}

/** The calls of one tool that went to the curve table, from the wire call at `from` on. */
function curveCalls(fake: FakeMap, server: TableServer, tool: string, from: number) {
  const id = server.byTitle(TITLE).id;
  return fake.wire.slice(from).filter((c) => c.tool === tool && c.args.datasetId === id);
}

test("weeks: calls: a dry run on 9 stored weeks counts the 8 kept weeks' rows", async () => {
  const { env, registry } = await board();
  const dry = await runWith(registry, ["publish", "--dry-run", ...common(env)], env);
  assert.equal(dry.code, 0, dry.err);
  assert.match(dry.out, /^Plan limit by hour of week \(dry run\): rows added 1344,/m);
});

test("weeks: calls: the backfill is at most 3 upsert_rows; the next run sends none", async (t) => {
  const { fake, server, env, registry } = await board();
  const first = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(first.code, 0, first.err);
  assert.equal(server.byTitle(TITLE).rows.size, 1344);
  const backfill = curveCalls(fake, server, "upsert_rows", 0);
  assert.ok(backfill.length <= 3, `backfill calls: ${backfill.length}`);
  const written = fake.calls("upsert_rows").reduce((n, c) => n + (c.args.rows as unknown[]).length, 0);
  t.diagnostic(
    `backfill upsert_rows: ${backfill.length}; first publish rows written across all slots: ${written}`,
  );
  const mark = fake.wire.length;
  const again = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(again.code, 0, again.err);
  assert.equal(curveCalls(fake, server, "upsert_rows", mark).length, 0);
  assert.equal(curveCalls(fake, server, "delete_rows", mark).length, 0);
});

test("weeks: calls: the first reading of a new week is one upsert and deletes the oldest kept week's keys only", async (t) => {
  const { fake, server, env, registry } = await board();
  assert.equal((await runWith(registry, ["publish", ...common(env)], env)).code, 0);
  write(env, [
    {
      at: "2026-10-09T10:15:00.000Z",
      window: "seven_day",
      utilization: 3,
      resetsAt: "2026-10-14T20:00:00.000Z",
      source: "statusline",
    },
  ]);
  const mark = fake.wire.length;
  const run = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(run.code, 0, run.err);
  const upserts = curveCalls(fake, server, "upsert_rows", mark);
  assert.ok(upserts.length <= 1, `upserts: ${upserts.length}`);
  assert.deepEqual(
    upserts.flatMap((c) => (c.args.rows as { key: string }[]).map((r) => r.key)),
    ["2026-10-14|38"],
  );
  const deletes = curveCalls(fake, server, "delete_rows", mark);
  const deleted = deletes.flatMap((c) => c.args.keys as string[]);
  t.diagnostic(
    `new week: ${upserts.length} upsert_rows, ${deletes.length} delete_rows (${deleted.length} keys)`,
  );
  assert.equal(deleted.length, 168);
  assert.ok(
    deleted.every((key) => key.startsWith("2026-08-19|")),
    "only the oldest kept week's keys",
  );
  // the Map takes at most 100 keys a delete_rows: one week's 168 rows are two calls
  assert.equal(deletes.length, 2);
  assert.equal(server.byTitle(TITLE).rows.size, 1344 - 168 + 1);
});

test("weeks: calls: one reading in a new hour of the running week is exactly one upsert and no delete", async () => {
  const { fake, server, env, registry } = await board();
  write(env, [
    {
      at: "2026-10-09T10:15:00.000Z",
      window: "seven_day",
      utilization: 3,
      resetsAt: "2026-10-14T20:00:00.000Z",
      source: "statusline",
    },
  ]);
  assert.equal((await runWith(registry, ["publish", ...common(env)], env)).code, 0);
  write(env, [
    {
      at: "2026-10-09T11:20:00.000Z",
      window: "seven_day",
      utilization: 4,
      resetsAt: "2026-10-14T20:00:00.000Z",
      source: "statusline",
    },
  ]);
  const mark = fake.wire.length;
  const run = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(run.code, 0, run.err);
  const upserts = curveCalls(fake, server, "upsert_rows", mark);
  assert.equal(upserts.length, 1);
  assert.deepEqual(
    upserts.flatMap((c) => (c.args.rows as { key: string }[]).map((r) => r.key)),
    ["2026-10-14|39"],
  );
  assert.equal(curveCalls(fake, server, "delete_rows", mark).length, 0);
});

test("weeks: calls: a file target's limitCurve.jsonl holds the rows the Map got", async () => {
  const fake = new FakeMap();
  const server = new TableServer();
  fake.datasetHandler = server.handler;
  const boardId = fake.addBoard("AI Usage · test");
  const env = tempEnv({
    statusPath: "~/status.json",
    limits: { publish: true },
    publish: [
      { name: "map", boardId, url: MAP_URL },
      { name: "file", kind: "file", dir: "~/export" },
    ],
  });
  await ingestFixtures(env);
  write(env, nineWeeks());
  const registry = registryFor(fake);
  const init = await runWith(
    registry,
    ["map", "init", "--target", "map", "--board-id", boardId, ...common(env)],
    env,
  );
  assert.equal(init.code, 0, init.err);
  const run = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(run.code, 0, run.err);
  const sent = curveCalls(fake, server, "upsert_rows", 0)
    .flatMap((c) => c.args.rows as { key: string; values: Record<string, unknown> }[])
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const filed = readFileSync(join(env.dir, "export", "limitCurve.jsonl"), "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const { key, ...values } = JSON.parse(line) as Record<string, unknown>;
      return { key: key as string, values };
    })
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  assert.equal(sent.length, 1344);
  assert.deepEqual(filed, sent);
});
