import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { FROM_REFUSAL, publishCommand } from "../../src/cli/publish.js";
import { openStore } from "../../src/store/index.js";
import { openReader } from "../../src/store/sources.js";
import { readRepublishPending, readSyncRows } from "../../src/store/sync-state.js";
import { type Env, FIXTURES, ingestFixtures, staleStorePrices } from "../cli/rollup-helpers.js";
import { common, MAP_URL, mapEnv, registryFor, runWith, withOversizedPriceTable } from "./cli-helpers.js";
import { FakeMap } from "./fake-map.js";

/** A fake server with one initialised board, an env pointing at it and the fixtures ingested. */
async function ready() {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  await ingestFixtures(env);
  const registry = registryFor(fake);
  const init = await runWith(registry, ["map", "init", "--board-id", boardId, ...common(env)], env);
  assert.equal(init.code, 0, init.err);
  return { fake, boardId, env, registry };
}

const writesSent = (fake: FakeMap): number =>
  fake.calls("apply_map").length + fake.calls("update_blocks").length;

test("publish dry-run cli prints the would-update plan, sends no write and never prints the key", async () => {
  const { fake, env, registry } = await ready();
  const before = writesSent(fake);
  const result = await runWith(registry, ["publish", "--dry-run", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  for (const line of [
    "would update AI Usage — Corlecti Meter",
    "would update Summary",
    "would update Today · 2026-10-09",
    "would update Last 7 days",
    "would update Last 30 days",
    "would update How agents read this map",
    "would update Pricing & basis",
  ]) {
    assert.ok(result.out.split("\n").includes(line), `${line}\n${result.out}`);
  }
  assert.equal(writesSent(fake), before);
  assert.ok(!(result.out + result.err).includes(fake.key));
});

test("publish writes once, then reports 0 writes; sync_state is keyed by the board", async () => {
  const { fake, boardId, env, registry } = await ready();
  const first = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /updated Today · 2026-10-09/);
  const second = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(second.code, 0, second.err);
  assert.match(second.out, /^0 writes/m);
  assert.ok(!second.out.includes("created") && !second.out.includes("updated"));
  const reader = openReader(env.db);
  assert.ok(reader);
  const rows = readSyncRows(reader, `corlecti-map:${boardId}`);
  assert.ok(rows.has("today") && rows.has("last30") && rows.has("pricing"));
  assert.ok(
    rows.has("usage") && rows.has("month:2026-10") && rows.has("activity"),
    "the month and Activity blocks are remembered",
  );
  assert.equal(readSyncRows(reader, "corlecti-map:other").size, 0);
  reader.close();
  assert.deepEqual([...fake.boardIdsOnWire()], [boardId]);
});

test("moving to another board skips no period and reuses no remote id of the first board", async () => {
  const { fake, boardId, env, registry } = await ready();
  await runWith(registry, ["publish", ...common(env)], env);
  const otherId = fake.addBoard("AI Usage · second");
  const other = mapEnv(otherId);
  // same database, the config now names board B
  const moved = [...common(env).slice(0, 2), "--config", other.config];
  const init = await runWith(registry, ["map", "init", "--board-id", otherId, ...moved], env);
  assert.equal(init.code, 0, init.err);
  const result = await runWith(registry, ["publish", ...moved], env);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /updated Today · 2026-10-09/);
  assert.ok(fake.find(otherId, "Today · 2026-10-09"));
  const reader = openReader(env.db);
  assert.ok(reader);
  const a = readSyncRows(reader, `corlecti-map:${boardId}`).get("today")?.remoteId;
  const b = readSyncRows(reader, `corlecti-map:${otherId}`).get("today")?.remoteId;
  reader.close();
  assert.ok(a && b && a !== b);
});

test("no key refuses with zero requests and says where to put it", async () => {
  const { fake, env } = await ready();
  const before = fake.wire.length;
  const registry = registryFor(fake, async () => null);
  const result = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(result.code, 2);
  assert.match(result.err, /key/);
  assert.equal(fake.wire.length, before);
});

test("no board id in the config refuses with zero requests", async () => {
  const fake = new FakeMap();
  const env = mapEnv(null);
  await ingestFixtures(env);
  const result = await runWith(registryFor(fake), ["publish", ...common(env)], env);
  assert.equal(result.code, 2);
  assert.match(result.err, /board/);
  assert.equal(fake.wire.length, 0);
});

test("an http:// URL refuses with zero requests", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("b");
  const env = mapEnv(boardId, { publish: { boardId, url: "http://map.example.test/api/mcp" } });
  await ingestFixtures(env);
  const result = await runWith(registryFor(fake), ["publish", ...common(env)], env);
  assert.equal(result.code, 2);
  assert.match(result.err, /https/);
  assert.equal(fake.wire.length, 0);
});

test("a stale price version refuses publish before any request", async () => {
  const { fake, env, registry } = await ready();
  const before = fake.wire.length;
  staleStorePrices(env);
  const result = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(result.code, 1);
  assert.match(result.err, /reprice/);
  assert.equal(fake.wire.length, before);
});

test("publish without a store refuses instead of publishing an empty map", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("b");
  const env = mapEnv(boardId);
  const result = await runWith(registryFor(fake), ["publish", ...common(env)], env);
  assert.equal(result.code, 2);
  assert.match(result.err, /ingest/);
  assert.equal(fake.wire.length, 0);
});

test("--from of any value is refused with the sentence, exit 2, zero requests", async () => {
  const { fake, env, registry } = await ready();
  const before = fake.wire.length;
  for (const value of ["2026-09", "2026-13", "nonsense"]) {
    const result = await runWith(registry, ["publish", "--from", value, ...common(env)], env);
    assert.equal(result.code, 2, value);
    assert.ok(result.err.includes(FROM_REFUSAL), result.err);
  }
  assert.equal(fake.wire.length, before);
});

test("publish while a reprice is pending prints a notice and changes nothing else", async () => {
  const { env, registry } = await ready();
  staleStorePrices(env);
  const reprice = await runWith(registry, ["reprice", ...common(env)], env);
  assert.equal(reprice.code, 0, reprice.err);
  const result = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  assert.match(result.err, /reprice --publish/);
});

test("reprice --publish rewrites every text block and clears republish_pending", async () => {
  const { fake, boardId, env, registry } = await ready();
  await runWith(registry, ["publish", ...common(env)], env);
  staleStorePrices(env);
  const result = await runWith(registry, ["reprice", "--publish", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /updated Today · 2026-10-09/);
  assert.match(result.out, /updated Last 30 days/);
  const reader = openReader(env.db);
  assert.ok(reader);
  assert.equal(readRepublishPending(reader), null);
  reader.close();
  assert.equal(fake.titles(boardId).filter((t) => t === "Today · 2026-10-09").length, 1);
  const quiet = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(quiet.err, "");
});

test("reprice --publish --dry-run changes nothing in the store and sends no write", async () => {
  const { fake, env, registry } = await ready();
  await runWith(registry, ["publish", ...common(env)], env);
  staleStorePrices(env);
  const before = writesSent(fake);
  const result = await runWith(registry, ["reprice", "--publish", "--dry-run", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  assert.equal(writesSent(fake), before);
  const reader = openReader(env.db);
  assert.ok(reader);
  assert.equal(readRepublishPending(reader), null, "a dry run raises no flag");
  reader.close();
});

test("sync = ingest + publish + status, and status.json then knows the map and the publish time", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  const registry = registryFor(fake);
  await runWith(registry, ["map", "init", "--board-id", boardId, ...common(env)], env);
  const result = await runWith(registry, ["sync", "--root", FIXTURES, ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /updated Today · 2026-10-09/);
  const status = JSON.parse(readFileSync(join(env.dir, "status.json"), "utf8"));
  assert.equal(status.mapUrl, `https://map.example.test/board/${boardId}`);
  assert.equal(status.lastPublishAt, "2026-10-09T12:00:00.000Z");
  assert.equal(status.last30.cost_usd, 13.25);
  assert.ok(!JSON.stringify(status).includes(fake.key));
  const again = await runWith(registry, ["sync", "--root", FIXTURES, ...common(env)], env);
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /^0 writes/m);
});

test("sync ends with one line that says when it started and how long each stage took", async () => {
  const { env, registry } = await ready();
  const result = await runWith(registry, ["sync", "--root", FIXTURES, ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  const last = result.out.trimEnd().split("\n").at(-1) ?? "";
  assert.match(
    last,
    /^sync: started 2026-10-09T12:00:00(\.000)?Z, took \d+\.\d s: ingest \d+\.\d s · limits \d+\.\d s · page \d+\.\d s · publish \d+\.\d s · status \d+\.\d s$/,
  );
});

test("sync still refreshes status.json when publishing fails, and exits 1", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  const registry = registryFor(fake);
  await runWith(registry, ["map", "init", "--board-id", boardId, ...common(env)], env);
  fake.failWith("get_board", 500);
  fake.failWith("get_board", 500);
  const result = await runWith(registry, ["sync", "--root", FIXTURES, ...common(env)], env);
  assert.equal(result.code, 1);
  assert.ok(existsSync(join(env.dir, "status.json")));
});

test("sync --dry-run writes no status file, no store change and no block", async () => {
  const { fake, env, registry } = await ready();
  const before = writesSent(fake);
  const result = await runWith(registry, ["sync", "--dry-run", "--root", FIXTURES, ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  assert.equal(writesSent(fake), before);
  assert.equal(existsSync(join(env.dir, "status.json")), false);
});

test("map init through the cli prints the board id and the exact config line; --dry-run creates nothing", async () => {
  const fake = new FakeMap();
  const parent = fake.addBoard("test mcp");
  const env = mapEnv(null);
  const registry = registryFor(fake);
  const dry = await runWith(
    registry,
    ["map", "init", "--board-name", "AI Usage · test", "--parent", parent, "--dry-run", ...common(env)],
    env,
  );
  assert.equal(dry.code, 0, dry.err);
  assert.match(dry.out, /would create board AI Usage · test/);
  assert.match(dry.out, /would create AI Usage — Corlecti Meter/);
  assert.equal(fake.calls("create_board").length, 0);
  const real = await runWith(
    registry,
    ["map", "init", "--board-name", "AI Usage · test", "--parent", parent, ...common(env)],
    env,
  );
  assert.equal(real.code, 0, real.err);
  const created = [...fake.boards.values()].find((b) => b.parentId === parent);
  assert.ok(created);
  assert.ok(real.out.split("\n").includes(`{"publish":{"boardId":"${created.id}"}}`), real.out);
  assert.deepEqual([...fake.boardIdsOnWire()].sort(), [created.id, parent].sort());
});

test("map init prints the Keychain command (with -U) after the config line, and a line about a key seated on this board", async () => {
  const fake = new FakeMap();
  const parent = fake.addBoard("test mcp");
  const env = mapEnv(null);
  const result = await runWith(
    registryFor(fake),
    ["map", "init", "--board-name", "AI Usage · test", "--parent", parent, ...common(env)],
    env,
  );
  assert.equal(result.code, 0, result.err);
  const lines = result.out.split("\n");
  const at = lines.indexOf(
    "then mint a Corlecti Map API key seated on this board only, and store it in the login Keychain (the command asks for the key; paste it):",
  );
  assert.ok(at > 0, result.out);
  assert.equal(
    lines[at + 1],
    'security add-generic-password -U -s corlecti-meter -a "$USER" -T /usr/bin/security -w',
  );
  assert.ok(lines.indexOf(`{"publish":{"boardId":"${[...fake.boards.values()].at(-1)?.id}"}}`) < at);
});

test("map init --dry-run that would create the board prints no Keychain command", async () => {
  const fake = new FakeMap();
  const parent = fake.addBoard("test mcp");
  const env = mapEnv(null);
  const result = await runWith(
    registryFor(fake),
    ["map", "init", "--board-name", "AI Usage · test", "--parent", parent, "--dry-run", ...common(env)],
    env,
  );
  assert.equal(result.code, 0, result.err);
  assert.ok(!result.out.includes("security add-generic-password"));
});

test("map init --board-name without --parent creates a top-level board through the cli", async () => {
  const fake = new FakeMap();
  const env = mapEnv(null);
  const result = await runWith(
    registryFor(fake),
    ["map", "init", "--board-name", "AI Usage · test", ...common(env)],
    env,
  );
  assert.equal(result.code, 0, result.err);
  const created = [...fake.boards.values()].find((b) => b.name === "AI Usage · test");
  assert.ok(created);
  assert.equal(created.parentId, null);
  assert.ok(!("parentBoardId" in (fake.calls("create_board")[0]?.args ?? {})));
});

test("map init with --parent but no name is a usage error with zero requests", async () => {
  const fake = new FakeMap();
  const parent = fake.addBoard("test mcp");
  const env = mapEnv(null);
  const result = await runWith(registryFor(fake), ["map", "init", "--parent", parent, ...common(env)], env);
  assert.equal(result.code, 2);
  assert.equal(fake.wire.length, 0);
});

test("map init without a board id or a name and parent is a usage error", async () => {
  const fake = new FakeMap();
  const env = mapEnv(null);
  const result = await runWith(registryFor(fake), ["map", "init", ...common(env)], env);
  assert.equal(result.code, 2);
  assert.equal(fake.wire.length, 0);
});

test("the key is in no output, no status file, no sync_state row and no wire body", async () => {
  const { fake, boardId, env, registry } = await ready();
  const outputs = [
    await runWith(registry, ["publish", ...common(env)], env),
    await runWith(registry, ["publish", "--json", ...common(env)], env),
    await runWith(registry, ["status", ...common(env)], env),
  ];
  for (const r of outputs) assert.ok(!(r.out + r.err).includes(fake.key));
  const db = readFileSync(env.db);
  assert.ok(!db.includes(fake.key));
  for (const call of fake.wire) assert.ok(!call.bodyText.includes(fake.key));
  assert.ok(fake.boardIdsOnWire().has(boardId));
  assert.ok(MAP_URL.startsWith("https://"));
});

test("no wire body carries a path: no /Users/, no -Users-, no /home/", async () => {
  const { fake, env, registry } = await ready();
  await runWith(registry, ["publish", ...common(env)], env);
  for (const call of fake.wire) {
    assert.doesNotMatch(call.bodyText, /\/Users\/|-Users-|\/home\//);
  }
});

test("a held instance lock stops publish and sync: exit 1, no request", async () => {
  const { fake, env, registry } = await ready();
  const before = fake.wire.length;
  const { withLock, INSTANCE_LOCK } = await import("../../src/store/lock.js");
  await withLock(
    INSTANCE_LOCK,
    async () => {
      const published = await runWith(registry, ["publish", ...common(env)], env);
      assert.equal(published.code, 1);
      assert.match(published.err, /another meter run/);
      const synced = await runWith(registry, ["sync", "--root", FIXTURES, ...common(env)], env);
      assert.equal(synced.code, 1);
    },
    { dir: env.dir },
  );
  assert.equal(fake.wire.length, before);
});

test("a block over the 64 KB body is refused alone: named on stderr and in --json, the rest is written, exit 1", async () => {
  await withOversizedPriceTable(async () => {
    const { fake, boardId, env, registry } = await ready();
    const result = await runWith(registry, ["publish", ...common(env)], env);
    assert.equal(result.code, 1, result.err);
    assert.match(result.err, /refused: Pricing & basis/);
    assert.match(result.out, /updated Today · 2026-10-09/);
    assert.doesNotMatch(fake.find(boardId, "Pricing & basis")?.content ?? "", /scripted-model/);
    const reader = openReader(env.db);
    assert.ok(reader);
    assert.equal(readSyncRows(reader, `corlecti-map:${boardId}`).has("pricing"), false);
    assert.ok(readSyncRows(reader, `corlecti-map:${boardId}`).has("last30"));
    reader.close();
    const json = await runWith(registry, ["publish", "--json", ...common(env)], env);
    assert.equal(json.code, 1);
    const report = JSON.parse(json.out) as { refused: { title: string }[] };
    assert.deepEqual(
      report.refused.map((r) => r.title),
      ["Pricing & basis"],
    );
  });
});

test("sync with a refused block still ingests and writes status.json, and exits 1", async () => {
  await withOversizedPriceTable(async () => {
    const { fake, boardId, env, registry } = await ready();
    const result = await runWith(registry, ["sync", "--root", FIXTURES, ...common(env)], env);
    assert.equal(result.code, 1, result.err);
    assert.match(result.err, /refused: Pricing & basis/);
    assert.ok(fake.find(boardId, "Today · 2026-10-09"));
    assert.ok(existsSync(join(env.dir, "status.json")));
  });
});

test("reprice --publish with a refused block exits 1 and keeps republish_pending for the next run", async () => {
  await withOversizedPriceTable(async () => {
    const { env, registry } = await ready();
    staleStorePrices(env);
    const result = await runWith(registry, ["reprice", "--publish", ...common(env)], env);
    assert.equal(result.code, 1, result.err);
    assert.match(result.err, /refused: Pricing & basis/);
    const reader = openReader(env.db);
    assert.ok(reader);
    assert.notEqual(readRepublishPending(reader), null);
    reader.close();
  });
});

test("sync with no publish.boardId ingests, skips the publish stage with one notice, refreshes status and exits 0", async () => {
  const fake = new FakeMap();
  const env = mapEnv(null);
  const result = await runWith(registryFor(fake), ["sync", "--root", FIXTURES, ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out.split("\n").filter((line) => line === "publish skipped: no board configured").length,
    1,
  );
  assert.match(result.out, /ingest: \d+ files read/);
  assert.ok(existsSync(env.db), "the store was written");
  assert.ok(existsSync(join(env.dir, "status.json")), "status.json was refreshed");
  assert.equal(fake.wire.length, 0);
});

test("sync with a board id but no key ingests and refreshes status, then refuses: exit 2, zero requests", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  const result = await runWith(
    registryFor(fake, async () => null),
    ["sync", "--root", FIXTURES, ...common(env)],
    env,
  );
  assert.equal(result.code, 2);
  assert.match(result.err, /no Map key/);
  assert.ok(existsSync(env.db), "the store was written");
  assert.ok(existsSync(join(env.dir, "status.json")), "status.json was refreshed");
  assert.equal(fake.wire.length, 0);
});

test("sync with a board id but an http:// URL ingests and refreshes status, then refuses: exit 2, zero requests", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("b");
  const env = mapEnv(boardId, { publish: { boardId, url: "http://map.example.test/api/mcp" } });
  const result = await runWith(registryFor(fake), ["sync", "--root", FIXTURES, ...common(env)], env);
  assert.equal(result.code, 2);
  assert.match(result.err, /https/);
  assert.ok(existsSync(join(env.dir, "status.json")));
  assert.equal(fake.wire.length, 0);
});

/** The price version the stale-store helper writes, and what a reprice would move it to. */
function storedPriceVersion(env: Env): string | null {
  const reader = openReader(env.db);
  assert.ok(reader);
  const row = reader.db.prepare("SELECT value FROM meta WHERE key = 'pricing_version'").get() as
    | { value: string }
    | undefined;
  reader.close();
  return row?.value ?? null;
}

for (const [label, make] of [
  ["no key", () => ({ key: false, boardId: true, url: MAP_URL })],
  ["no board id", () => ({ key: true, boardId: false, url: MAP_URL })],
  ["an http:// URL", () => ({ key: true, boardId: true, url: "http://map.example.test/api/mcp" })],
] as const) {
  test(`reprice --publish with ${label} refuses before repricing: exit 2, store and flag unchanged, zero requests`, async () => {
    const fake = new FakeMap();
    const setup = make();
    const boardId = setup.boardId ? fake.addBoard("AI Usage · test") : null;
    const env = mapEnv(boardId, { publish: { boardId, url: setup.url } });
    await ingestFixtures(env);
    staleStorePrices(env);
    const registry = registryFor(fake, async () => (setup.key ? fake.key : null));
    const result = await runWith(registry, ["reprice", "--publish", ...common(env)], env);
    assert.equal(result.code, 2, result.err);
    assert.equal(storedPriceVersion(env), "1999-01-01", "prices were not moved");
    const reader = openReader(env.db);
    assert.ok(reader);
    assert.equal(readRepublishPending(reader), null, "no republish flag was raised");
    reader.close();
    assert.equal(fake.wire.length, 0);
  });
}

test("a redirect to http:// sends exactly one request and the run records no write", async () => {
  const { env, boardId } = await (async () => {
    const fake = new FakeMap();
    const id = fake.addBoard("AI Usage · test");
    const e = mapEnv(id);
    await ingestFixtures(e);
    return { env: e, boardId: id };
  })();
  const requested: string[] = [];
  const redirecting: typeof fetch = async (input, init) => {
    requested.push(String(input));
    if (init?.redirect === "error")
      throw new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
    throw new Error("the client let a redirect through");
  };
  const registry = [
    ...registryFor(new FakeMap()).filter((c) => c.name.join(" ") !== "publish"),
    publishCommand({ fetch: redirecting, readKey: async () => "mmap_test_fake" }),
  ];
  const result = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(result.code, 1, result.err);
  assert.equal(requested.length, 1);
  const reader = openReader(env.db);
  assert.ok(reader);
  assert.equal(readSyncRows(reader, `corlecti-map:${boardId}`).size, 0);
  reader.close();
});

test("reprice --publish against a missing store refuses before creating it: exit 2, no file, zero requests", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  const missing = join(env.dir, "typo", "m.db");
  const result = await runWith(
    registryFor(fake),
    ["reprice", "--publish", "--db", missing, "--config", env.config],
    env,
  );
  assert.equal(result.code, 2, result.err);
  assert.match(result.err, /ingest/);
  assert.equal(existsSync(missing), false, "no store is created");
  assert.equal(fake.wire.length, 0);
});

test("reprice --publish against a store that was never ingested refuses: exit 2, zero requests", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  openStore(env.db).close();
  const result = await runWith(registryFor(fake), ["reprice", "--publish", ...common(env)], env);
  assert.equal(result.code, 2, result.err);
  assert.match(result.err, /ingest/);
  assert.equal(fake.wire.length, 0);
});

test("publish and publish --dry-run refuse a store that was never ingested: exit 2, zero requests", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  openStore(env.db).close();
  const registry = registryFor(fake);
  const published = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(published.code, 2, published.err);
  assert.match(published.err, /ingest/);
  const dry = await runWith(registry, ["publish", "--dry-run", ...common(env)], env);
  assert.equal(dry.code, 2, dry.err);
  assert.equal(fake.wire.length, 0);
});

test("reprice --publish --dry-run with a refused block exits 1 like the real run", async () => {
  await withOversizedPriceTable(async () => {
    const { env, registry } = await ready();
    const result = await runWith(registry, ["reprice", "--publish", "--dry-run", ...common(env)], env);
    assert.equal(result.code, 1, result.err);
    assert.match(result.err, /refused: Pricing & basis/);
  });
});

test("map init prints its warnings on stderr: a duplicate title found while adopting", async () => {
  const { fake, boardId, env, registry } = await ready();
  const board = fake.boards.get(boardId);
  assert.ok(board);
  const root = board.blocks.find((b) => b.parentId === null);
  assert.ok(root);
  board.blocks.push({
    id: "dup-summary",
    title: "Summary",
    metaDescription: "a second one",
    content: "",
    parentId: root.id,
  });
  const result = await runWith(registry, ["map", "init", "--board-id", boardId, ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  assert.match(result.err, /warning: 2 blocks are titled "Summary"/);
});

/** Every transcript under `dir`, found by walking it. */
function transcripts(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return transcripts(path);
    return path.endsWith(".jsonl") ? [path] : [];
  });
}

test("a store whose ingest left one transcript unreadable still publishes and syncs", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  const root = join(env.dir, "claude");
  cpSync(FIXTURES, root, { recursive: true });
  const unreadable = transcripts(root).sort().at(-1);
  assert.ok(unreadable);
  chmodSync(unreadable, 0o000);
  try {
    const registry = registryFor(fake);
    const ingest = await runWith(registry, ["ingest", "--root", root, ...common(env)], env);
    assert.equal(ingest.code, 1, ingest.err);
    const init = await runWith(registry, ["map", "init", "--board-id", boardId, ...common(env)], env);
    assert.equal(init.code, 0, init.err);
    const before = writesSent(fake);
    const published = await runWith(registry, ["publish", ...common(env)], env);
    assert.equal(published.code, 0, published.err);
    assert.ok(writesSent(fake) > before, "the board was written");
    const synced = await runWith(registry, ["sync", "--root", root, ...common(env)], env);
    assert.ok(!/never ingested/.test(synced.err), synced.err);
  } finally {
    chmodSync(unreadable, 0o644);
  }
});

test("reprice --publish --dry-run with stale prices and a refused block exits 1 like the real run", async () => {
  await withOversizedPriceTable(async () => {
    const { env, registry } = await ready();
    staleStorePrices(env);
    const dry = await runWith(registry, ["reprice", "--publish", "--dry-run", ...common(env)], env);
    assert.equal(dry.code, 1, dry.err);
    assert.match(dry.err, /refused: Pricing & basis/);
    assert.equal(storedPriceVersion(env), "1999-01-01", "a dry run moves no price");
    const real = await runWith(registry, ["reprice", "--publish", ...common(env)], env);
    assert.equal(real.code, 1, real.err);
  });
});

test("reprice --publish --dry-run with stale prices shows the publish plan and moves nothing", async () => {
  const { fake, env, registry } = await ready();
  await runWith(registry, ["publish", ...common(env)], env);
  staleStorePrices(env);
  const before = writesSent(fake);
  const result = await runWith(registry, ["reprice", "--publish", "--dry-run", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /would update Last 30 days/);
  assert.equal(writesSent(fake), before);
  assert.equal(storedPriceVersion(env), "1999-01-01");
});

// ACCEPTED limitation: the dry run cannot tell whether the board is initialised, because it has no store to publish from.
// Where the real run would ingest and then refuse a board that `meter map init` never touched (exit 1), the dry run
// exits 0 and says so on the "publish not planned" line. The cases below are the ones it can decide.
for (const [label, prepare] of [
  ["a missing store file", (_env: Env) => {}],
  ["a missing store directory", (_env: Env) => {}],
  ["a store that was never ingested", (env: Env) => openStore(env.db).close()],
] as const) {
  test(`sync --dry-run on ${label} with transcripts to read says what it would do and exits 0, with no store, no status file, no request`, async () => {
    const fake = new FakeMap();
    const boardId = fake.addBoard("AI Usage · test");
    const env = mapEnv(boardId);
    prepare(env);
    const db = label === "a missing store directory" ? join(env.dir, "typo", "m.db") : env.db;
    const result = await runWith(
      registryFor(fake),
      ["sync", "--dry-run", "--root", FIXTURES, "--db", db, "--config", env.config],
      env,
    );
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /^would ingest$/m);
    assert.match(
      result.out,
      /^publish not planned: no ingested store yet \(dry run; whether the board is initialised is not checked\)$/m,
    );
    assert.equal(fake.wire.length, 0);
    assert.equal(existsSync(join(env.dir, "status.json")), false);
    if (label !== "a store that was never ingested") assert.equal(existsSync(db), false);
  });
}

/** The publish stage's refusal line of a sync run. */
const publishLine = (err: string): string =>
  err
    .split("\n")
    .filter((l) => l.startsWith("publish:"))
    .join("\n");

/** Runs `sync --dry-run` and then the real `sync` on a fresh env with no store; the two exit codes and refusals must match. */
async function dryAndRealSync(root: string, boardId: string, fake: FakeMap, env: Env) {
  const registry = registryFor(fake);
  const dry = await runWith(registry, ["sync", "--dry-run", "--root", root, ...common(env)], env);
  const real = await runWith(registry, ["sync", "--root", root, ...common(env)], env);
  assert.ok(boardId);
  return { dry, real };
}

test("sync --dry-run with an empty projects folder and no store exits 2 like the real run, and does not say it would ingest", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  const root = join(env.dir, "claude-empty");
  mkdirSync(join(root, "projects"), { recursive: true });
  const { dry, real } = await dryAndRealSync(root, boardId, fake, env);
  assert.equal(real.code, 2, real.err);
  assert.equal(dry.code, 2, dry.err);
  assert.doesNotMatch(dry.out, /would ingest/);
  assert.equal(publishLine(dry.err), publishLine(real.err));
  assert.match(
    dry.err,
    /publish: no transcripts ingested yet \(is the projects folder empty, missing or unreadable\?\)/,
  );
  assert.equal(fake.wire.length, 0);
});

test("sync --dry-run with --root that is not a directory exits 2 like the real run", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId, { limits: { enabled: false } });
  const { dry, real } = await dryAndRealSync(join(env.dir, "no-such-folder"), boardId, fake, env);
  assert.equal(real.code, 2, real.err);
  assert.equal(dry.code, 2, dry.err);
  assert.match(dry.err, /is not a directory/);
  assert.equal(publishLine(dry.err), publishLine(real.err));
  assert.doesNotMatch(dry.out, /would ingest/);
});

test("sync --dry-run when every transcript is unreadable exits 2 like the real run", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  const root = join(env.dir, "claude");
  cpSync(FIXTURES, root, { recursive: true });
  const files = transcripts(root);
  for (const file of files) chmodSync(file, 0o000);
  try {
    const { dry, real } = await dryAndRealSync(root, boardId, fake, env);
    assert.equal(real.code, 2, real.err);
    assert.equal(dry.code, 2, dry.err);
    assert.equal(publishLine(dry.err), publishLine(real.err));
    assert.doesNotMatch(dry.out, /would ingest/);
  } finally {
    for (const file of files) chmodSync(file, 0o644);
  }
});

test("sync --dry-run when one transcript is unreadable but others are exits 1 like the real run, and says it would ingest", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  const root = join(env.dir, "claude");
  cpSync(FIXTURES, root, { recursive: true });
  const unreadable = transcripts(root).sort().at(-1);
  assert.ok(unreadable);
  chmodSync(unreadable, 0o000);
  try {
    const { dry, real } = await dryAndRealSync(root, boardId, fake, env);
    assert.equal(real.code, 1, real.err);
    assert.equal(dry.code, 1, dry.err);
    assert.match(dry.out, /^would ingest$/m);
  } finally {
    chmodSync(unreadable, 0o644);
  }
});

test("a store ingested from an empty projects folder is refused with a message about the folder, not 'run meter ingest first'", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  const root = join(env.dir, "claude-empty");
  mkdirSync(join(root, "projects"), { recursive: true });
  const registry = registryFor(fake);
  const ingest = await runWith(registry, ["ingest", "--root", root, ...common(env)], env);
  assert.equal(ingest.code, 0, ingest.err);
  for (const argv of [
    ["publish"],
    ["publish", "--dry-run"],
    ["sync", "--root", root],
    ["reprice", "--publish"],
  ]) {
    const result = await runWith(registry, [...argv, ...common(env)], env);
    assert.equal(result.code, 2, `${argv.join(" ")}: ${result.err}`);
    assert.match(
      result.err,
      /no transcripts ingested yet \(is the projects folder empty, missing or unreadable\?\)/,
    );
    assert.doesNotMatch(result.err, /run `meter ingest` first/);
  }
  assert.equal(fake.wire.length, 0);
});

test("sync --dry-run on a missing store still refuses a missing key: exit 2", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const env = mapEnv(boardId);
  const result = await runWith(
    registryFor(fake, async () => null),
    ["sync", "--dry-run", "--root", FIXTURES, ...common(env)],
    env,
  );
  assert.equal(result.code, 2, result.err);
  assert.match(result.err, /no Map key/);
});
