import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { openReader } from "../../src/store/sources.js";
import { type Env, FIXTURES, run } from "./rollup-helpers.js";

// The zone is pinned. Config `timezone` wins; without it the zone of the first ingest is written into
// `meta.timezone` and used from then on, wherever the Mac travels.

const ORIGINAL_TZ = process.env.TZ;
afterEach(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

/** A config file that sets no `timezone` at all (tempEnv always sets one). */
function envWithoutZone(): Env {
  const dir = mkdtempSync(join(tmpdir(), "meter-tz-"));
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify({ hostLabel: "testhost" }));
  return { dir, db: join(dir, "m.db"), config };
}

function pinnedZone(env: Env): string | null {
  const reader = openReader(env.db);
  if (reader === null) return null;
  try {
    const row = reader.db.prepare("SELECT value FROM meta WHERE key = 'timezone'").get();
    return row === undefined ? null : String(row.value);
  } finally {
    reader.close();
  }
}

const common = (env: Env): string[] => ["--db", env.db, "--config", env.config];

async function ingest(env: Env): Promise<void> {
  const result = await run(["ingest", "--root", FIXTURES, ...common(env)], env, "2026-10-09T11:00:00Z");
  assert.equal(result.code, 0, result.err);
}

async function queryTz(env: Env): Promise<string> {
  const result = await run(["query", "--period", "2026-10", "--json", ...common(env)], env);
  assert.equal(result.code, 0, result.err);
  return (JSON.parse(result.out) as { tz: string }).tz;
}

test("a fresh store pins the zone of its first ingest", async () => {
  process.env.TZ = "Europe/Berlin";
  const env = envWithoutZone();
  await ingest(env);
  assert.equal(pinnedZone(env), "Europe/Berlin");
});

test("once pinned, travelling (the system zone changes) changes nothing in query, report and status", async () => {
  process.env.TZ = "Europe/Berlin";
  const env = envWithoutZone();
  await ingest(env);
  const home = await run(["query", "--period", "2026-10", "--json", ...common(env)], env);
  const homeReport = await run(["report", "--period", "2026-10", ...common(env)], env);
  const homeStatus = await run(["status", "--dry-run", ...common(env)], env);
  process.env.TZ = "Pacific/Pago_Pago";
  const away = await run(["query", "--period", "2026-10", "--json", ...common(env)], env);
  const awayReport = await run(["report", "--period", "2026-10", ...common(env)], env);
  const awayStatus = await run(["status", "--dry-run", ...common(env)], env);
  assert.equal((JSON.parse(away.out) as { tz: string }).tz, "Europe/Berlin");
  assert.equal(away.out, home.out);
  assert.equal(awayReport.out, homeReport.out);
  assert.equal(awayStatus.out, homeStatus.out);
});

test("a second ingest after travelling does not move the pin", async () => {
  process.env.TZ = "Europe/Berlin";
  const env = envWithoutZone();
  await ingest(env);
  process.env.TZ = "Pacific/Pago_Pago";
  await ingest(env);
  assert.equal(pinnedZone(env), "Europe/Berlin");
});

test("a zone set in the config file wins over the pinned zone", async () => {
  process.env.TZ = "Europe/Berlin";
  const env = envWithoutZone();
  await ingest(env);
  writeFileSync(env.config, JSON.stringify({ hostLabel: "testhost", timezone: "Pacific/Kiritimati" }));
  assert.equal(await queryTz(env), "Pacific/Kiritimati");
  assert.equal(pinnedZone(env), "Europe/Berlin", "the pin is not rewritten by a config zone");
});

test("a fresh store with a zone in the config pins that zone, not the system one", async () => {
  process.env.TZ = "Europe/Berlin";
  const env = envWithoutZone();
  writeFileSync(env.config, JSON.stringify({ hostLabel: "testhost", timezone: "Asia/Tokyo" }));
  await ingest(env);
  assert.equal(pinnedZone(env), "Asia/Tokyo");
});

test("a store that was never pinned follows the system zone until its first ingest", async () => {
  process.env.TZ = "Europe/Berlin";
  const env = envWithoutZone();
  await ingest(env);
  const reader = openReader(env.db);
  assert.ok(reader);
  reader.close();
  // simulate a store from before the zone was pinned: no meta.timezone
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(env.db);
  db.prepare("DELETE FROM meta WHERE key = 'timezone'").run();
  db.close();
  process.env.TZ = "Pacific/Pago_Pago";
  assert.equal(await queryTz(env), "Pacific/Pago_Pago");
  assert.equal(pinnedZone(env), null, "a read never pins");
});

test("ingest --dry-run writes no meta.timezone, on a fresh path and on an unpinned store", async () => {
  process.env.TZ = "Europe/Berlin";
  const env = envWithoutZone();
  const fresh = await run(["ingest", "--dry-run", "--root", FIXTURES, ...common(env)], env);
  assert.equal(fresh.code, 0, fresh.err);
  assert.equal(pinnedZone(env), null);
  await ingest(env);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(env.db);
  db.prepare("DELETE FROM meta WHERE key = 'timezone'").run();
  db.close();
  const dry = await run(["ingest", "--dry-run", "--root", FIXTURES, ...common(env)], env);
  assert.equal(dry.code, 0, dry.err);
  assert.equal(pinnedZone(env), null);
});

test("sync's ingest stage pins the zone too", async () => {
  process.env.TZ = "Europe/Berlin";
  const env = envWithoutZone();
  const result = await run(["sync", "--root", FIXTURES, ...common(env)], env, "2026-10-09T11:00:00Z");
  assert.equal(result.code, 0, result.err);
  assert.equal(pinnedZone(env), "Europe/Berlin");
});

test("doctor shows the effective zone and where it came from", async () => {
  process.env.TZ = "Europe/Berlin";
  const env = envWithoutZone();
  const system = await run(["doctor", "--all", "--dry-run", ...common(env)], env);
  assert.match(system.out, /^time zone: Europe\/Berlin \(system\)$/m);
  await ingest(env);
  process.env.TZ = "Pacific/Pago_Pago";
  const store = await run(["doctor", "--all", "--dry-run", ...common(env)], env);
  assert.match(store.out, /^time zone: Europe\/Berlin \(store\)$/m);
  writeFileSync(env.config, JSON.stringify({ hostLabel: "testhost", timezone: "Asia/Tokyo" }));
  const config = await run(["doctor", "--all", "--dry-run", ...common(env)], env);
  assert.match(config.out, /^time zone: Asia\/Tokyo \(config\)$/m);
  const json = await run(["doctor", "--dry-run", "--json", ...common(env)], env);
  const parsed = JSON.parse(json.out) as { timezone: string; timezoneSource: string };
  assert.deepEqual([parsed.timezone, parsed.timezoneSource], ["Asia/Tokyo", "config"]);
});

test("map init (dry and real) does not read the store: an unreadable store file does not fail it", async () => {
  const { FakeMap } = await import("../sinks/fake-map.js");
  const { registryFor, runWith } = await import("../sinks/cli-helpers.js");
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  for (const extra of [["--dry-run"], []]) {
    const env = envWithoutZone();
    writeFileSync(
      env.config,
      JSON.stringify({ hostLabel: "testhost", publish: { url: "https://map.example.test/api/mcp" } }),
    );
    writeFileSync(env.db, "this is not sqlite ".repeat(300));
    const result = await runWith(
      registryFor(fake),
      ["map", "init", "--board-id", boardId, ...extra, ...common(env)],
      env,
    );
    assert.equal(result.code, 0, `${extra.join(" ")}: ${result.err}`);
  }
});
