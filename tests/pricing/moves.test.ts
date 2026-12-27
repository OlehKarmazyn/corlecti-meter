import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { type PricingTable, pricingTable, usePricingTable } from "../../src/pricing/cost.js";
import { ensurePricingVersion, pricingMovesByItself } from "../../src/pricing/version.js";
import { getMeta, openStore, upsertRequests } from "../../src/store/index.js";
import { openReader } from "../../src/store/sources.js";
import { type Env, run, tempEnv } from "../cli/rollup-helpers.js";
import { toFormat10 } from "../store/old-store.js";
import { datedTable } from "./dated-table.js";

// What a new price table does to a store that already has one. It moves by itself when no figure changes: every stored price is
// in it unchanged and no added one holds for a request of its model. Else it takes `meter reprice`, and the last line of
// `sync` on stderr, which is what the menu reads, names that command. The store of every test has one request, $4.00 of
// claude-opus-5-5, on 2026-10-09 at 10:00 UTC.

const NOW = "2026-10-15T13:00:00.000Z";
const REFUSED = /^status: store prices are version \S+ but this build embeds \S+; run `meter reprice` /;

function seeded(): Env {
  const env = tempEnv({ sources: { claudeCode: { enabled: false } } });
  const store = openStore(env.db);
  ensurePricingVersion(store);
  upsertRequests(store, [
    {
      tsUtc: "2026-10-09T10:00:00.000Z",
      tool: "claude_code",
      sessionId: "seed-session",
      model: "claude-opus-5-5",
      messageId: "msg_1",
      requestKey: "req_1",
      input: 1_000_000,
      projectRoot: "/work/app",
    },
  ]);
  store.close();
  return env;
}

const cli = (env: Env, ...argv: string[]) => run([...argv, "--db", env.db, "--config", env.config], env, NOW);

const lastLine = (text: string): string => text.trimEnd().split("\n").at(-1) ?? "";

async function month(env: Env): Promise<number> {
  const result = await cli(env, "query", "--period", "2026-10", "--json");
  assert.equal(result.code, 0, result.err);
  return JSON.parse(result.out).totals.cost_usd;
}

function metaOf(env: Env, key: string): string | null {
  const store = openStore(env.db);
  const value = getMeta(store, key);
  store.close();
  return value;
}

function movesByItself(env: Env): boolean {
  const reader = openReader(env.db);
  assert.ok(reader);
  try {
    return pricingMovesByItself(reader);
  } finally {
    reader.close();
  }
}

async function under(table: PricingTable, use: () => Promise<void>): Promise<void> {
  const restore = usePricingTable(table);
  try {
    await use();
  } finally {
    restore();
  }
}

/** `sync` takes the table in by itself: the figure is as it was, nothing is to be published again, and no line asks for anything. */
async function takenIn(env: Env, version: string): Promise<void> {
  assert.equal(movesByItself(env), true);
  const synced = await cli(env, "sync");
  assert.equal(synced.code, 0, synced.err);
  assert.doesNotMatch(synced.out + synced.err, /meter reprice/);
  assert.match(lastLine(synced.out), /^sync: started /);
  assert.equal(metaOf(env, "pricing_version"), version);
  assert.equal(metaOf(env, "republish_pending"), null);
  assert.equal(await month(env), 4);
  const status = await cli(env, "status", "--dry-run");
  assert.equal(status.code, 0, status.err);
  assert.equal(JSON.parse(status.out).last30.cost_usd, 4);
}

/** The store stays; `sync` ends with the command that moves it, `status` and `query` refuse; `reprice` moves and flags. */
async function takesReprice(env: Env, stored: string, after: number): Promise<void> {
  assert.equal(movesByItself(env), false);
  const synced = await cli(env, "sync");
  assert.equal(synced.code, 1, synced.out);
  assert.match(lastLine(synced.err), REFUSED);
  assert.equal(metaOf(env, "pricing_version"), stored);
  for (const argv of [
    ["status", "--dry-run"],
    ["query", "--period", "2026-10"],
  ]) {
    const result = await cli(env, ...argv);
    assert.equal(result.code, 1, result.out);
    assert.match(result.err, /run `meter reprice`/);
  }
  const moved = await cli(env, "reprice");
  assert.equal(moved.code, 0, moved.err);
  assert.equal(metaOf(env, "republish_pending"), pricingTable().version);
  assert.equal(await month(env), after);
  // the job's next run is a full sync, so the menu does not go on asking for what was just done
  const again = await cli(env, "sync", "--scheduled");
  assert.doesNotMatch(lastLine(again.err), REFUSED);
  assert.match(lastLine(again.out), /^sync: started /);
}

const stored = (): string => pricingTable().version;

test("a table with one more model moves the store by itself", async () => {
  const env = seeded();
  const added = [{ from: "", input: 1, output: 5, cacheRead: 0.1, cacheW5m: 1.25, cacheW1h: 2 }];
  const table = {
    ...pricingTable(),
    version: "2027-01-01",
    models: { ...pricingTable().models, "claude-next-9": added },
  };
  await under(table, () => takenIn(env, "2027-01-01"));
});

test("a price added from tomorrow moves the store by itself", async () => {
  const env = seeded();
  await under(datedTable("2026-10-16T00:00", "2027-01-01"), async () => {
    await takenIn(env, "2027-01-01");
    const rows = new DatabaseSync(env.db);
    assert.deepEqual(
      rows
        .prepare("SELECT valid_from, input FROM pricing WHERE model = 'claude-opus-5-5' ORDER BY valid_from")
        .all()
        .map((r) => [r.valid_from, r.input]),
      [
        ["", 4],
        ["2026-10-16T00:00", 8],
      ],
    );
    rows.close();
  });
});

test("a price added from last month takes meter reprice, and the figure changes only then", async () => {
  const env = seeded();
  const was = stored();
  await under(datedTable("2026-09-01T00:00", "2027-01-01"), () => takesReprice(env, was, 8));
});

test("a price added from the quarter hour of the newest request takes meter reprice: it holds for that request", async () => {
  const env = seeded();
  const was = stored();
  await under(datedTable("2026-10-09T10:00", "2027-01-01"), () => takesReprice(env, was, 8));
});

test("a price added from the quarter hour after the newest request moves by itself", async () => {
  const env = seeded();
  await under(datedTable("2026-10-09T10:15", "2027-01-01"), () => takenIn(env, "2027-01-01"));
});

test("a changed price takes meter reprice", async () => {
  const env = seeded();
  const was = stored();
  const [opus] = pricingTable().models["claude-opus-5-5"] ?? [];
  assert.ok(opus);
  const table = {
    ...pricingTable(),
    version: "2027-01-01",
    models: { ...pricingTable().models, "claude-opus-5-5": [{ ...opus, input: 5 }] },
  };
  await under(table, () => takesReprice(env, was, 5));
});

test("a dated price that is taken out again takes meter reprice", async () => {
  const env = seeded();
  await under(datedTable("2026-10-16T00:00", "2027-01-01"), () => takenIn(env, "2027-01-01"));
  await under({ ...pricingTable(), version: "2027-02-01" }, () => takesReprice(env, "2027-01-01", 4));
});

test("a store of format 10 is brought to the new format and then takes the new table by itself", async () => {
  const env = seeded();
  const old = new DatabaseSync(env.db);
  toFormat10(old);
  old.close();
  await under(datedTable("2026-10-16T00:00", "2027-01-01"), async () => {
    assert.equal(movesByItself(env), true);
    const synced = await cli(env, "sync");
    assert.equal(synced.code, 0, synced.err);
    assert.doesNotMatch(synced.out + synced.err, /meter reprice/);
    assert.equal(metaOf(env, "pricing_version"), "2027-01-01");
    assert.equal(await month(env), 4);
  });
});

test("a store of format 10 that the new table would recost stays at its prices and says so", async () => {
  const env = seeded();
  const was = stored();
  const old = new DatabaseSync(env.db);
  toFormat10(old);
  old.close();
  await under(datedTable("2026-09-01T00:00", "2027-01-01"), async () => {
    const synced = await cli(env, "sync");
    assert.equal(synced.code, 1, synced.out);
    assert.match(lastLine(synced.err), REFUSED);
    assert.equal(metaOf(env, "pricing_version"), was);
  });
});

test("a price added from before the newest request moves by itself when that model has no request since", async () => {
  const env = seeded();
  const store = openStore(env.db);
  upsertRequests(store, [
    {
      tsUtc: "2026-10-12T10:00:00.000Z",
      tool: "claude_code",
      sessionId: "later-session",
      model: "claude-of-nobody",
      messageId: "msg_2",
      requestKey: "req_2",
      input: 5,
      projectRoot: "/work/app",
    },
  ]);
  store.close();
  await under(datedTable("2026-10-11T00:00", "2027-01-01"), () => takenIn(env, "2027-01-01"));
});

test("doctor names meter reprice while the costs are refused, and not after it", async () => {
  const env = seeded();
  const lineOf = async (): Promise<string> =>
    (await cli(env, "doctor", "--dry-run")).out.split("\n").find((line) => line.includes("Prices")) ?? "";
  await under(datedTable("2026-09-01T00:00", "2027-01-01"), async () => {
    assert.match(await lineOf(), /Meter's prices changed/);
    assert.equal((await cli(env, "reprice")).code, 0);
    assert.doesNotMatch(await lineOf(), /Meter's prices changed/);
  });
});
