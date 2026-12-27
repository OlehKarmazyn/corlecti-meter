import assert from "node:assert/strict";
import { test } from "node:test";
import { FIXTURES, seedProject } from "../cli/rollup-helpers.js";
import { common, runWith } from "./cli-helpers.js";
import type { FakeMap, WireCall } from "./fake-map.js";
import { scene } from "./targets-helpers.js";

// The text side: per target, an hour that changed nothing costs one counted call (the outline), an hour with news costs
// two (the outline and one update_blocks). `upsert_rows` is exempt, and the wire has no handshake.

const counted = (fake: FakeMap, from: number): WireCall[] =>
  fake.wire.slice(from).filter((call) => call.tool !== "upsert_rows");

test("an idle second publish costs exactly one counted call per target: the outline", async () => {
  const { fake, env, registry } = await scene();
  const first = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(first.code, 0, first.err);
  const from = fake.wire.length;
  const second = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(second.code, 0, second.err);
  const calls = counted(fake, from);
  assert.deepEqual(
    calls.map((c) => c.tool),
    ["get_board", "get_board"],
  );
  assert.deepEqual(
    calls.map((c) => c.args.detail),
    ["outline", "outline"],
  );
  assert.ok(calls.every((c) => c.args.blockIds === undefined));
});

test("an active hour costs the outline and one update_blocks per target", async () => {
  const { fake, env, registry } = await scene();
  await runWith(registry, ["publish", ...common(env)], env);
  seedProject(env, "fresh", { tsUtc: "2026-10-09T11:30:00.000Z", input: 100_000 });
  const from = fake.wire.length;
  const second = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(second.code, 0, second.err);
  assert.deepEqual(
    counted(fake, from).map((c) => c.tool),
    ["get_board", "update_blocks", "get_board", "update_blocks"],
  );
});

test("sync: an idle hour is one counted call per target, an active hour two", async () => {
  const { fake, env, registry } = await scene();
  const sync = ["sync", "--root", FIXTURES, ...common(env)];
  const first = await runWith(registry, sync, env);
  assert.equal(first.code, 0, first.err);
  let from = fake.wire.length;
  const idle = await runWith(registry, sync, env);
  assert.equal(idle.code, 0, idle.err);
  assert.deepEqual(
    counted(fake, from).map((c) => c.tool),
    ["get_board", "get_board"],
  );
  seedProject(env, "fresh", { tsUtc: "2026-10-09T11:30:00.000Z", input: 100_000 });
  from = fake.wire.length;
  const active = await runWith(registry, sync, env);
  assert.equal(active.code, 0, active.err);
  assert.deepEqual(
    counted(fake, from).map((c) => c.tool),
    ["get_board", "update_blocks", "get_board", "update_blocks"],
  );
});
