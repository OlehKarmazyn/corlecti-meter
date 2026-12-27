import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { NEEDS } from "../../src/sinks/dashboard/web/needs.js";
import { TABLE_SLOTS, TABLE_SPECS, TABLES_VERSION } from "../../src/tables/tables.js";
import { run, tempEnv } from "./rollup-helpers.js";

interface SchemaColumn {
  id: string;
  name: string;
  type: string;
  currency?: string;
  nullable: boolean;
  required: boolean;
}

interface SchemaTable {
  slot: string;
  title: string;
  source: string;
  key: string[];
  columns: SchemaColumn[];
}

interface Schema {
  schema: string;
  tablesVersion: string;
  tables: SchemaTable[];
}

const COMMITTED = "docs/artifact/tables.schema.json";

async function printed(): Promise<{ text: string; schema: Schema }> {
  const env = tempEnv();
  const result = await run(["tables", "--schema", "--config", env.config], env);
  assert.equal(result.code, 0, result.err);
  return { text: result.out, schema: JSON.parse(result.out) as Schema };
}

const GOLDEN = JSON.parse(readFileSync("tests/fixtures/tables-golden/collect.json", "utf8")) as Record<
  string,
  { rows?: { key: string; values: Record<string, unknown> }[] }
>;

const escapeSegment = (s: string): string => s.replaceAll("\\", "\\\\").replaceAll("|", "\\|");

test("artifact kit: the committed schema file equals what meter tables --schema prints", async () => {
  const { schema } = await printed();
  assert.deepEqual(JSON.parse(readFileSync(COMMITTED, "utf8")), schema);
});

test("artifact kit: the document names its schema and the tables version", async () => {
  const { schema } = await printed();
  assert.equal(schema.schema, "corlecti-meter/tables@1");
  assert.equal(schema.tablesVersion, TABLES_VERSION);
});

test("artifact kit: one table per slot in TABLE_SLOTS order, with title and source label", async () => {
  const { schema } = await printed();
  assert.deepEqual(
    schema.tables.map((t) => t.slot),
    ["usage", "activity", "prompts", "hours", "limits", "limitsNow", "limitCurve"],
  );
  assert.deepEqual(
    schema.tables.map((t) => t.slot),
    [...TABLE_SLOTS],
  );
  for (const table of schema.tables) {
    const slot = table.slot as keyof typeof TABLE_SPECS;
    assert.equal(table.title, TABLE_SPECS[slot].title);
    assert.equal(table.source, `corlecti-meter:${table.slot}@1`);
  }
});

test("artifact kit: every column of every spec appears with its id, name, type and currency", async () => {
  const { schema } = await printed();
  for (const table of schema.tables) {
    const spec = TABLE_SPECS[table.slot as keyof typeof TABLE_SPECS];
    assert.equal(table.columns.length, spec.columns.length, table.slot);
    spec.columns.forEach((column, i) => {
      const got = table.columns[i] as SchemaColumn;
      assert.equal(got.id, column.id);
      assert.equal(got.name, column.name);
      assert.equal(got.type, column.type);
      assert.equal(got.currency, column.type === "money" ? "USD" : undefined);
    });
  }
});

test("artifact kit: the usage key is date, host, tool, project, model", async () => {
  const { schema } = await printed();
  assert.deepEqual(schema.tables[0]?.key, ["date", "host", "tool", "project", "model"]);
});

test("artifact kit: the other keys are the ones the row builders use", async () => {
  const { schema } = await printed();
  const keys = Object.fromEntries(schema.tables.map((t) => [t.slot, t.key]));
  assert.deepEqual(keys.activity, ["date", "host"]);
  assert.deepEqual(keys.prompts, ["date", "host", "kind", "name"]);
  assert.deepEqual(keys.hours, ["date", "host"]);
  assert.deepEqual(keys.limits, ["week_end"]);
  assert.deepEqual(keys.limitsNow, ["window"]);
  assert.deepEqual(keys.limitCurve, ["week_end", "hour"]);
});

test("artifact kit: every golden row key is the escaped join of its key cells, and no non-nullable cell is null", async () => {
  const { schema } = await printed();
  let checked = 0;
  for (const table of schema.tables) {
    for (const row of GOLDEN[table.slot]?.rows ?? []) {
      const joined = table.key.map((id) => escapeSegment(String(row.values[id] ?? ""))).join("|");
      assert.equal(row.key, joined, `${table.slot} ${row.key}`);
      for (const column of table.columns) {
        if (!column.nullable) assert.notEqual(row.values[column.id], null, `${table.slot}.${column.id}`);
      }
      checked += 1;
    }
  }
  assert.equal(checked, 4 + 4 + 4 + 3 + 2 + 2 + 2);
});

test("artifact kit: only the prompts name key column is nullable, and activity requests is nullable", async () => {
  const { schema } = await printed();
  for (const table of schema.tables) {
    for (const id of table.key) {
      const column = table.columns.find((c) => c.id === id) as SchemaColumn;
      assert.equal(column.nullable, table.slot === "prompts" && id === "name", `${table.slot}.${id}`);
    }
  }
  const requests = schema.tables[1]?.columns.find((c) => c.id === "requests");
  assert.equal(requests?.nullable, true);
});

test("artifact kit: required is exactly the required list of NEEDS", async () => {
  const { schema } = await printed();
  for (const table of schema.tables) {
    const needs = NEEDS[table.slot as keyof typeof NEEDS];
    assert.deepEqual(
      table.columns.filter((c) => c.required).map((c) => c.id),
      needs.required.map((n) => n.id),
      table.slot,
    );
    assert.deepEqual(
      table.columns.filter((c) => !c.required).map((c) => c.id),
      needs.optional.map((n) => n.id),
      table.slot,
    );
  }
});

test("artifact kit: --json and --dry-run print the same bytes", async () => {
  const env = tempEnv();
  const plain = await run(["tables", "--schema", "--config", env.config], env);
  const json = await run(["tables", "--schema", "--json", "--config", env.config], env);
  const dry = await run(["tables", "--schema", "--dry-run", "--config", env.config], env);
  assert.equal(json.out, plain.out);
  assert.equal(dry.out, plain.out);
  assert.equal(dry.code, 0);
});

test("artifact kit: tables without --schema exits 2 and prints nothing on stdout", async () => {
  const env = tempEnv();
  const result = await run(["tables", "--config", env.config], env);
  assert.equal(result.code, 2);
  assert.equal(result.out, "");
  assert.match(result.err, /meter tables takes --schema/);
});

test("artifact kit: a config path that does not exist still prints the schema with exit 0", async () => {
  const env = tempEnv();
  const missing = join(env.dir, "no-such-config.json");
  const result = await run(
    ["tables", "--schema", "--config", missing, "--db", join(env.dir, "none.db")],
    env,
  );
  assert.equal(result.code, 0, result.err);
  assert.equal(JSON.parse(result.out).schema, "corlecti-meter/tables@1");
});
