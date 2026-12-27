import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { commands } from "../../src/cli/index.js";
import { mapInitCommand } from "../../src/cli/map.js";
import { publishCommand, type SinkDeps } from "../../src/cli/publish.js";
import { repriceCommand } from "../../src/cli/reprice.js";
import { syncCommand } from "../../src/cli/sync.js";
import { PRICING_TABLE } from "../../src/pricing/table.js";
import { readLastRun } from "../../src/store/last-run.js";
import { openReader } from "../../src/store/sources.js";
import { type Env, FIXTURES, ingestFixtures, seedProject } from "../cli/rollup-helpers.js";
import { common, mapEnv, runWith } from "./cli-helpers.js";
import { FakeMap } from "./fake-map.js";
import { TableServer } from "./table-server.js";
import { keyFor, type Scene, scene } from "./targets-helpers.js";

// Wiring: `publish`, `sync` and `reprice --publish` run the table path after a verified block path.

const TABLE_TOOLS = [
  "create_dataset",
  "list_datasets",
  "describe_dataset",
  "query_dataset",
  "update_dataset",
];
const WRITERS = ["create_dataset", "upsert_rows", "delete_rows", "update_dataset"];

/** The commands with tables on and every wait removed; the fake serves the tables through `server`. */
function tableRegistry(fake: FakeMap, readKey: SinkDeps["readKey"] = async () => fake.key) {
  const deps: SinkDeps = {
    fetch: fake.fetch,
    readKey,
    sleep: async () => {},
    random: () => 0.5,
  };
  const mine = new Set(["publish", "sync", "map init", "reprice"]);
  return [
    ...commands.filter((c) => !mine.has(c.name.join(" "))),
    publishCommand(deps),
    syncCommand(deps),
    mapInitCommand(deps),
    repriceCommand(deps),
  ];
}

async function oneBoard() {
  const fake = new FakeMap();
  const server = new TableServer();
  fake.datasetHandler = server.handler;
  const board = fake.addBoard("AI Usage · test");
  const env = mapEnv(board);
  await ingestFixtures(env);
  const registry = tableRegistry(fake);
  const init = await runWith(registry, ["map", "init", "--board-id", board, ...common(env)], env);
  assert.equal(init.code, 0, init.err);
  return { fake, server, board, env, registry };
}

async function twoBoards(): Promise<
  Scene & { server: TableServer; tables: ReturnType<typeof tableRegistry> }
> {
  const s = await scene();
  const server = new TableServer();
  s.fake.datasetHandler = server.handler;
  const tables = tableRegistry(s.fake, async (_env, account) => keyFor(account));
  return { ...s, server, tables };
}

const counted = (fake: FakeMap): number =>
  [...TABLE_TOOLS, "delete_rows"].map((t) => fake.calls(t).length).reduce((a, b) => a + b, 0);

const rowsOf = (server: TableServer, title: string) => [...server.byTitle(title).rows];

test("the production publish command (as main() registers it) writes the tables: fetch injected at the global, key from the env", async () => {
  const { fake, server, board, env } = await oneBoard();
  const real = globalThis.fetch;
  globalThis.fetch = fake.fetch;
  try {
    const first = await runWith(commands, ["publish", ...common(env)], env, {
      extraEnv: { CORLECTI_MAP_KEY: fake.key },
    });
    assert.equal(first.code, 0, first.err);
    assert.match(first.out, /^Usage by day: rows added \d+, changed 0, unchanged 0, deleted 0, refused 0$/m);
    assert.match(
      first.out,
      /^Activity by day: rows added \d+, changed 0, unchanged 0, deleted 0, refused 0$/m,
    );
    assert.equal(server.tables.size, 4, "usage, activity, prompts and hours");
    assert.ok([...server.tables.values()].every((t) => t.boardId === board));
    assert.ok(server.byTitle("Usage by day").rows.size > 0);
    const requests = [...server.byTitle("Activity by day").rows.values()].map((r) => r.requests);
    assert.ok(
      requests.some((n) => n !== null),
      "a store with requests never blanks the whole requests column",
    );
    const before = counted(fake);
    const second = await runWith(commands, ["publish", ...common(env)], env, {
      extraEnv: { CORLECTI_MAP_KEY: fake.key },
    });
    assert.equal(second.code, 0, second.err);
    assert.match(
      second.out,
      /^Usage by day: rows added 0, changed 0, unchanged [1-9]\d*, deleted 0, refused 0$/m,
    );
    assert.equal(counted(fake), before, "a steady run asks the tables nothing");
  } finally {
    globalThis.fetch = real;
  }
});

// ---------------------------------------------------------------- the verified board

test("a board that holds blocks and no meter root gets no dataset tool at all", async () => {
  const fake = new FakeMap();
  fake.datasetHandler = new TableServer().handler;
  const board = fake.addBoard("someone else's map");
  fake.boards.get(board)?.blocks.push({
    id: "b1",
    title: "Notes",
    metaDescription: "",
    content: "",
    parentId: null,
  });
  const env = mapEnv(board);
  await ingestFixtures(env);
  const result = await runWith(tableRegistry(fake), ["publish", ...common(env)], env);
  assert.equal(result.code, 1);
  assert.match(result.err, /no "[^"]+" root/);
  for (const tool of [...TABLE_TOOLS, "upsert_rows", "delete_rows"])
    assert.equal(fake.calls(tool).length, 0, tool);
});

test("an empty board (no root, init not run) gets no dataset tool either", async () => {
  const fake = new FakeMap();
  fake.datasetHandler = new TableServer().handler;
  const board = fake.addBoard("empty");
  const env = mapEnv(board);
  await ingestFixtures(env);
  const result = await runWith(tableRegistry(fake), ["publish", ...common(env)], env);
  assert.equal(result.code, 1);
  for (const tool of [...TABLE_TOOLS, "upsert_rows", "delete_rows"])
    assert.equal(fake.calls(tool).length, 0, tool);
});

test("--json carries the table lines; the text names the counts per table", async () => {
  const { env, registry } = await oneBoard();
  const result = await runWith(registry, ["publish", "--json", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  const json = JSON.parse(result.out) as {
    tables: { slot: string; title: string; added: number; refused: number }[];
  };
  assert.deepEqual(
    json.tables.map((t) => [t.slot, t.title]),
    [
      ["usage", "Usage by day"],
      ["activity", "Activity by day"],
      ["prompts", "Prompts by day"],
      ["hours", "Requests by hour"],
    ],
  );
  assert.ok(json.tables[0] && json.tables[0].added > 0 && json.tables[0].refused === 0);
});

test("publish --dry-run sends no writer, says it would create, and lists keys per verb", async () => {
  const { fake, server, env, registry } = await oneBoard();
  const result = await runWith(registry, ["publish", "--dry-run", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  for (const tool of WRITERS) assert.equal(fake.calls(tool).length, 0, tool);
  assert.equal(server.tables.size, 0);
  assert.match(result.out, /^would create Usage by day$/m);
  assert.match(result.out, /^would add usage \d{4}-\d{2}-\d{2}\|testhost\|/m);
  assert.match(result.out, /^Usage by day \(dry run\): rows added [1-9]\d*, changed 0/m);
});

test("a dry run lists at most 20 keys per verb and says how many more; --json lists all of them", async () => {
  const { env, registry } = await oneBoard();
  for (let i = 0; i < 25; i++) {
    seedProject(env, `proj-${String(i).padStart(2, "0")}`, {
      tsUtc: "2026-10-03T10:00:00.000Z",
      input: 1000,
    });
  }
  const json = await runWith(registry, ["publish", "--dry-run", "--json", ...common(env)], env);
  const all = (JSON.parse(json.out) as { tables: { keys: { add: string[] } }[] }).tables[0]?.keys.add ?? [];
  assert.ok(all.length > 25);
  const dry = await runWith(registry, ["publish", "--dry-run", ...common(env)], env);
  assert.equal(dry.out.split("\n").filter((l) => l.startsWith("would add usage ")).length, 20);
  assert.match(dry.out, new RegExp(`^\\.\\.\\. and ${all.length - 20} more$`, "m"));
});

// ---------------------------------------------------------------- the error map

const lastRunOf = (env: Env, target: string) => {
  const reader = openReader(env.db);
  assert.ok(reader);
  try {
    return readLastRun(reader, target);
  } finally {
    reader.close();
  }
};

test("a row the table rejects: refused line with the date, exit 1, lastRun refused (sync), the run goes on", async () => {
  const { server, env, registry } = await oneBoard();
  server.rejectEvery = true;
  const result = await runWith(registry, ["sync", "--root", FIXTURES, ...common(env)], env);
  assert.equal(result.code, 1);
  assert.match(result.err, /^refused: Usage by day: \d{4}-\d{2}-\d{2}: /m);
  assert.equal(lastRunOf(env, "default")?.outcome, "refused");
  const publish = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(publish.code, 1);
});

test("a table limit: this target's step stops with the contract sentence, exit 1, lastRun failed; the other target runs", async () => {
  const s = await twoBoards();
  s.fake.answer("upsert_rows", {
    isError: true,
    text: "This table is full: it holds 10000 of 10000 rows. Delete rows to make room.",
  });
  const result = await runWith(s.tables, ["sync", "--root", FIXTURES, ...common(s.env)], s.env);
  assert.equal(result.code, 1);
  assert.match(result.err, /^\[default\] tables Usage by day: This table is full: /m);
  assert.equal(lastRunOf(s.env, "default")?.outcome, "failed");
  assert.equal(lastRunOf(s.env, "public")?.outcome, "ok");
  const onB = [...s.server.tables.values()].filter((t) => t.boardId === s.boardB);
  assert.equal(onB.length, 3, "the other target still got its tables (usage, activity, prompts)");
  assert.ok(onB.every((t) => t.rows.size > 0));
});

test("401 on the first target: exit 2, lastRun refused, the next target's tables are still written", async () => {
  const s = await twoBoards();
  s.fake.failWith("create_dataset", 401);
  const result = await runWith(s.tables, ["sync", "--root", FIXTURES, ...common(s.env)], s.env);
  assert.equal(result.code, 2);
  assert.match(result.err, /^\[default\] tables: /m);
  assert.equal(lastRunOf(s.env, "default")?.outcome, "refused");
  assert.equal(lastRunOf(s.env, "public")?.outcome, "ok");
  assert.equal([...s.server.tables.values()].filter((t) => t.boardId === s.boardB).length, 3);
  assert.equal([...s.server.tables.values()].filter((t) => t.boardId === s.boardA).length, 0);
});

test("publish exits by the same map: a limit is 1, a 402 is 2", async () => {
  const limit = await oneBoard();
  limit.fake.answer("create_dataset", {
    isError: true,
    text: "This account already holds the most data tables its plan allows.",
  });
  const full = await runWith(limit.registry, ["publish", ...common(limit.env)], limit.env);
  assert.equal(full.code, 1);
  assert.match(full.err, /^tables Usage by day: This account already holds the most data tables/m);
  const plan = await oneBoard();
  plan.fake.failWith("create_dataset", 402);
  const paid = await runWith(plan.registry, ["publish", ...common(plan.env)], plan.env);
  assert.equal(paid.code, 2);
});

test("a published target's block lines are still printed when the tables fail", async () => {
  const { fake, env, registry } = await oneBoard();
  fake.failWith("create_dataset", 402);
  const result = await runWith(registry, ["publish", ...common(env)], env);
  assert.match(result.out, /^\d+ writes, \d+ unchanged, \d+ calls$/m);
});

// ---------------------------------------------------------------- reprice --publish

test("reprice --publish: a price move upserts the changed cost cells and only them", async () => {
  const { fake, server, env, registry } = await oneBoard();
  seedProject(env, "alpha-opus", { tsUtc: "2026-10-03T10:00:00.000Z", input: 1_000_000 });
  seedProject(env, "beta-sonnet", {
    tsUtc: "2026-10-04T10:00:00.000Z",
    input: 1_000_000,
    model: "claude-sonnet-5-5",
  });
  const first = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(first.code, 0, first.err);
  const before = new Map(rowsOf(server, "Usage by day").map(([k, v]) => [k, JSON.stringify(v)]));
  const opusKeys = [...before.keys()].filter((k) => k.endsWith("|claude-opus-5-5"));
  assert.ok(opusKeys.length > 0 && opusKeys.length < before.size);
  const price = PRICING_TABLE.models["claude-opus-5-5"]?.[0];
  assert.ok(price);
  const was = price.input;
  price.input = was + 1;
  try {
    const upserts = fake.calls("upsert_rows").length;
    const result = await runWith(registry, ["reprice", "--publish", ...common(env)], env);
    assert.equal(result.code, 0, result.err);
    const sent = fake
      .calls("upsert_rows")
      .slice(upserts)
      .flatMap((c) => c.args.rows as { key: string }[]);
    const tableRows = sent.filter((r) => before.has(r.key));
    assert.deepEqual(
      tableRows.map((r) => r.key).sort(),
      opusKeys.sort(),
      "only the rows of the model whose price moved were sent",
    );
    const after = new Map(rowsOf(server, "Usage by day").map(([k, v]) => [k, JSON.stringify(v)]));
    for (const [key, value] of before) {
      assert.equal(after.get(key) !== value, opusKeys.includes(key), key);
    }
  } finally {
    price.input = was;
  }
});

test("reprice --publish passes --allow-shrink through: without it a lowered row is refused, with it the row is sent", async () => {
  const { server, env, registry } = await oneBoard();
  const first = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(first.code, 0, first.err);
  const db = new DatabaseSync(env.db);
  const victim = db
    .prepare("SELECT row_key FROM table_ledger WHERE slot = 'usage' ORDER BY row_key LIMIT 1")
    .get();
  assert.ok(victim);
  db.prepare(
    "UPDATE table_ledger SET requests = requests + 1000, values_hash = 'x' WHERE row_key = ? AND slot = 'usage'",
  ).run(String(victim.row_key));
  db.close();
  const refused = await runWith(registry, ["reprice", "--publish", ...common(env)], env);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /refused: Usage by day: .*meter publish --allow-shrink/);
  const allowed = await runWith(registry, ["reprice", "--publish", "--allow-shrink", ...common(env)], env);
  assert.equal(allowed.code, 0, allowed.err);
  assert.ok(server.byTitle("Usage by day").rows.has(String(victim.row_key)));
});

test("sync has no --allow-shrink: the same lowered row is refused every hour and the line names the command", async () => {
  const { env, registry } = await oneBoard();
  await runWith(registry, ["publish", ...common(env)], env);
  const db = new DatabaseSync(env.db);
  db.exec(
    "UPDATE table_ledger SET requests = requests + 1000, values_hash = 'x' WHERE slot = 'usage' AND row_key = (SELECT min(row_key) FROM table_ledger WHERE slot = 'usage')",
  );
  db.close();
  const result = await runWith(registry, ["sync", "--root", FIXTURES, ...common(env)], env);
  assert.equal(result.code, 1);
  assert.match(result.err, /meter publish --allow-shrink/);
});

// ---------------------------------------------------------------- privacy on the table path

const TABLE_WIRE_TOOLS = ["create_dataset", "upsert_rows", "delete_rows", "list_datasets", "query_dataset"];

test("the key is on no table request body, only in the Authorization header", async () => {
  const { fake, env, registry } = await oneBoard();
  const first = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(first.code, 0, first.err);
  // a second run that reads the table back (list + query) and deletes a stale key (delete_rows) needs a ledger-less store
  const db = new DatabaseSync(env.db);
  db.exec("DELETE FROM table_ledger");
  db.exec("DELETE FROM sync_state WHERE period_key LIKE 'table:%:rebuilt'");
  db.close();
  const second = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(second.code, 0, second.err);
  const tableCalls = fake.wire.filter((c) => TABLE_WIRE_TOOLS.includes(c.tool));
  for (const tool of ["create_dataset", "upsert_rows", "query_dataset"]) {
    assert.ok(
      tableCalls.some((c) => c.tool === tool),
      `positive control: the run sent ${tool}`,
    );
  }
  for (const call of tableCalls) {
    assert.equal(call.authorization, `Bearer ${fake.key}`, call.tool);
    assert.ok(!call.bodyText.includes(fake.key), `${call.tool} body holds the key`);
    assert.ok(!call.bodyText.includes("mmap_"), `${call.tool} body holds a key-looking text`);
  }
});

test("no upsert_rows body carries a path: no /Users/, no -Users-, no slash in a project or model cell", async () => {
  const { fake, server, env, registry } = await oneBoard();
  const result = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  const upserts = fake.calls("upsert_rows");
  assert.ok(upserts.length > 0, "positive control: rows were sent");
  let cells = 0;
  for (const call of upserts) {
    assert.doesNotMatch(call.bodyText, /\/Users\/|-Users-|\/home\//);
    for (const row of call.args.rows as { values: Record<string, unknown> }[]) {
      for (const column of ["project", "model"]) {
        if (!(column in row.values)) continue; // Activity by day has no project or model column
        const cell = row.values[column];
        assert.equal(typeof cell, "string", column);
        assert.ok(!(cell as string).includes("/"), `${column}: ${cell}`);
        cells += 1;
      }
    }
  }
  assert.ok(cells > 0);
  for (const title of ["Usage by day", "Activity by day"]) {
    assert.doesNotMatch(JSON.stringify([...server.byTitle(title).rows]), /\/Users\/|-Users-|\/home\//, title);
  }
});

// ---------------------------------------------------------------- the refusal hint names the target

test("with two targets a refusal names its own target in the command; with one it stays plain", async () => {
  const s = await twoBoards();
  await runWith(s.tables, ["publish", ...common(s.env)], s.env);
  const raise = (): void => {
    const db = new DatabaseSync(s.env.db);
    db.exec("UPDATE table_ledger SET requests = requests + 1000, values_hash = 'x' WHERE slot = 'usage'");
    db.close();
  };
  raise();
  const result = await runWith(s.tables, ["sync", "--root", FIXTURES, ...common(s.env)], s.env);
  assert.equal(result.code, 1);
  assert.match(
    result.err,
    /^\[default\] refused: Usage by day: .*`meter publish --allow-shrink --target default`/m,
  );
  assert.match(
    result.err,
    /^\[public\] refused: Usage by day: .*`meter publish --allow-shrink --target public`/m,
  );
  const one = await oneBoard();
  await runWith(one.registry, ["publish", ...common(one.env)], one.env);
  const db = new DatabaseSync(one.env.db);
  db.exec("UPDATE table_ledger SET requests = requests + 1000, values_hash = 'x' WHERE slot = 'usage'");
  db.close();
  const plain = await runWith(one.registry, ["sync", "--root", FIXTURES, ...common(one.env)], one.env);
  assert.match(plain.err, /`meter publish --allow-shrink`/);
  assert.doesNotMatch(plain.err, /--target/);
});
