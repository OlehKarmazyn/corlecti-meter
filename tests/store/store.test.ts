import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  describeStore,
  getMeta,
  InvalidRecordError,
  insertEvents,
  insertPrompts,
  inspectStore,
  openStore,
  setMeta,
  upsertRequests,
  upsertSession,
} from "../../src/store/index.js";
import { migrate, NotAStoreError } from "../../src/store/migrate.js";
import { lookAt, openReader, type Reader } from "../../src/store/sources.js";

function tempDb(): string {
  return join(mkdtempSync(join(tmpdir(), "meter-store-")), "m.db");
}

test("request_key NOT NULL rejects null", () => {
  const store = openStore(tempDb());
  assert.throws(
    () =>
      store.db
        .prepare(
          "INSERT INTO request_rows (host_text, ts_utc, tool_text, session_text, model_text, message_id, request_key) VALUES (1, 't', 2, 3, 4, 'msg', NULL)",
        )
        .run(),
    /NOT NULL constraint failed: request_rows\.request_key/,
  );
  store.close();
});

test("upsertRequests keeps the max per numeric field on a repeated (message_id, request_key)", () => {
  const store = openStore(tempDb());
  upsertRequests(store, [
    {
      tsUtc: "2026-10-01T10:00:00.000Z",
      tool: "claude_code",
      sessionId: "s1",
      model: "claude-opus-4-1",
      messageId: "msg_1",
      requestKey: "req_1",
      input: 100,
      output: 5,
      cacheRead: 7,
      cacheW5m: 3,
      cacheW1h: 0,
      thinking: 0,
    },
  ]);
  upsertRequests(store, [
    {
      tsUtc: "2026-10-01T10:00:00.000Z",
      tool: "claude_code",
      sessionId: "s1",
      model: "claude-opus-4-1",
      messageId: "msg_1",
      requestKey: "req_1",
      input: 90,
      output: 400,
      cacheRead: 7,
      cacheW5m: 0,
      cacheW1h: 11,
      thinking: 2,
    },
  ]);
  const rows = store.db
    .prepare("SELECT input, output, cache_read, cache_w5m, cache_w1h, thinking FROM requests")
    .all();
  assert.equal(rows.length, 1);
  assert.deepEqual(
    { ...rows[0] },
    { input: 100, output: 400, cache_read: 7, cache_w5m: 3, cache_w1h: 11, thinking: 2 },
  );
  store.close();
});

test("upsertRequests: a copy carrying agent_id replaces agent_id and attribution", () => {
  const store = openStore(tempDb());
  const base = {
    tsUtc: "2026-10-01T10:00:00.000Z",
    tool: "claude_code",
    sessionId: "s1",
    model: "claude-opus-4-1",
    messageId: "msg_1",
    requestKey: "req_1",
  };
  upsertRequests(store, [{ ...base, attributionAgent: "main" }]);
  upsertRequests(store, [
    {
      ...base,
      agentId: "agent_7",
      attributionAgent: "reviewer",
      attributionSkill: "audit",
      attributionMcp: "map",
    },
  ]);
  const row = store.db
    .prepare("SELECT agent_id, attribution_agent, attribution_skill, attribution_mcp FROM requests")
    .get();
  assert.deepEqual(
    { ...row },
    {
      agent_id: "agent_7",
      attribution_agent: "reviewer",
      attribution_skill: "audit",
      attribution_mcp: "map",
    },
  );
  store.close();
});

test("upsertRequests: a copy without agent_id never clears agent_id or attribution", () => {
  const store = openStore(tempDb());
  const base = {
    tsUtc: "2026-10-01T10:00:00.000Z",
    tool: "claude_code",
    sessionId: "s1",
    model: "claude-opus-4-1",
    messageId: "msg_1",
    requestKey: "req_1",
  };
  upsertRequests(store, [
    { ...base, agentId: "agent_7", attributionAgent: "reviewer", attributionSkill: "audit" },
  ]);
  upsertRequests(store, [{ ...base, output: 50 }]);
  const row = store.db
    .prepare("SELECT agent_id, attribution_agent, attribution_skill, output FROM requests")
    .get();
  assert.deepEqual(
    { ...row },
    {
      agent_id: "agent_7",
      attribution_agent: "reviewer",
      attribution_skill: "audit",
      output: 50,
    },
  );
  store.close();
});

test("upsertRequests stores the host_id of the store on every row", () => {
  const store = openStore(tempDb());
  upsertRequests(store, [
    {
      tsUtc: "2026-10-01T10:00:00.000Z",
      tool: "claude_code",
      sessionId: "s1",
      model: "claude-opus-4-1",
      messageId: "msg_1",
      requestKey: "req_1",
    },
  ]);
  const row = store.db.prepare("SELECT host_id FROM requests").get();
  assert.equal(row?.host_id, store.hostId);
  store.close();
});

test("insertEvents twice with the same event is one row", () => {
  const store = openStore(tempDb());
  const event = {
    type: "rate_limit_429",
    tsUtc: "2026-10-01T10:00:00.000Z",
    sessionId: "s1",
    payload: { rateLimitType: "five_hour", resetsAt: 1790000000 },
  };
  assert.equal(insertEvents(store, [event]), 1);
  assert.equal(insertEvents(store, [event]), 0);
  const count = store.db.prepare("SELECT count(*) AS n FROM events").get();
  assert.equal(count?.n, 1);
  store.close();
});

test("insertEvents keeps two events that differ only in payload", () => {
  const store = openStore(tempDb());
  insertEvents(store, [
    { type: "api_error", tsUtc: "2026-10-01T10:00:00.000Z", sessionId: "s1", payload: { status: 500 } },
    { type: "api_error", tsUtc: "2026-10-01T10:00:00.000Z", sessionId: "s1", payload: { status: 529 } },
  ]);
  const count = store.db.prepare("SELECT count(*) AS n FROM events").get();
  assert.equal(count?.n, 2);
  store.close();
});

test("insertPrompts twice with the same prompt is one row", () => {
  const store = openStore(tempDb());
  const prompt = {
    tsUtc: "2026-10-01T10:00:00.123Z",
    tool: "claude_code",
    sessionId: "s1",
    projectRoot: "/work/app",
    chars: 42,
    isSlashCommand: false,
  };
  assert.equal(insertPrompts(store, [prompt]), 1);
  assert.equal(insertPrompts(store, [prompt]), 0);
  const count = store.db.prepare("SELECT count(*) AS n FROM prompts").get();
  assert.equal(count?.n, 1);
  store.close();
});

test("upsertSession keeps the widest time range and takes the last cost-state", () => {
  const store = openStore(tempDb());
  upsertSession(store, {
    sessionId: "s1",
    tool: "claude_code",
    firstTs: "2026-10-01T10:00:00.000Z",
    lastTs: "2026-10-01T11:00:00.000Z",
    ccCostUsd: 1.5,
  });
  upsertSession(store, {
    sessionId: "s1",
    tool: "claude_code",
    firstTs: "2026-10-01T10:30:00.000Z",
    lastTs: "2026-10-01T12:00:00.000Z",
    ccCostUsd: 2.5,
  });
  upsertSession(store, { sessionId: "s1", tool: "claude_code" });
  const row = store.db.prepare("SELECT first_ts, last_ts, cc_cost_usd FROM sessions").get();
  assert.deepEqual(
    { ...row },
    {
      first_ts: "2026-10-01T10:00:00.000Z",
      last_ts: "2026-10-01T12:00:00.000Z",
      cc_cost_usd: 2.5,
    },
  );
  store.close();
});

test("setMeta writes and replaces a meta value", () => {
  const store = openStore(tempDb());
  setMeta(store, "pricing_version", "2026-10-08");
  setMeta(store, "pricing_version", "2026-10-09");
  assert.equal(getMeta(store, "pricing_version"), "2026-10-09");
  store.close();
});

test("describeStore reports version, host, wal and row counts", () => {
  const store = openStore(tempDb());
  const report = describeStore(store);
  assert.equal(report.schemaVersion, 11);
  assert.equal(report.hostId, store.hostId);
  assert.equal(report.journalMode, "wal");
  assert.equal(report.tables.requests, 0);
  assert.equal(report.tables.meta, 3);
  store.close();
});

test("inspectStore returns null for a missing file and does not create it", () => {
  const path = tempDb();
  assert.equal(inspectStore(path), null);
  assert.equal(existsSync(path), false);
});

test("inspectStore reads an existing store without changing it", () => {
  const path = tempDb();
  const store = openStore(path);
  store.close();
  const report = inspectStore(path);
  assert.equal(report?.schemaVersion, 11);
  assert.equal(report?.tables.meta, 3);
});

test("upsertRequests: a copy with agent_id that omits one attribution field keeps the stored value", () => {
  const store = openStore(tempDb());
  const base = {
    tsUtc: "2026-10-01T10:00:00.000Z",
    tool: "claude_code",
    sessionId: "s1",
    model: "claude-opus-4-1",
    messageId: "msg_1",
    requestKey: "req_1",
  };
  upsertRequests(store, [{ ...base, attributionSkill: "audit", attributionMcp: "map" }]);
  upsertRequests(store, [{ ...base, agentId: "agent_7", attributionAgent: "reviewer" }]);
  const row = store.db
    .prepare("SELECT attribution_agent, attribution_skill, attribution_mcp FROM requests")
    .get();
  assert.deepEqual(
    { ...row },
    { attribution_agent: "reviewer", attribution_skill: "audit", attribution_mcp: "map" },
  );
  store.close();
});

test("upsertRequests: an empty-string agent_id is stored as NULL and does not replace attribution", () => {
  const store = openStore(tempDb());
  const base = {
    tsUtc: "2026-10-01T10:00:00.000Z",
    tool: "claude_code",
    sessionId: "s1",
    model: "claude-opus-4-1",
    messageId: "msg_1",
    requestKey: "req_1",
  };
  upsertRequests(store, [{ ...base, agentId: "agent_7", attributionAgent: "reviewer" }]);
  upsertRequests(store, [{ ...base, agentId: "", attributionAgent: "main" }]);
  upsertRequests(store, [{ ...base, messageId: "msg_2", agentId: "" }]);
  const rows = store.db
    .prepare("SELECT message_id, agent_id, attribution_agent FROM requests ORDER BY message_id")
    .all();
  assert.deepEqual(
    rows.map((row) => ({ ...row })),
    [
      { message_id: "msg_1", agent_id: "agent_7", attribution_agent: "reviewer" },
      { message_id: "msg_2", agent_id: null, attribution_agent: null },
    ],
  );
  store.close();
});

test("concurrent first open of a fresh DB succeeds in every process", async () => {
  const storeModule = new URL("../../src/store/index.js", import.meta.url).href;
  const childSource = `
    const { openStore } = await import(process.env.STORE_MODULE);
    const dbs = JSON.parse(process.env.DBS);
    for (let round = 0; round < dbs.length; round++) {
      while (Date.now() < Number(process.env.GO) + round * 120) {}
      try {
        const store = openStore(dbs[round]);
        console.log(JSON.stringify({ round, hostId: store.hostId }));
        store.close();
      } catch (error) {
        console.log(JSON.stringify({ round, error: String(error.message) }));
      }
    }
  `;
  const dbs: string[] = [];
  for (let round = 0; round < 16; round++) dbs.push(tempDb());
  const go = Date.now() + 800;
  const outputs: Promise<string>[] = [];
  for (let child = 0; child < 8; child++) {
    const proc = spawn(
      process.execPath,
      ["--disable-warning=ExperimentalWarning", "--input-type=module", "-e", childSource],
      { env: { ...process.env, STORE_MODULE: storeModule, DBS: JSON.stringify(dbs), GO: String(go) } },
    );
    let stdout = "";
    proc.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    outputs.push(new Promise((resolve) => proc.on("close", () => resolve(stdout))));
  }
  const entries = (await Promise.all(outputs))
    .flatMap((text) => text.trim().split("\n"))
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    entries.filter((entry) => entry.error !== undefined),
    [],
  );
  for (let round = 0; round < dbs.length; round++) {
    const hostIds = new Set(entries.filter((entry) => entry.round === round).map((entry) => entry.hostId));
    assert.equal(hostIds.size, 1, `round ${round}: one host_id per DB`);
  }
});

const copyBase = {
  tool: "claude_code",
  sessionId: "s1",
  model: "claude-opus-4-1",
  messageId: "msg_1",
  requestKey: "req_1",
};

test("upsertRequests: main and agent copies give the same row in both read orders", () => {
  const main = { ...copyBase, tsUtc: "2026-10-01T10:00:00.000Z", attributionSkill: "audit" };
  const agent = {
    ...copyBase,
    tsUtc: "2026-10-01T10:00:00.000Z",
    agentId: "agent_7",
    attributionAgent: "reviewer",
  };
  const columns = "SELECT agent_id, attribution_agent, attribution_skill, attribution_mcp FROM requests";
  const first = openStore(tempDb());
  upsertRequests(first, [main]);
  upsertRequests(first, [agent]);
  const second = openStore(tempDb());
  upsertRequests(second, [agent]);
  upsertRequests(second, [main]);
  const expected = {
    agent_id: "agent_7",
    attribution_agent: "reviewer",
    attribution_skill: "audit",
    attribution_mcp: null,
  };
  assert.deepEqual({ ...first.db.prepare(columns).get() }, expected);
  assert.deepEqual({ ...second.db.prepare(columns).get() }, expected);
  first.close();
  second.close();
});

test("upsertRequests: ts_utc is the earliest of the copies in both orders", () => {
  const late = { ...copyBase, tsUtc: "2026-10-02T00:00:00.100Z" };
  const early = { ...copyBase, tsUtc: "2026-10-01T23:59:59.900Z" };
  const first = openStore(tempDb());
  upsertRequests(first, [late]);
  upsertRequests(first, [early]);
  const second = openStore(tempDb());
  upsertRequests(second, [early]);
  upsertRequests(second, [late]);
  assert.equal(first.db.prepare("SELECT ts_utc FROM requests").get()?.ts_utc, "2026-10-01T23:59:59.900Z");
  assert.equal(second.db.prepare("SELECT ts_utc FROM requests").get()?.ts_utc, "2026-10-01T23:59:59.900Z");
  first.close();
  second.close();
});

test("upsertRequests: usage_rest and src_file follow the copy with the greatest output, in both orders", () => {
  const placeholder = {
    ...copyBase,
    tsUtc: "2026-10-01T10:00:00.000Z",
    output: 3,
    usageRest: '{"inference_geo":"eu"}',
    srcFile: "a.jsonl",
  };
  const final = {
    ...copyBase,
    tsUtc: "2026-10-01T10:00:01.000Z",
    output: 900,
    usageRest: '{"inference_geo":"us"}',
    srcFile: "b.jsonl",
  };
  const first = openStore(tempDb());
  upsertRequests(first, [placeholder]);
  upsertRequests(first, [final]);
  const second = openStore(tempDb());
  upsertRequests(second, [final]);
  upsertRequests(second, [placeholder]);
  const columns = "SELECT output, usage_rest, src_file FROM requests";
  const expected = { output: 900, usage_rest: '{"inference_geo":"us"}', src_file: "b.jsonl" };
  assert.deepEqual({ ...first.db.prepare(columns).get() }, expected);
  assert.deepEqual({ ...second.db.prepare(columns).get() }, expected);
  first.close();
  second.close();
});

test("upsertRequests rejects a ts_utc that is not ISO-8601 UTC with milliseconds and Z, keeping no row of the batch", () => {
  const store = openStore(tempDb());
  const ok = { ...copyBase, messageId: "ok", tsUtc: "2026-10-01T10:00:00.000Z" };
  for (const tsUtc of [
    "1759312800000",
    "2026-10-01 12:00:00",
    "2026-10-01T10:00:00Z",
    "2026-10-01T10:00:00.000+02:00",
    "",
  ]) {
    assert.throws(
      () => upsertRequests(store, [ok, { ...copyBase, messageId: "bad", tsUtc }]),
      (error: unknown) => error instanceof InvalidRecordError && error.index === 1,
      tsUtc,
    );
  }
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM requests").get()?.n, 0);
  store.close();
});

test("upsertRequests rejects an empty request_key and an empty message_id", () => {
  const store = openStore(tempDb());
  const tsUtc = "2026-10-01T10:00:00.000Z";
  assert.throws(
    () => upsertRequests(store, [{ ...copyBase, tsUtc, requestKey: "" }]),
    (error: unknown) => error instanceof InvalidRecordError && error.index === 0,
  );
  assert.throws(
    () => upsertRequests(store, [{ ...copyBase, tsUtc, messageId: "" }]),
    (error: unknown) => error instanceof InvalidRecordError && error.index === 0,
  );
  store.close();
});

test("insertEvents and insertPrompts reject a malformed timestamp", () => {
  const store = openStore(tempDb());
  assert.throws(
    () => insertEvents(store, [{ type: "api_error", tsUtc: "yesterday", payload: {} }]),
    InvalidRecordError,
  );
  assert.throws(
    () =>
      insertPrompts(store, [{ tsUtc: "2026-10-01", tool: "claude_code", chars: 1, isSlashCommand: false }]),
    InvalidRecordError,
  );
  store.close();
});

test("openStore refuses a foreign SQLite file and leaves it untouched", () => {
  const path = tempDb();
  const foreign = new DatabaseSync(path);
  foreign.exec("CREATE TABLE notes (x)");
  foreign.close();
  assert.throws(() => openStore(path), NotAStoreError);
  const check = new DatabaseSync(path);
  assert.deepEqual(
    check
      .prepare("SELECT name FROM sqlite_master")
      .all()
      .map((row) => row.name),
    ["notes"],
  );
  assert.equal(check.prepare("PRAGMA journal_mode").get()?.journal_mode, "delete");
  check.close();
});

test("migrate refuses a foreign database that has tables but no meta", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE notes (x)");
  assert.throws(() => migrate(db), NotAStoreError);
});

test("openReader and a look refuse every write, with the store closed or open", () => {
  const path = tempDb();
  openStore(path).close();
  const refuse = (): void => {
    const write = (reader: Reader | null): void => {
      assert.ok(reader);
      assert.throws(() => reader.db.exec("UPDATE meta SET value = 'x'"), /readonly database/);
    };
    lookAt(path, write);
    const reader = openReader(path);
    write(reader);
    reader?.close();
  };
  refuse();
  const live = openStore(path);
  refuse();
  live.close();
});

/** A whole run that writes `count` requests into the store and closes it, so that every page is in the one file again. */
function writeRun(path: string, name: string, count: number): void {
  const store = openStore(path);
  upsertRequests(
    store,
    Array.from({ length: count }, (_, i) => ({
      tsUtc: "2026-12-22T10:00:00.000Z",
      tool: "claude_code",
      sessionId: "s1",
      model: "claude-opus-5-5",
      messageId: `${name}-${i}`,
      requestKey: `${name}-${i}`,
    })),
  );
  store.close();
}

test("a look that a whole run overtakes looks again and reads the store as the run left it", () => {
  const path = tempDb();
  writeRun(path, "before", 50);
  let looks = 0;
  const count = lookAt(path, (reader) => {
    looks++;
    // the look has read the first pages by now; the run makes the file many pages longer than it knows
    if (looks === 1) writeRun(path, "after", 2000);
    return Number(reader?.db.prepare("SELECT count(*) AS n FROM requests WHERE message_id <> ''").get()?.n);
  });
  assert.equal(looks, 2);
  assert.equal(count, 2050);
});

test("a sort never goes to a temp file: both ways to open the store keep temporary data in memory", () => {
  const path = tempDb();
  const store = openStore(path);
  assert.equal(store.db.prepare("PRAGMA temp_store").get()?.temp_store, 2); // 2 = MEMORY
  store.close();
  const reader = openReader(path);
  assert.ok(reader !== null);
  assert.equal(reader.db.prepare("PRAGMA temp_store").get()?.temp_store, 2);
  reader.close();
});
