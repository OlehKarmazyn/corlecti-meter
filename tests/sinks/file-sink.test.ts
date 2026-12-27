import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commands } from "../../src/cli/index.js";
import { ensurePricingVersion } from "../../src/pricing/version.js";
import { insertPrompts, openStore } from "../../src/store/index.js";
import { writeLimitSnapshot } from "../../src/store/limits.js";
import { type Env, ingestFixtures, seedProject, tempEnv } from "../cli/rollup-helpers.js";
import { common, MAP_URL, registryFor, runWith } from "./cli-helpers.js";
import { FakeMap } from "./fake-map.js";
import { TableServer } from "./table-server.js";
import { editTarget } from "./targets-helpers.js";

// The `file` sink writes the rows a Map target with the same options gets, to `<dir>/<slot>.jsonl` and
// `<slot>.csv`, then `manifest.json`; atomically, owner-only, nothing in a dry run, no file of a slot that is off.

/** The fixtures plus `visible` ($4.00) and `hidden-zeta` ($1.00), prompts of both, and two limit readings. */
async function seeded(config: Record<string, unknown>): Promise<Env> {
  const env = tempEnv({ statusPath: "~/status.json", ...config });
  await ingestFixtures(env);
  seedProject(env, "visible", { tsUtc: "2026-10-03T10:00:00.000Z", input: 1_000_000 });
  seedProject(env, "hidden-zeta", { tsUtc: "2026-10-04T10:00:00.000Z", input: 250_000 });
  const store = openStore(env.db);
  ensurePricingVersion(store);
  insertPrompts(store, [
    {
      tsUtc: "2026-10-03T09:00:00.000Z",
      tool: "claude_code",
      sessionId: "p-visible",
      projectRoot: "/work/visible",
      chars: 12,
      isSlashCommand: false,
    },
    {
      tsUtc: "2026-10-04T09:00:00.000Z",
      tool: "claude_code",
      sessionId: "p-hidden",
      projectRoot: "/work/hidden-zeta",
      chars: 40,
      isSlashCommand: false,
    },
  ]);
  writeLimitSnapshot(store, "2026-10-02T10:00:00.000Z", [
    { window: "seven_day", utilization: 18, resetsAt: "2026-10-07T19:59:59.815Z" },
  ]);
  writeLimitSnapshot(store, "2026-10-09T10:00:00.000Z", [
    { window: "seven_day", utilization: 41, resetsAt: "2026-10-14T19:59:59.815Z" },
    { window: "five_hour", utilization: 12, resetsAt: "2026-10-09T15:00:00.000Z" },
  ]);
  store.close();
  return env;
}

interface WireRow {
  key: string;
  values: Record<string, unknown>;
}

/** Every row `upsert_rows` sent to `board`, by the title of its table. */
function wireRowsByTitle(fake: FakeMap, server: TableServer, board: string): Map<string, WireRow[]> {
  const byTitle = new Map<string, WireRow[]>();
  for (const call of fake.calls("upsert_rows")) {
    if (call.args.boardId !== board) continue;
    const title = server.tables.get(String(call.args.datasetId))?.title as string;
    byTitle.set(title, [...(byTitle.get(title) ?? []), ...(call.args.rows as WireRow[])]);
  }
  return byTitle;
}

/** A `.jsonl` file as wire rows: `key` out, every other field a value. */
function jsonlRows(path: string): WireRow[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const { key, ...values } = JSON.parse(line) as Record<string, unknown>;
      return { key: key as string, values };
    });
}

/** RFC 4180: quoted fields with `""` for a quote, CRLF between records. */
function parseCsv(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i] as string;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      record.push(field);
      field = "";
    } else if (c === "\r" && text[i + 1] === "\n") {
      record.push(field);
      records.push(record);
      record = [];
      field = "";
      i += 1;
    } else field += c;
  }
  if (field !== "" || record.length > 0) records.push([...record, field]);
  return records;
}

const byKey = (a: WireRow, b: WireRow): number => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** Publishes a Map target `map` and a file target `file` with the same `options`; returns the wire rows and the folder. */
async function twins(options: Record<string, unknown>, top: Record<string, unknown> = {}) {
  const fake = new FakeMap();
  const server = new TableServer();
  fake.datasetHandler = server.handler;
  const board = fake.addBoard("AI Usage · test");
  const env = await seeded({
    ...top,
    publish: [
      { name: "map", boardId: board, url: MAP_URL, ...options },
      { name: "file", kind: "file", dir: "~/export", ...options },
    ],
  });
  const registry = registryFor(fake);
  const init = await runWith(
    registry,
    ["map", "init", "--target", "map", "--board-id", board, ...common(env)],
    env,
  );
  assert.equal(init.code, 0, init.err);
  const result = await runWith(registry, ["publish", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  return { wire: wireRowsByTitle(fake, server, board), dir: join(env.dir, "export") };
}

function assertSameRows(wire: Map<string, WireRow[]>, dir: string, slots: string[]): void {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  assert.deepEqual(
    manifest.tables.map((t: { slot: string }) => t.slot),
    slots,
  );
  assert.deepEqual([...wire.keys()].sort(), manifest.tables.map((t: { title: string }) => t.title).sort());
  for (const table of manifest.tables as { slot: string; title: string; rows: number }[]) {
    const sent = [...(wire.get(table.title) ?? [])].sort(byKey);
    assert.ok(sent.length > 0, `${table.slot}: the Map got rows`);
    assert.equal(table.rows, sent.length, `${table.slot}: manifest rows`);
    assert.deepEqual(jsonlRows(join(dir, `${table.slot}.jsonl`)).sort(byKey), sent, `${table.slot}.jsonl`);
    const [header, ...records] = parseCsv(readFileSync(join(dir, `${table.slot}.csv`), "utf8"));
    assert.deepEqual(
      header,
      ["key", ...Object.keys((sent[0] as WireRow).values)],
      `${table.slot}.csv header`,
    );
    const asText = sent.map((row) => [
      row.key,
      ...Object.values(row.values).map((cell) => (cell === null ? "" : String(cell))),
    ]);
    assert.deepEqual(
      records.sort((a, b) => (a[0] as string).localeCompare(b[0] as string)),
      asText.sort((a, b) => (a[0] as string).localeCompare(b[0] as string)),
      `${table.slot}.csv`,
    );
  }
}

test("file sink: rows equal the Map rows of the same target (a project list, folded)", async () => {
  const { wire, dir } = await twins({ projects: ["visible"], hostLabel: "neutral", byHour: false });
  assertSameRows(wire, dir, ["usage", "activity", "prompts"]);
});

test("file sink: rows equal the Map rows of the same target (all projects, limits on, seven slots)", async () => {
  const { wire, dir } = await twins({ projects: "all" }, { limits: { publish: true } });
  assertSameRows(wire, dir, ["usage", "activity", "prompts", "hours", "limits", "limitsNow", "limitCurve"]);
});

test("file sink: a hidden project is in no file of a project-list target (and is in the all-projects target's files)", async () => {
  const env = await seeded({
    publish: [
      { name: "everything", kind: "file", dir: "~/all" },
      { name: "public", kind: "file", dir: "~/public", projects: ["visible"] },
    ],
  });
  const result = await runWith(commands, ["publish", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  const text = (dir: string): string =>
    readdirSync(dir)
      .map((name) => readFileSync(join(dir, name), "utf8"))
      .join("\n");
  assert.match(text(join(env.dir, "all")), /hidden-zeta/);
  assert.match(text(join(env.dir, "public")), /visible/);
  assert.doesNotMatch(text(join(env.dir, "public")), /hidden-zeta/);
});

test("file sink: files are owner-only, the folder it creates is owner-only, and no temp file is left", async () => {
  const env = await seeded({ publish: { kind: "file", dir: "~/export" } });
  const result = await runWith(commands, ["publish", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  const dir = join(env.dir, "export");
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  const names = readdirSync(dir).sort();
  assert.deepEqual(names, [
    "activity.csv",
    "activity.jsonl",
    "hours.csv",
    "hours.jsonl",
    "manifest.json",
    "prompts.csv",
    "prompts.jsonl",
    "usage.csv",
    "usage.jsonl",
  ]);
  for (const name of names) assert.equal(statSync(join(dir, name)).mode & 0o777, 0o600, name);
});

test("file sink: the manifest names the schema, the zone and each table's label, files and columns", async () => {
  const env = await seeded({ timezone: "Europe/Warsaw", publish: { kind: "file", dir: "~/export" } });
  const result = await runWith(commands, ["publish", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  const manifest = JSON.parse(readFileSync(join(env.dir, "export", "manifest.json"), "utf8"));
  assert.equal(manifest.schema, "corlecti-meter/file-sink@1");
  assert.equal(manifest.written_at, "2026-10-09T12:00:00.000Z");
  assert.equal(manifest.timezone, "Europe/Warsaw");
  const usage = manifest.tables[0];
  assert.equal(usage.slot, "usage");
  assert.equal(usage.title, "Usage by day");
  assert.equal(usage.source, "corlecti-meter:usage@1");
  assert.deepEqual(usage.files, ["usage.jsonl", "usage.csv"]);
  assert.deepEqual(usage.columns[0], { id: "date", name: "Date", type: "date" });
});

test("file sink: the files of a table that is switched off are removed", async () => {
  const env = await seeded({ publish: [{ name: "export", kind: "file", dir: "~/export" }] });
  const dir = join(env.dir, "export");
  const first = await runWith(commands, ["publish", ...common(env)], env);
  assert.equal(first.code, 0, first.err);
  assert.ok(existsSync(join(dir, "hours.jsonl")));
  editTarget(env, "export", (target) => {
    target.tables = { hours: false };
  });
  const second = await runWith(commands, ["publish", ...common(env)], env);
  assert.equal(second.code, 0, second.err);
  assert.equal(existsSync(join(dir, "hours.jsonl")), false);
  assert.equal(existsSync(join(dir, "hours.csv")), false);
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  assert.deepEqual(
    manifest.tables.map((t: { slot: string }) => t.slot),
    ["usage", "activity", "prompts"],
  );
});

test("file sink: a second run says update for the files it rewrites", async () => {
  const env = await seeded({ publish: { kind: "file", dir: "~/export" } });
  const first = await runWith(commands, ["publish", ...common(env)], env);
  assert.match(first.out, /^created usage\.jsonl$/m);
  const second = await runWith(commands, ["publish", ...common(env)], env);
  assert.equal(second.code, 0, second.err);
  assert.match(second.out, /^updated usage\.jsonl$/m);
  assert.match(second.out, /^Usage by day: rows added \d+, /m);
});

test("file sink: a dry run creates and writes nothing", async () => {
  const env = await seeded({ publish: { kind: "file", dir: "~/export" } });
  const result = await runWith(commands, ["publish", "--dry-run", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^would create manifest\.json$/m);
  assert.equal(existsSync(join(env.dir, "export")), false);
});

test("file sink: a dir that exists and is not a folder is refused before anything is written", async () => {
  const env = await seeded({ publish: { kind: "file", dir: "~/status.json" } });
  await runWith(commands, ["status", ...common(env)], env);
  const result = await runWith(commands, ["publish", ...common(env)], env);
  assert.equal(result.code, 2);
  assert.match(result.err, /^publish: .*is not a folder/m);
});

test("file sink: a write that fails leaves no temp file behind", async () => {
  const env = await seeded({ publish: { kind: "file", dir: "~/export" } });
  const dir = join(env.dir, "export");
  // a non-empty folder where usage.jsonl goes: the temp file is written, the rename over the folder fails
  mkdirSync(join(dir, "usage.jsonl"), { recursive: true });
  writeFileSync(join(dir, "usage.jsonl", "keep"), "x");
  const result = await runWith(commands, ["publish", ...common(env)], env);
  assert.equal(result.code, 1);
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.includes(".tmp-")),
    [],
  );
  assert.equal(existsSync(join(dir, "manifest.json")), false);
});
