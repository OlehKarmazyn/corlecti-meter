import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commands } from "../../src/cli/index.js";
import { mapInitCommand } from "../../src/cli/map.js";
import { preparePublish, publishCommand } from "../../src/cli/publish.js";
import { syncCommand } from "../../src/cli/sync.js";
import { loadConfig } from "../../src/config/index.js";
import { readKey } from "../../src/secrets/index.js";
import { SinkRefusal } from "../../src/sinks/corlecti-map/client.js";
import { openReader } from "../../src/store/sources.js";
import { readRepublishPending } from "../../src/store/sync-state.js";
import { FIXTURES, ingestFixtures, staleStorePrices } from "../cli/rollup-helpers.js";
import { common, MAP_URL, mapEnv, registryFor, runWith, withOversizedPriceTable } from "./cli-helpers.js";
import { FakeMap } from "./fake-map.js";
import { boardText, editTarget, KEYS, keyFor, type Scene, scene, tableRows } from "./targets-helpers.js";

// One store, one ingest, every target in turn, each with its own board, key, list, host label and byHour.

const writesSent = (fake: FakeMap, boardId: string): number =>
  fake.wire.filter(
    (c) => c.args.boardId === boardId && (c.tool === "apply_map" || c.tool === "update_blocks"),
  ).length;

async function bothPublished(options?: Parameters<typeof scene>[0]): Promise<Scene> {
  const s = await scene(options);
  const first = await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  assert.equal(first.code, 0, first.err);
  return s;
}

test("targets: a second run writes 0 on both boards", async () => {
  const s = await bothPublished();
  const sentA = writesSent(s.fake, s.boardA);
  const sentB = writesSent(s.fake, s.boardB);
  assert.ok(sentA > 0 && sentB > 0, "the first run wrote both boards");
  const second = await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  assert.equal(second.code, 0, second.err);
  assert.match(second.out, /^\[default\] 0 writes, 11 unchanged, \d+ calls$/m);
  assert.match(second.out, /^\[public\] 0 writes, 11 unchanged, \d+ calls$/m);
  assert.equal(writesSent(s.fake, s.boardA), sentA);
  assert.equal(writesSent(s.fake, s.boardB), sentB);
});

test("targets: each client sends only its own key and its own board", async () => {
  const s = await bothPublished();
  await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  const onA = s.fake.wire.filter((c) => c.args.boardId === s.boardA);
  const onB = s.fake.wire.filter((c) => c.args.boardId === s.boardB);
  assert.ok(onA.length > 0 && onB.length > 0);
  for (const call of onA) assert.equal(call.authorization, `Bearer ${KEYS.default}`);
  for (const call of onB) assert.equal(call.authorization, `Bearer ${KEYS.public}`);
  assert.deepEqual([...s.fake.boardIdsOnWire()].sort(), [s.boardA, s.boardB].sort());
  assert.deepEqual(s.asked, ["default", "public", "default", "public"]);
  const everything = s.fake.wire.map((c) => c.bodyText).join("\n");
  assert.ok(!everything.includes(KEYS.default) && !everything.includes(KEYS.public), "no key in any body");
});

test("targets: a failing target does not stop the next and the exit is the worst", async () => {
  const s = await scene();
  const noDefaultKey = registryFor(s.fake, async (_env, account) =>
    account === "default" ? null : keyFor(account),
  );
  const run = await runWith(noDefaultKey, ["publish", ...common(s.env)], s.env);
  assert.equal(run.code, 2, run.err);
  assert.match(run.err, /^\[default\] publish: no Map key/m);
  assert.match(run.out, /^\[public\] updated Today · 2026-10-09$/m);
  assert.ok(s.fake.find(s.boardB, "Today · 2026-10-09"), "the public board was written");
  assert.equal(s.fake.find(s.boardA, "Today · 2026-10-09"), undefined, "the default board was not");
});

test("targets: the exit is 2 when one target is refused (2) and another fails while working (1)", async () => {
  const s = await scene();
  s.fake.boards.delete(s.boardA);
  const noPublicKey = registryFor(s.fake, async (_env, account) =>
    account === "public" ? null : keyFor(account),
  );
  const run = await runWith(noPublicKey, ["publish", ...common(s.env)], s.env);
  assert.equal(run.code, 2, run.err);
  assert.match(run.err, /^\[default\] publish: .*Board not found/m);
  assert.match(run.err, /^\[public\] publish: no Map key/m);
  const onlyBoardMissing = await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  assert.equal(onlyBoardMissing.code, 1, "a failure while working is 1, and the public target still ran");
  assert.ok(s.fake.find(s.boardB, "Today · 2026-10-09"));
});

test("targets: each client is allowed its own board only", async () => {
  const s = await scene();
  const config = loadConfig({ path: s.env.config, env: { HOME: s.env.dir }, flags: { db: s.env.db } });
  const io = { env: { HOME: s.env.dir }, out: () => {}, err: () => {} };
  const deps = { fetch: s.fake.fetch, readKey: async (_env: unknown, account: string) => keyFor(account) };
  const [first, second] = config.targets;
  assert.ok(first && second);
  const forDefault = await preparePublish({ config, io, target: first }, deps);
  const forPublic = await preparePublish({ config, io, target: second }, deps);
  const before = s.fake.wire.length;
  await assert.rejects(forPublic.client.callTool("get_board", { boardId: s.boardA }), SinkRefusal);
  await assert.rejects(forDefault.client.callTool("get_board", { boardId: s.boardB }), SinkRefusal);
  assert.equal(s.fake.wire.length, before, "a call for the other board never left the client");
  const own = await forPublic.client.callTool("get_board", {
    boardId: s.boardB,
    detail: "outline",
    format: "tree",
  });
  assert.equal(own.isError, false);
});

/**
 * Every board's `Pricing & basis` is over the block body (a scripted oversized block): each target that has a key refuses it
 * and writes the rest. `first` says which target has no key.
 */
async function oversizedPricing(
  first: "key" | "blocks",
): Promise<{ s: Scene; code: number; out: string; err: string }> {
  const s = await scene({ projects: "all", byHour: true, hostLabel: "neutral" });
  // `key`: the first target has no key (2) and the second has refused blocks (1); `blocks`: the other way round
  const missing = first === "key" ? "default" : "public";
  const registry = registryFor(s.fake, async (_env, account) =>
    account === missing ? null : keyFor(account),
  );
  let run = { code: -1, out: "", err: "" };
  await withOversizedPriceTable(async () => {
    run = await runWith(registry, ["publish", ...common(s.env)], s.env);
  });
  return { s, ...run };
}

test("targets: the exit is the worst of the targets, a missing key (2) first and refused blocks (1) after", async () => {
  const { code, err } = await oversizedPricing("key");
  assert.match(err, /^\[default\] publish: no Map key/m);
  assert.match(err, /^\[public\] refused: Pricing & basis/m);
  assert.equal(code, 2);
});

test("targets: the exit is the worst of the targets, refused blocks (1) first and a missing key (2) after", async () => {
  const { code, err } = await oversizedPricing("blocks");
  assert.match(err, /^\[default\] refused: Pricing & basis/m);
  assert.match(err, /^\[public\] publish: no Map key/m);
  assert.equal(code, 2);
});

test("sync: the exit is the worst of the targets, a missing key (2) first and refused blocks (1) after", async () => {
  const s = await scene({ projects: "all", byHour: true, hostLabel: "neutral" });
  const registry = registryFor(s.fake, async (_env, account) =>
    account === "default" ? null : keyFor(account),
  );
  let run = { code: -1, out: "", err: "" };
  await withOversizedPriceTable(async () => {
    run = await runWith(registry, ["sync", "--root", FIXTURES, ...common(s.env)], s.env);
  });
  assert.match(run.err, /^\[default\] publish: no Map key/m);
  assert.match(run.err, /^\[public\] refused: Pricing & basis/m);
  assert.equal(run.code, 2);
});

test("targets: two labels in one run give two row hosts in the tables of their own boards", async () => {
  const s = await bothPublished({ projects: "all", byHour: true, hostLabel: "neutral" });
  for (const table of ["Usage by day", "Activity by day"]) {
    const a = tableRows(s.server, s.boardA, table);
    const b = tableRows(s.server, s.boardB, table);
    assert.ok(a.length > 0 && b.length > 0, table);
    assert.ok(
      a.every((row) => row.host === "testhost"),
      table,
    );
    assert.ok(
      b.every((row) => row.host === "neutral"),
      table,
    );
  }
});

test("targets: hostLabel hidden = neutral string, settings.host and every row host equal it", async () => {
  const s = await bothPublished();
  // the label is the host of every row of the public board's tables, and no settings stamp carries a second host
  for (const table of ["Usage by day", "Activity by day"]) {
    const rows = tableRows(s.server, s.boardB, table);
    assert.ok(rows.length > 0, table);
    for (const row of rows) assert.equal(row.host, "neutral", table);
  }
  const everything = [boardText(s.fake, s.boardB), s.fake.wire.map((call) => call.bodyText).join("\n")].join(
    "\n",
  );
  assert.doesNotMatch(everything, /"settings"/);
  assert.ok(!boardText(s.fake, s.boardB).includes("testhost"));
});

test("targets: a changed list rewrites its own board only", async () => {
  const s = await bothPublished();
  const sentA = writesSent(s.fake, s.boardA);
  const rowsA = JSON.stringify(tableRows(s.server, s.boardA, "Usage by day"));
  editTarget(s.env, "public", (t) => {
    t.projects = ["site", "secret-beta"];
  });
  const run = await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  assert.equal(run.code, 0, run.err);
  assert.match(run.out, /^\[default\] 0 writes, 11 unchanged, \d+ calls$/m);
  assert.equal(writesSent(s.fake, s.boardA), sentA);
  assert.equal(JSON.stringify(tableRows(s.server, s.boardA, "Usage by day")), rowsA);
  const projects = tableRows(s.server, s.boardB, "Usage by day").map((row) => row.project);
  assert.ok(projects.includes("secret-beta"));
});

test("targets: single-target output has no prefix, two targets are prefixed", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  await ingestFixtures(env);
  const registry = registryFor(fake);
  await runWith(registry, ["map", "init", "--board-id", boardId, ...common(env)], env);
  const one = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(one.code, 0, one.err);
  assert.match(one.out, /^updated Today · 2026-10-09$/m);
  assert.match(one.out, /^11 writes, 0 unchanged, \d+ calls$/m);
  assert.match(one.out, /^Usage by day: rows added [1-9]\d*, changed 0, unchanged 0, deleted 0, refused 0$/m);
  assert.match(
    one.out,
    /^Activity by day: rows added [1-9]\d*, changed 0, unchanged 0, deleted 0, refused 0$/m,
  );
  assert.ok(!one.out.includes("["), one.out);

  const s = await scene();
  const two = await runWith(s.registry, ["publish", ...common(s.env)], s.env);
  const lines = two.out.split("\n").filter((line) => line !== "");
  assert.ok(lines.length >= 20, lines.join("\n"));
  for (const line of lines) assert.match(line, /^\[(default|public)\] /, line);
  assert.match(two.out, /^\[default\] updated Today · 2026-10-09$/m);
  assert.match(two.out, /^\[public\] updated Today · 2026-10-09$/m);
  for (const name of ["default", "public"]) {
    assert.match(two.out, new RegExp(`^\\[${name}\\] Usage by day: rows added [1-9]\\d*, changed 0, `, "m"));
    assert.match(
      two.out,
      new RegExp(`^\\[${name}\\] Activity by day: rows added [1-9]\\d*, changed 0, `, "m"),
    );
  }
});

test("targets: --target publishes only that target", async () => {
  const s = await scene();
  const run = await runWith(s.registry, ["publish", "--target", "public", ...common(s.env)], s.env);
  assert.equal(run.code, 0, run.err);
  for (const line of run.out.split("\n").filter((l) => l !== "")) assert.match(line, /^\[public\] /, line);
  assert.ok(s.fake.find(s.boardB, "Today · 2026-10-09"));
  assert.equal(s.fake.find(s.boardA, "Today · 2026-10-09"), undefined);
  assert.equal(
    [...s.server.tables.values()].filter((table) => table.boardId === s.boardA).length,
    0,
    "no table on the other board",
  );
  assert.deepEqual(s.asked, ["public"]);
});

test("targets: --target on sync and map init selects the target", async () => {
  const s = await scene();
  const sync = await runWith(
    s.registry,
    ["sync", "--target", "public", "--root", FIXTURES, ...common(s.env)],
    s.env,
  );
  assert.equal(sync.code, 0, sync.err);
  assert.match(sync.out, /^ingest: /m, "the ingest line has no prefix: the ingest is not a target's");
  assert.match(sync.out, /^\[public\] updated Today · 2026-10-09$/m);
  assert.match(sync.out, /^\[public\] Usage by day: rows added [1-9]\d*, changed 0, /m);
  assert.doesNotMatch(sync.out, /\[default\]/);
  assert.equal(s.fake.find(s.boardA, "Today · 2026-10-09"), undefined);

  s.asked.length = 0;
  const fresh = s.fake.addBoard("AI Usage · staging", null, "mmap_test_staging");
  const keys: Record<string, string> = { ...KEYS, staging: "mmap_test_staging" };
  const registry = registryFor(s.fake, async (_env, account) => keys[account] ?? null);
  const init = await runWith(
    registry,
    ["map", "init", "--target", "staging", "--board-id", fresh, ...common(s.env)],
    s.env,
  );
  assert.equal(init.code, 0, init.err);
  assert.ok(s.fake.find(fresh, "AI Usage — Corlecti Meter"));
  assert.match(
    init.out,
    new RegExp(
      `^\\{"name":"staging","boardId":"${fresh}","url":"${MAP_URL}","projects":\\[\\],"hostLabel":"staging","byHour":false\\}$`,
      "m",
    ),
  );
  assert.match(init.out, /the line is closed on purpose/);
  assert.match(init.out, /meter projects staging add <project\.\.\.>/);
  assert.match(
    init.out,
    /^security add-generic-password -U -s corlecti-meter -a staging -T \/usr\/bin\/security -w$/m,
  );
});

test("targets: sync ingests once, publishes every target in order, then writes the status", async () => {
  const s = await scene();
  const run = await runWith(s.registry, ["sync", "--root", FIXTURES, ...common(s.env)], s.env);
  assert.equal(run.code, 0, run.err);
  assert.equal(run.out.split("\n").filter((line) => line.startsWith("ingest: ")).length, 1);
  const a = run.out.indexOf("[default] updated Today · 2026-10-09");
  const b = run.out.indexOf("[public] updated Today · 2026-10-09");
  assert.ok(a >= 0 && b > a, run.out);
  assert.ok(run.out.indexOf("wrote ") > b, "the status stage comes last");
  const status = JSON.parse(readFileSync(join(s.env.dir, "status.json"), "utf8")) as {
    targets: { name: string }[];
  };
  assert.deepEqual(
    status.targets.map((t) => t.name),
    ["default", "public"],
  );
});

test("targets: the line map init prints publishes no project name until projects add fills it", async () => {
  const s = await scene();
  const fresh = s.fake.addBoard("AI Usage · staging", null, "mmap_test_staging");
  const keys: Record<string, string> = { ...KEYS, staging: "mmap_test_staging" };
  const registry = registryFor(s.fake, async (_env, account) => keys[account] ?? null);
  const init = await runWith(
    registry,
    ["map", "init", "--target", "staging", "--board-id", fresh, ...common(s.env)],
    s.env,
  );
  assert.equal(init.code, 0, init.err);
  const element = JSON.parse(
    init.out.split("\n").find((line) => line.startsWith('{"name":"staging"')) ?? "{}",
  );
  assert.deepEqual(element, {
    name: "staging",
    boardId: fresh,
    url: MAP_URL,
    projects: [],
    hostLabel: "staging",
    byHour: false,
  });
  // the owner pastes the printed element into the publish list as it is
  const config = JSON.parse(readFileSync(s.env.config, "utf8")) as { publish: unknown[] };
  writeFileSync(s.env.config, JSON.stringify({ ...config, publish: [...config.publish, element] }));
  const published = await runWith(registry, ["publish", "--target", "staging", ...common(s.env)], s.env);
  assert.equal(published.code, 0, published.err);
  const rows = (): string[] => tableRows(s.server, fresh, "Usage by day").map((row) => String(row.project));
  assert.deepEqual([...new Set(rows())], ["other"], "nothing but the folded remainder");
  assert.ok(!boardText(s.fake, fresh).includes("secret-alpha"));
  // and `meter projects` fills it: the list is a list, so add works
  const added = await runWith(registry, ["projects", "staging", "add", "site", ...common(s.env)], s.env);
  assert.equal(added.code, 0, added.err);
  assert.equal(added.out, "staging: projects site\n");
  await runWith(registry, ["publish", "--target", "staging", ...common(s.env)], s.env);
  assert.deepEqual([...new Set(rows())].sort(), ["other", "site"]);
});

test("targets: an unknown --target is a usage error (exit 2) naming the names", async () => {
  const s = await scene();
  const before = s.fake.wire.length;
  for (const argv of [
    ["publish", "--target", "private"],
    ["sync", "--target", "private", "--root", FIXTURES],
  ]) {
    const run = await runWith(s.registry, [...argv, ...common(s.env)], s.env);
    assert.equal(run.code, 2, run.err);
    assert.match(run.err, /private/);
    assert.match(run.err, /default, public/);
  }
  assert.equal(s.fake.wire.length, before);
  assert.deepEqual(s.asked, []);
});

test("targets: one target keeps today's --json, two give one object per target with target", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  await ingestFixtures(env);
  const registry = registryFor(fake);
  await runWith(registry, ["map", "init", "--board-id", boardId, ...common(env)], env);
  const one = await runWith(registry, ["publish", "--json", ...common(env)], env);
  const single = JSON.parse(one.out) as Record<string, unknown>;
  assert.deepEqual(Object.keys(single), [
    "calls",
    "dryRun",
    "unchanged",
    "warnings",
    "refused",
    "writes",
    "tables",
  ]);

  const s = await scene();
  const two = await runWith(s.registry, ["publish", "--json", ...common(s.env)], s.env);
  assert.equal(two.code, 0, two.err);
  const objects = two.out
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { target: string; writes: unknown[] });
  assert.deepEqual(
    objects.map((o) => o.target),
    ["default", "public"],
  );
  for (const object of objects) {
    assert.deepEqual(Object.keys(object), [
      "target",
      "calls",
      "dryRun",
      "unchanged",
      "warnings",
      "refused",
      "writes",
      "tables",
    ]);
    assert.equal(object.writes.length, 11);
  }
});

test("targets: CORLECTI_MAP_KEY with two targets exits 2 and sends nothing", async () => {
  const s = await scene();
  const before = s.fake.wire.length;
  const registry = [
    ...registryFor(s.fake).filter((c) => c.name.join(" ") !== "publish"),
    publishCommand({ fetch: s.fake.fetch }),
  ];
  const run = await runWith(registry, ["publish", ...common(s.env)], s.env, {
    extraEnv: { CORLECTI_MAP_KEY: KEYS.default },
  });
  assert.equal(run.code, 2, run.err);
  assert.match(run.err, /CORLECTI_MAP_KEY/);
  assert.ok(!run.err.includes(KEYS.default));
  assert.equal(s.fake.wire.length, before);

  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  await ingestFixtures(env);
  await runWith(registryFor(fake), ["map", "init", "--board-id", boardId, ...common(env)], env);
  const single = [
    ...registryFor(fake).filter((c) => c.name.join(" ") !== "publish"),
    publishCommand({ fetch: fake.fetch }),
  ];
  const ok = await runWith(single, ["publish", ...common(env)], env, {
    extraEnv: { CORLECTI_MAP_KEY: fake.key },
  });
  assert.equal(ok.code, 0, ok.err);
});

test("targets: map init for a target that is not configured yet does not take the default's CORLECTI_MAP_KEY", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const fresh = fake.addBoard("AI Usage · staging");
  const env = mapEnv(boardId);
  const registry = [
    ...registryFor(fake).filter((c) => c.name.join(" ") !== "map init"),
    mapInitCommand({ fetch: fake.fetch }),
  ];
  const extraEnv = { CORLECTI_MAP_KEY: fake.key };
  const refused = await runWith(
    registry,
    ["map", "init", "--target", "staging", "--board-id", fresh, ...common(env)],
    env,
    { extraEnv },
  );
  assert.equal(refused.code, 2, refused.err);
  assert.match(refused.err, /CORLECTI_MAP_KEY/);
  assert.ok(!refused.err.includes(fake.key));
  assert.equal(fake.wire.length, 0, "nothing was sent");
  // the controls: the same variable still serves the target that exists
  const flagless = await runWith(registry, ["map", "init", "--board-id", boardId, ...common(env)], env, {
    extraEnv,
  });
  assert.equal(flagless.code, 0, flagless.err);
  const named = await runWith(
    registry,
    ["map", "init", "--target", "default", "--board-id", boardId, ...common(env)],
    env,
    { extraEnv },
  );
  assert.equal(named.code, 0, named.err);
});

test("reprice: --publish keeps the flag when one target fails", async () => {
  const s = await bothPublished();
  staleStorePrices(s.env);
  s.fake.failWith("get_board", 500);
  s.fake.failWith("get_board", 500);
  const run = await runWith(s.registry, ["reprice", "--publish", ...common(s.env)], s.env);
  assert.equal(run.code, 1, run.err);
  assert.match(run.err, /^\[default\] /m);
  assert.match(run.out, /^\[public\] updated Today · 2026-10-09$/m, "the other target is still republished");
  const reader = openReader(s.env.db);
  assert.ok(reader);
  assert.notEqual(readRepublishPending(reader), null);
  reader.close();
});

test("reprice: --publish clears the flag only when all targets succeed", async () => {
  const s = await bothPublished();
  staleStorePrices(s.env);
  const run = await runWith(s.registry, ["reprice", "--publish", ...common(s.env)], s.env);
  assert.equal(run.code, 0, run.err);
  assert.match(run.out, /^\[default\] updated Today · 2026-10-09$/m);
  assert.match(run.out, /^\[public\] updated Today · 2026-10-09$/m);
  const reader = openReader(s.env.db);
  assert.ok(reader);
  assert.equal(readRepublishPending(reader), null);
  reader.close();
});

test("reprice: --json carries publish as an array with two targets", async () => {
  const s = await bothPublished();
  staleStorePrices(s.env);
  const run = await runWith(s.registry, ["reprice", "--publish", "--json", ...common(s.env)], s.env);
  assert.equal(run.code, 0, run.err);
  const result = JSON.parse(run.out) as { publish: { target: string; dryRun: boolean }[] };
  assert.deepEqual(
    result.publish.map((p) => p.target),
    ["default", "public"],
  );
  assert.ok(result.publish.every((p) => p.dryRun === false));
});

test("reprice: --json keeps publish an object with one target", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  await ingestFixtures(env);
  const registry = registryFor(fake);
  await runWith(registry, ["map", "init", "--board-id", boardId, ...common(env)], env);
  await runWith(registry, ["publish", ...common(env)], env);
  staleStorePrices(env);
  const run = await runWith(registry, ["reprice", "--publish", "--json", ...common(env)], env);
  assert.equal(run.code, 0, run.err);
  const result = JSON.parse(run.out) as { publish: Record<string, unknown> };
  assert.ok(!Array.isArray(result.publish));
  assert.equal("target" in result.publish, false);
});

test("sync: a Keychain that does not answer for one target fails that target only, with its reason; the ingest and the other target run", async () => {
  const s = await scene();
  const deps = {
    fetch: s.fake.fetch,
    readKey: (env: Record<string, string | undefined>, account: string) =>
      readKey({
        env: { ...env, USER: "you" },
        account,
        targetCount: 2,
        exec: async (_file, args) => {
          if (args.includes("you")) throw Object.assign(new Error("exited with an error"), { code: 36 });
          return { stdout: "mmap_test_public\n" };
        },
      }),
  };
  const registry = [...commands.filter((c) => c.name.join(" ") !== "sync"), syncCommand(deps)];
  const result = await runWith(registry, ["sync", "--root", FIXTURES, ...common(s.env)], s.env);
  assert.equal(result.code, 2);
  assert.match(result.out, /^ingest: 0 files read/m);
  assert.match(
    result.err,
    /^\[default\] publish: the Keychain did not answer for account "you" \(exit status 36\)/m,
  );
  assert.doesNotMatch(result.err, /no Map key/);
  assert.match(result.out, /^\[public\] \d+ writes/m);
});
