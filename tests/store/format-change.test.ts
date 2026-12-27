import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { readFailure, refusedLately } from "../../src/store/backup.js";
import { getMeta, openStore } from "../../src/store/index.js";
import { openReader } from "../../src/store/sources.js";
import { compareSummary } from "../../src/store/summary.js";
import { oldStore } from "./old-store.js";

// The change to format 11 on stores of format 10: every column of every request comes out of the view as it went in (but for
// what format 11 no longer keeps), a step that is refused or fails changes nothing, and a run that is killed leaves the store in
// the old format or in the new one, whole.

const tempDb = (): string => join(mkdtempSync(join(tmpdir(), "meter-format-")), "m.db");

const COLUMNS = `id, message_id, request_key, ts_utc, input, output, cache_read, cache_w5m, cache_w1h, thinking, host_id, tool,
  session_id, model, agent_id, service_tier, speed, cc_version, src_file, cwd, project_root, git_remote, git_branch,
  attribution_agent, attribution_skill, attribution_mcp, effort, entrypoint`;

function format10(path: string): void {
  const db = new DatabaseSync(path);
  oldStore(db, 10);
  db.close();
}

const at = (path: string, sql: string): Record<string, unknown>[] => {
  const db = new DatabaseSync(path);
  const rows = db.prepare(sql).all();
  db.close();
  return rows.map((row) => ({ ...row }));
};

const exec = (path: string, sql: string): void => {
  const db = new DatabaseSync(path);
  db.exec(sql);
  db.close();
};

const formatOf = (path: string): unknown =>
  at(path, "SELECT value FROM meta WHERE key = 'schema_version'")[0]?.value;

test("every column of a request of format 10 is the same through the view, and the remote and the raw usage are cut down", () => {
  const path = tempDb();
  format10(path);
  const long = "b".repeat(256);
  exec(
    path,
    `INSERT INTO requests (id, host_id, ts_utc, tool, session_id, agent_id, model, input, output, cache_read, cache_w5m,
       cache_w1h, thinking, service_tier, speed, cc_version, src_file, message_id, request_key, cwd, project_root, git_remote,
       git_branch, attribution_agent, attribution_skill, attribution_mcp, effort, entrypoint, usage_raw)
     VALUES
     (7, 'remote:pc', '2026-12-01T10:14:59.999Z', 'claude_code', 's2', 'agent-a', 'mystery-9', 1, 2, 3, 4, 5, 6, 'standard',
      'fast', '2.1.0', '/logs/a.jsonl', 'm7', 'r7', '/work/alpha/sub', '/work/alpha', 'https://u:tok@example.com/o/r.git?x=1',
      'main', 'Explore', 'demo', 'map', 'high', 'cli',
      '{"input_tokens":1,"output_tokens":2,"inference_geo":"eu","service_tier":"standard"}'),
     (9, 'old-mac', '2026-12-01T10:15:00.000Z', 'claude_code', 's1', NULL, 'claude-opus-5-5', 9007199254740, 0, 0, 0, 0, 0,
      NULL, NULL, NULL, NULL, 'm9', 'r9', NULL, NULL, NULL, '${long}', NULL, NULL, NULL, NULL, NULL, '{"output_tokens":0}')`,
  );
  exec(
    path,
    `INSERT INTO resolved_folders (path, project_root, git_remote, resolved_at)
       VALUES ('/work/alpha', '/work/alpha', 'https://u:tok@example.com/o/r.git', '2026-12-01T10:00:00.000Z'),
              ('/work/beta', '/work/beta', '/Users/you/beta.git', '2026-12-01T10:00:00.000Z');
     INSERT INTO pricing (model, input, output, cache_read, cache_w5m, cache_w1h, version)
       VALUES ('claude-opus-5-5', 1, 2, 3, 4, 5, 'v1')`,
  );
  const before = at(path, `SELECT ${COLUMNS} FROM requests ORDER BY id`);
  openStore(path).close();
  assert.equal(formatOf(path), "11");
  const after = at(path, `SELECT ${COLUMNS}, usage_rest FROM requests ORDER BY id`);
  const [first, second, third] = before;
  assert.deepEqual(after, [
    { ...first, usage_rest: null },
    { ...second, git_remote: "https://example.com/o/r.git", usage_rest: '{"inference_geo":"eu"}' },
    { ...third, git_branch: null, usage_rest: null },
  ]);
  assert.deepEqual(at(path, "SELECT git_remote FROM resolved_folders ORDER BY path"), [
    { git_remote: "https://example.com/o/r.git" },
    { git_remote: null },
  ]);
  assert.deepEqual(at(path, "SELECT model, input, version, valid_from FROM pricing"), [
    { model: "claude-opus-5-5", input: 1, version: "v1", valid_from: "" },
  ]);
  assert.deepEqual(at(path, "SELECT count(*) AS n FROM texts WHERE text LIKE '%tok%'"), [{ n: 0 }]);
});

test("too little free space for the new format: nothing is changed, the reason says both sizes, and the job holds back", () => {
  const path = tempDb();
  format10(path);
  let asked = 0;
  // the copy finds room, the change of format does not
  const freeBytes = (): number => (asked++ === 0 ? 1e12 : 1000);
  const now = (): string => "2026-12-24T10:00:00.000Z";
  assert.throws(
    () => openStore(path, { freeBytes, now }),
    /^NewFormatError: the history could not be brought to the new format: needs \d+ KB free, 1 KB is\. Nothing is changed\. Put that right, then run `meter sync`$/,
  );
  assert.equal(formatOf(path), "10");
  assert.equal(readFailure(path)?.kind, "schema");
  assert.equal(refusedLately(path, "2026-12-24T10:59:00.000Z"), true);
  assert.equal(refusedLately(path, "2026-12-24T11:00:00.000Z"), false);
});

/** A trigger that spoils what the change of format has made: the last thing the step writes before its own checks. */
function spoil(path: string, statement: string): void {
  exec(
    path,
    `INSERT INTO resolved_folders (path, project_root, git_remote, resolved_at)
       VALUES ('/w', '/w', 'https://example.com/o/r.git', '2026-12-01T10:00:00.000Z');
     CREATE TRIGGER spoil AFTER UPDATE ON resolved_folders BEGIN ${statement}; END`,
  );
}

for (const [statement, reason] of [
  [
    "UPDATE request_rows SET thinking = thinking + 1",
    "the new rows add up to 1 7 0 0 0 0 1, the old ones to 1 7 0 0 0 0 0",
  ],
  ["UPDATE usage_quarters SET input = input + 1", "1 rows of the totals do not agree with their requests"],
  ["DELETE FROM usage_quarters", "1 rows of the totals do not agree with their requests"],
] as const) {
  test(`the version is written only after the checks: ${statement}, and the store stays in format 10`, () => {
    const path = tempDb();
    format10(path);
    spoil(path, statement);
    assert.throws(
      () => openStore(path),
      (error: Error) =>
        error.message.startsWith(`the history could not be brought to the new format: ${reason}.`),
    );
    assert.equal(formatOf(path), "10");
    assert.deepEqual(
      at(path, "SELECT type FROM sqlite_master WHERE name IN ('requests', 'request_rows', 'texts')"),
      [{ type: "table" }],
    );
    exec(path, "DROP TRIGGER spoil");
    openStore(path).close();
    assert.equal(formatOf(path), "11");
  });
}

test("a reader that was open and had its statement ready reads the view after the change", () => {
  const path = tempDb();
  format10(path);
  const reader = openReader(path);
  assert.ok(reader !== null);
  const statement = reader.db.prepare("SELECT session_id, input FROM requests");
  assert.deepEqual({ ...statement.get() }, { session_id: "s1", input: 7 });
  openStore(path).close();
  assert.deepEqual({ ...statement.get() }, { session_id: "s1", input: 7 });
  reader.close();
});

test("after the change the sorts of the reads are made in memory again", () => {
  const path = tempDb();
  format10(path);
  const store = openStore(path);
  assert.deepEqual({ ...store.db.prepare("PRAGMA temp_store").get() }, { temp_store: 2 });
  store.close();
});

const FULL = process.env.METER_FULL_RANDOM === "1";
const KILLS = FULL ? 30 : 6;
const ROWS = 20_000;

/** A format 10 store large enough that a kill can land inside the change. */
function largeStore(path: string): void {
  format10(path);
  exec(
    path,
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${ROWS - 1})
     INSERT INTO requests (host_id, ts_utc, tool, session_id, model, message_id, request_key, input, output, cwd, project_root,
       usage_raw)
     SELECT 'old-mac', strftime('%Y-%m-%dT%H:%M:%fZ', '2026-10-01', '+' || (i * 97) || ' seconds'), 'claude_code',
       's' || (i / 300), 'claude-opus-5-5', 'm' || i, 'r' || i, i, i % 700, '/work/p' || (i % 7), '/work/p' || (i % 7),
       '{"input_tokens":' || i || ',"output_tokens":1}' FROM n`,
  );
}

const SUMS = "SELECT count(*) AS n, sum(input) AS input, sum(output) AS output FROM requests";

/** Opens the store in another process and kills it `afterMs` after it began; null: it is left to finish. */
function openAndKill(path: string, afterMs: number | null): Promise<number> {
  const module = new URL("../../src/store/index.js", import.meta.url).href;
  const script = `const { openStore } = await import(${JSON.stringify(module)});
    process.stdout.write("open\\n");
    openStore(${JSON.stringify(path)}).close();`;
  const child = spawn(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", "--input-type=module", "-e", script],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  let began = 0;
  child.stdout.once("data", () => {
    began = performance.now();
    if (afterMs !== null) setTimeout(() => child.kill("SIGKILL"), afterMs);
  });
  return new Promise((done) => child.once("exit", () => done(performance.now() - began)));
}

test(`a change of format that is killed leaves the old format or the new one, whole (${KILLS} kills)`, async () => {
  const proto = tempDb();
  largeStore(proto);
  const wanted = at(proto, SUMS)[0];
  const whole = tempDb();
  copyFileSync(proto, whole);
  const takes = await openAndKill(whole, null);
  assert.equal(formatOf(whole), "11");
  const found = { "10": 0, "11": 0 };
  for (let run = 0; run < KILLS; run++) {
    const path = tempDb();
    copyFileSync(proto, path);
    // the last ones past the end of the first run, so that some land after the commit, in the VACUUM or after it
    await openAndKill(path, (takes * 1.15 * run) / (KILLS - 1));
    const format = String(formatOf(path)) as "10" | "11";
    found[format]++;
    assert.deepEqual(at(path, SUMS)[0], wanted, `run ${run}, format ${format}`);
    assert.deepEqual(at(path, "PRAGMA integrity_check"), [{ integrity_check: "ok" }]);
    openStore(path).close();
    assert.equal(formatOf(path), "11");
    assert.deepEqual(at(path, SUMS)[0], wanted, `run ${run}, opened again`);
    const db = new DatabaseSync(path);
    assert.equal(compareSummary(db), 0, `run ${run}`);
    db.close();
  }
  process.stdout.write(
    `# ${KILLS} kills within ${takes.toFixed(0)} ms: ${found["10"]} left format 10, ${found["11"]} left format 11\n`,
  );
  assert.ok(found["10"] > 0, "no kill landed before the change was committed");
});

test("a password in an old remote is in no page of the file, also when the requests are a small part of it", () => {
  const path = tempDb();
  format10(path);
  exec(
    path,
    `UPDATE requests SET git_remote = 'https://u:PLANTED-token@example.com/o/r.git';
     CREATE TABLE padding (text TEXT);
     INSERT INTO padding VALUES (hex(randomblob(200000)))`,
  );
  const store = openStore(path);
  assert.equal(getMeta(store, "compact_due"), null);
  store.close();
  for (const file of [path, `${path}-wal`]) {
    if (existsSync(file)) assert.equal(readFileSync(file).includes("PLANTED-token"), false, file);
  }
});
