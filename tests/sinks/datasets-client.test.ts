import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { createClient, MAX_BODY_BYTES, SinkRefusal } from "../../src/sinks/corlecti-map/client.js";
import {
  classifyRefusal,
  createDatasetsClient,
  type DatasetsClient,
  matchingReasons,
} from "../../src/sinks/corlecti-map/datasets.js";
import { FakeMap } from "./fake-map.js";

const VECTORS = "tests/fixtures/map-datasets/v1";
const BOARD = "11111111-1111-4111-8111-111111111111";
const DATASET = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-10-19T12:00:00.000Z");

interface Vector {
  id: string;
  layer: "handler" | "quota" | "body";
  tool: string;
  request: { arguments?: Record<string, unknown> };
  expect: {
    isError?: boolean;
    text?: string;
    json?: Record<string, unknown>;
    body?: unknown;
    answer?: { status: number; body: unknown } | null;
  };
}

const vectors: Vector[] = readdirSync(VECTORS)
  .filter((name) => name.endsWith(".json"))
  .sort()
  .map((name) => JSON.parse(readFileSync(`${VECTORS}/${name}`, "utf8")) as Vector);
const vector = (id: string): Vector => {
  const found = vectors.find((v) => v.id === id);
  if (found === undefined) throw new Error(`no vector ${id}`);
  return found;
};

function setup(boards: string[] = [BOARD]) {
  const fake = new FakeMap();
  const waits: number[] = [];
  const mcp = createClient({
    url: "https://map.example.test/api/mcp",
    key: fake.key,
    allowedBoards: boards,
    fetch: fake.fetch,
  });
  const client = createDatasetsClient(mcp, {
    sleep: async (ms) => {
      waits.push(ms);
    },
    random: () => 0.5,
    now: () => NOW,
  });
  return { fake, mcp, client, waits };
}

const ok = (json: Record<string, unknown>) => ({ json: { contract: "map-datasets@1", ...json } });
const upsertOk = (inserted: number, extra: Record<string, unknown> = {}) =>
  ok({ inserted, updated: 0, unchanged: 0, rejected: [], schemaVersion: "v1", attached: true, ...extra });
const BUSY = vector("upsert_rows.busy").expect.text as string;

// ---------------------------------------------------------------- the refusal table (DAMP: one literal row per vector)

interface Expected {
  reason: string;
  retry: "never" | "backoff" | "smaller" | "after";
  remaining?: number;
  until?: string;
}
const NEVER = (reason: string): Expected => ({ reason, retry: "never" });
const REFUSED = NEVER("refused");
const QUOTA: Expected = { reason: "quota", retry: "after", until: "2026-10-20T00:00:00.000Z" };

const REFUSALS: Record<string, Expected> = {
  "create_dataset.board_not_found": NEVER("not_found"),
  "create_dataset.branch_place_refused": NEVER("branch_place_refused"),
  "create_dataset.invalid_columns": REFUSED,
  "create_dataset.invalid_source": REFUSED,
  "create_dataset.invalid_title": REFUSED,
  "create_dataset.invalid_view": REFUSED,
  "create_dataset.invalid_zone": REFUSED,
  // Meter never sends parentId; a block-not-found text falls to the generic refusal
  "create_dataset.parent_not_found": REFUSED,
  "create_dataset.limit_tables": NEVER("limit_tables"),
  "create_dataset.limit_tables_detached": NEVER("limit_tables"),
  "delete_rows.forbidden_role": NEVER("forbidden_role"),
  "delete_rows.too_many_keys": REFUSED,
  "describe_dataset.foreign": NEVER("not_found"),
  "describe_dataset.not_found": NEVER("not_found"),
  "list_datasets.board_not_found": NEVER("not_found"),
  "list_datasets.malformed_board_id": REFUSED,
  "query_dataset.bad_cursor": REFUSED,
  "query_dataset.bad_measure": REFUSED,
  "query_dataset.bad_operator": REFUSED,
  "query_dataset.bad_order": REFUSED,
  "query_dataset.bad_value": REFUSED,
  "query_dataset.invalid_query": REFUSED,
  "query_dataset.unknown_table": NEVER("not_found"),
  "update_dataset.column_limit": REFUSED,
  "update_dataset.detached": REFUSED,
  "update_dataset.duplicate_column": REFUSED,
  "update_dataset.forbidden_role": NEVER("forbidden_role"),
  "update_dataset.invalid_description": REFUSED,
  "update_dataset.invalid_view": REFUSED,
  "update_dataset.invalid_view_spec": REFUSED,
  "update_dataset.two_groups": REFUSED,
  "update_dataset.unknown_column": REFUSED,
  "update_dataset.add_enum_values_forbidden_role": NEVER("forbidden_role"),
  "update_dataset.enum_values_limit": REFUSED,
  "update_dataset.invalid_enum_value": REFUSED,
  "update_dataset.not_enum": REFUSED,
  "query_dataset.too_long_list": REFUSED,
  "describe_dataset.uuid_without_board": REFUSED,
  "create_dataset.handle_held": REFUSED,
  "update_dataset.add_columns_limit": REFUSED,
  "upsert_rows.key_template_invalid": REFUSED,
  "upsert_rows.key_template_needs_idempotency_key": REFUSED,
  "upsert_rows.busy": { reason: "busy", retry: "backoff" },
  "upsert_rows.daily_batch_does_not_fit": { reason: "limit_daily_rows", retry: "smaller", remaining: 4 },
  "upsert_rows.forbidden_role": NEVER("forbidden_role"),
  "upsert_rows.foreign": NEVER("not_found"),
  "upsert_rows.limit_daily_rows": {
    reason: "limit_daily_rows",
    retry: "after",
    until: "2026-10-20T00:00:00.000Z",
  },
  "upsert_rows.limit_rows": NEVER("limit_rows"),
  "upsert_rows.not_found": NEVER("not_found"),
  "upsert_rows.perf_bound": NEVER("limit_rows"),
  "upsert_rows.rows_batch_does_not_fit": { reason: "limit_rows", retry: "smaller", remaining: 2 },
  "upsert_rows.too_many_rows": REFUSED,
  "quota.batch_does_not_fit": QUOTA,
  "quota.day_exhausted": QUOTA,
  "quota.mixed_batch_refused_whole": QUOTA,
};

/** Every vector that is not replayed, with the reason. A test asserts replayed + skipped = every file. */
const SKIPPED: Record<string, string> = {
  "update_dataset.text": "no method: the text branch of update_dataset is not exposed (YAGNI)",
  "update_dataset.add_column": "replayed by the addColumn tests at the end of this file",
  "update_dataset.rename_column": "no method: renameColumn is not exposed",
  "update_dataset.two_groups":
    "no method: a client never sends two groups; the sentence is classified directly",
  "update_dataset.duplicate_column":
    "addColumn is exposed, but the publisher only adds columns of its own spec, so this refusal is never provoked; not replayed",
  "update_dataset.unknown_column": "no method: renameColumn is not exposed",
  "update_dataset.column_limit":
    "addColumn is exposed, but the publisher adds a few trailing columns, never up to the limit; not replayed",
  "update_dataset.invalid_description": "no method: the text branch is not exposed",
  "update_dataset.detached": "no method: the text branch is not exposed",
  "update_dataset.forbidden_role":
    "the vector is an addColumn refused to a key that is not the owner's; table-publish.ts leaves the table alone on that reason, but no test replays this vector",
  "update_dataset.add_enum_values": "no method: addEnumValues is not exposed",
  "update_dataset.add_enum_values_present": "no method: addEnumValues is not exposed",
  "update_dataset.add_enum_values_forbidden_role": "no method: the vector is an addEnumValues",
  "update_dataset.enum_values_limit": "no method: addEnumValues is not exposed",
  "update_dataset.invalid_enum_value": "no method: addEnumValues is not exposed",
  "update_dataset.not_enum": "no method: addEnumValues is not exposed",
  "upsert_rows.merge": "no method: the client never sends mode (default upsert is the only mode Meter uses)",
  "upsert_rows.merge_retry": "no method: the client never sends mode merge",
  "upsert_rows.insert": "no method: the client never sends mode insert",
  "query_dataset.full_text":
    "the client never sends fullText: Meter reads its own cells, never a whole text cell",
  "query_dataset.full_text_clamped":
    "the client never sends fullText: Meter reads its own cells, never a whole text cell",
  "create_dataset.handle": "no method: the client never names a table with a handle",
  "create_dataset.handle_held": "the client never sends handle; the refusal text is classified directly",
  "describe_dataset.by_handle":
    "the client addresses a table by its uuid and its map's id, never by a handle",
  "update_dataset.add_columns":
    "no method: addColumns is not exposed (the publisher adds one column per call)",
  "update_dataset.add_columns_limit":
    "no method: addColumns is not exposed; the refusal text is classified directly",
  "upsert_rows.key_template": "no method: Meter writes its own row keys and never sends keyTemplate",
  "upsert_rows.key_template_invalid":
    "the client never sends keyTemplate; the refusal text is classified directly",
  "upsert_rows.key_template_needs_idempotency_key":
    "the client never sends keyTemplate; the refusal text is classified directly",
  "list_datasets.account": "the account-wide form (no boardId) is not exposed",
  "list_datasets.account_empty": "the account-wide form (no boardId) is not exposed",
  "body.cap_exact": "admitted: no client behaviour to pin",
  "body.batch_100": "admitted: no client behaviour to pin",
  "quota.not_enforced": "admitted: no client behaviour to pin",
  "quota.upsert_rows_alone": "pinned by the request-shape test, not by a reply",
  "upsert_rows.too_many_rows":
    "the client never sends 501 rows: it chunks (see the chunking tests); the SDK text is classified directly",
  "delete_rows.too_many_keys":
    "the client never sends 101 keys: it chunks (see the chunking tests); the SDK text is classified directly",
};

// ---------------------------------------------------------------- replay of Map's vectors

type Call = (client: DatasetsClient, a: Record<string, unknown>) => Promise<unknown>;
const CALLS: Record<string, Call> = {
  create_dataset: (c, a) => c.createTable(a as never, "key-1"),
  upsert_rows: (c, a) => c.upsertRows(a.boardId as string, a.datasetId as string, a.rows as never),
  delete_rows: (c, a) => c.deleteRows(a.boardId as string, a.datasetId as string, a.keys as string[]),
  list_datasets: (c, a) => c.listTables(a.boardId as string),
  describe_dataset: (c, a) => c.describeTable(a.boardId as string, a.datasetId as string),
  query_dataset: (c, a) => c.queryRows(a.boardId as string, a.datasetId as string, a.query as never),
  update_dataset: (c, a) => c.updateView(a.boardId as string, a.datasetId as string, a.view as never),
};
const ENVELOPE = new Set(["contract", "untrusted", "source", "tool"]);
const READERS = new Set(["list_datasets", "describe_dataset", "query_dataset"]);

const handlers = vectors.filter((v) => v.layer === "handler" && SKIPPED[v.id] === undefined);

test("vectors: every file is replayed or skipped under a named reason", () => {
  const files = vectors.map((v) => v.id);
  const replayed = files.filter((id) => SKIPPED[id] === undefined);
  assert.equal(files.length, 106);
  assert.equal(replayed.length + Object.keys(SKIPPED).length, files.length);
  for (const [id, reason] of Object.entries(SKIPPED)) {
    assert.ok(files.includes(id), `skipped ${id} is not a vector`);
    assert.ok(reason.length > 10, `${id} needs a reason`);
  }
});

for (const v of handlers.filter((x) => x.expect.isError !== true)) {
  test(`vector ${v.id}: wire arguments unchanged, every contract field decoded`, async () => {
    const { fake, client } = setup();
    fake.answer(v.tool, { json: v.expect.json });
    const args = v.request.arguments ?? {};
    const result = (await (CALLS[v.tool] as Call)(client, args)) as unknown as Record<string, unknown>;
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(fake.calls(v.tool)[0]?.args, args);
    const sent = fake.replies[0] as Record<string, unknown>;
    for (const [name, value] of Object.entries(sent)) {
      if (ENVELOPE.has(name)) continue;
      assert.deepEqual(result[name], value, `${v.id}: field ${name}`);
    }
    if (READERS.has(v.tool)) assert.equal(result.cellsTruncated, sent.cellsTruncated ?? 0);
  });
}

for (const v of handlers.filter((x) => x.expect.isError === true)) {
  test(`vector ${v.id}: refusal lands in its class`, async () => {
    const { fake, mcp, client, waits } = setup([BOARD, String(v.request.arguments?.boardId)]);
    const want = REFUSALS[v.id] as Expected;
    const attempts = want.reason === "busy" ? 5 : 1;
    for (let i = 0; i < attempts; i++) fake.answer(v.tool, { isError: true, text: v.expect.text });
    const result = (await (CALLS[v.tool] as Call)(client, v.request.arguments ?? {})) as unknown as Record<
      string,
      unknown
    >;
    assert.equal(result.ok, false);
    assert.equal(result.reason, want.reason);
    assert.equal(result.retry, want.retry);
    assert.equal(result.text, v.expect.text);
    assert.equal(result.remaining, want.remaining);
    assert.equal(result.until, want.until);
    assert.equal(fake.calls(v.tool).length, attempts);
    assert.equal(mcp.calls, attempts);
    assert.equal(waits.length, attempts - 1);
  });
}

test("vector list_datasets.malformed_board_id: the board allow-list refuses first; with the id allowed the SDK text is refused/never", async () => {
  const v = vector("list_datasets.malformed_board_id");
  const { client } = setup();
  await assert.rejects(client.listTables("my map"), SinkRefusal);
  const allowed = setup(["my map"]);
  allowed.fake.answer("list_datasets", { isError: true, text: v.expect.text });
  const result = await allowed.client.listTables("my map");
  assert.deepEqual(result, { ok: false, reason: "refused", retry: "never", text: v.expect.text });
});

for (const id of ["quota.day_exhausted", "quota.batch_does_not_fit", "quota.mixed_batch_refused_whole"]) {
  test(`vector ${id}: the per-call quota refusal waits for the reset in its text`, async () => {
    const body = vector(id).expect.body;
    const first = (Array.isArray(body) ? body[0] : body) as {
      result: { content: { text: string }[]; isError: boolean };
    };
    const text = (first.result.content[0] as { text: string }).text;
    const { fake, client, waits } = setup();
    fake.answer("describe_dataset", { isError: first.result.isError, text });
    const result = await client.describeTable(BOARD, DATASET);
    assert.deepEqual(result, {
      ok: false,
      reason: "quota",
      retry: "after",
      text,
      until: "2026-10-20T00:00:00.000Z",
    });
    assert.equal(fake.calls("describe_dataset").length, 1);
    assert.deepEqual(waits, []);
  });
}

const BODY_STATUSES: Record<string, { reason: string }> = {
  "body.batch_101": { reason: "batch_too_long" },
  "body.cap_over": { reason: "body_too_large" },
  "body.reserialised": { reason: "body_too_large" },
};
for (const [id, want] of Object.entries(BODY_STATUSES)) {
  test(`vector ${id}: HTTP ${vector(id).expect.answer?.status} is classified, smaller, one request`, async () => {
    const { answer } = vector(id).expect as { answer: { status: number; body: unknown } };
    const { fake, client } = setup();
    fake.failWith("describe_dataset", answer.status, 0, { body: answer.body });
    const result = (await client.describeTable(BOARD, DATASET)) as unknown as Record<string, unknown>;
    assert.equal(result.ok, false);
    assert.equal(result.reason, want.reason);
    assert.equal(result.retry, "smaller");
    assert.equal(fake.calls("describe_dataset").length, 1);
  });
}

test("refusal texts of skipped vectors still go through classifyRefusal", () => {
  for (const id of Object.keys(SKIPPED)) {
    const want = REFUSALS[id];
    const v = vector(id);
    if (want === undefined || v.expect.text === undefined) continue;
    const got = classifyRefusal(v.expect.text, NOW);
    assert.equal(got.reason, want.reason, id);
    assert.equal(got.retry, want.retry, id);
  }
});

// ---------------------------------------------------------------- classes

test("classifyRefusal: every refusal text of the handler and the quota vectors is claimed by exactly its own reason", () => {
  let checked = 0;
  for (const v of vectors) {
    const texts: string[] = [];
    if (v.layer === "handler" && v.expect.isError === true) texts.push(v.expect.text as string);
    if (v.layer === "quota" && v.expect.body !== undefined) {
      const list = Array.isArray(v.expect.body) ? v.expect.body : [v.expect.body];
      for (const item of list as { result: { content: { text: string }[] } }[])
        texts.push((item.result.content[0] as { text: string }).text);
    }
    for (const text of texts) {
      const want = REFUSALS[v.id] as Expected;
      assert.deepEqual(matchingReasons(text), want.reason === "refused" ? [] : [want.reason], v.id);
      const got = classifyRefusal(text, NOW);
      assert.equal(got.reason, want.reason, v.id);
      assert.equal(got.retry, want.retry, v.id);
      checked += 1;
    }
  }
  assert.ok(checked >= 40, `only ${checked} texts checked`);
});

test("classifyRefusal: the two limit sentences share an opening and differ in the discriminating words", () => {
  const free = classifyRefusal(
    "This batch does not fit: only 7 of this table's 10 rows are free. Nothing was written.",
    NOW,
  );
  const day = classifyRefusal(
    "This batch does not fit: only 7 of the day's 20 rows remain (the day is counted in UTC).",
    NOW,
  );
  assert.deepEqual([free.reason, free.retry, free.remaining], ["limit_rows", "smaller", 7]);
  assert.deepEqual([day.reason, day.retry, day.remaining], ["limit_daily_rows", "smaller", 7]);
});

test("classifyRefusal: the quota 'reached' and 'this request carries' forms both wait for the reset; unparsable gives null", () => {
  const reached = classifyRefusal(
    "Corlecti Map MCP quota reached: 100 of 100 calls today. Resets 20 Oct 00:00 UTC. The daily and weekly quotas are separate.",
    NOW,
  );
  const carries = classifyRefusal(
    "Corlecti Map MCP quota: this request carries 3 counted calls but only 2 calls remain today (98 of 100 used), so none of them ran. Resets 26 Oct 06:30 UTC.",
    NOW,
  );
  const odd = classifyRefusal(
    "Corlecti Map MCP quota reached: 100 of 100 calls today. Resets whenever.",
    NOW,
  );
  assert.equal(reached.until, "2026-10-20T00:00:00.000Z");
  assert.equal(carries.until, "2026-10-26T06:30:00.000Z");
  assert.deepEqual([odd.reason, odd.retry, odd.until], ["quota", "after", null]);
});

test("classifyRefusal: the quota reset across New Year takes the next year", () => {
  const got = classifyRefusal(
    "Corlecti Map MCP quota reached: 1 of 1. Resets 1 Jan 00:00 UTC.",
    new Date("2026-12-31T20:00:00Z"),
  );
  assert.equal(got.until, "2027-01-01T00:00:00.000Z");
});

test("classifyRefusal: the idempotency 'still running' sentence is busy/backoff, a sentence of Map's source", () => {
  const got = classifyRefusal(
    "A call with this idempotencyKey is still running. Nothing was written by this one. Wait a few seconds, then retry with the same key to get its result.",
    NOW,
  );
  assert.deepEqual([got.reason, got.retry], ["busy", "backoff"]);
});

test("classifyRefusal: an unknown sentence is refused/never with its text", () => {
  assert.deepEqual(classifyRefusal("Something new Map says.", NOW), {
    reason: "refused",
    retry: "never",
    text: "Something new Map says.",
  });
});

test("classifyRefusal: a sentence that only contains a recognised phrase is not recognised", () => {
  const got = classifyRefusal("Note: No such data table on this map. (quoted)", NOW);
  assert.equal(got.reason, "refused");
});

// ---------------------------------------------------------------- decode (Fail-Closed)

test("decode: a reply without contract map-datasets@1 is bad_reply/never", async () => {
  const { fake, client } = setup();
  fake.answer("upsert_rows", {
    json: { inserted: 1, updated: 0, unchanged: 0, rejected: [], schemaVersion: "v1", attached: true },
  });
  fake.answer("upsert_rows", { json: { contract: "map-datasets@2", inserted: 1 } });
  fake.answer("upsert_rows", { text: "not json at all" });
  for (let i = 0; i < 3; i++) {
    const result = (await client.upsertRows(BOARD, DATASET, [{ key: "a", values: {} }])) as unknown as Record<
      string,
      unknown
    >;
    assert.equal(result.ok, false);
    assert.equal(result.reason, "bad_reply");
    assert.equal(result.retry, "never");
  }
});

test("decode: a reply that lacks a field the method returns is bad_reply, an unknown extra field is ignored", async () => {
  const { fake, client } = setup();
  fake.answer("delete_rows", ok({ schemaVersion: "v1", attached: true }));
  fake.answer("delete_rows", ok({ deleted: 1, schemaVersion: "v1", attached: true, brandNew: [1] }));
  const missing = (await client.deleteRows(BOARD, DATASET, ["a"])) as unknown as Record<string, unknown>;
  assert.deepEqual([missing.ok, missing.reason, missing.retry], [false, "bad_reply", "never"]);
  const extra = (await client.deleteRows(BOARD, DATASET, ["a"])) as unknown as Record<string, unknown>;
  assert.deepEqual([extra.ok, extra.deleted], [true, 1]);
});

test("decode: a cut reader string is surfaced as cellsTruncated, never silently", async () => {
  const v = vector("query_dataset.cells_truncated");
  const { fake, client } = setup();
  fake.answer("query_dataset", { json: v.expect.json });
  const result = (await client.queryRows(BOARD, DATASET, {})) as unknown as Record<string, unknown>;
  assert.equal(result.ok, true);
  assert.ok((result.cellsTruncated as number) > 0);
});

test("queryRows: one page, the cursor travels in query.cursor and comes back", async () => {
  const v = vector("query_dataset.rows");
  const { fake, client } = setup();
  fake.answer("query_dataset", { json: v.expect.json });
  const result = (await client.queryRows(BOARD, DATASET, { limit: 2, cursor: "abc" })) as unknown as Record<
    string,
    unknown
  >;
  assert.deepEqual(fake.calls("query_dataset")[0]?.args.query, { limit: 2, cursor: "abc" });
  assert.equal(typeof result.cursor, "string");
  assert.equal(result.truncated, true);
});

test("a SinkRefusal from callTool is thrown, not turned into a result", async () => {
  const { fake, client } = setup();
  await assert.rejects(client.describeTable("99999999-9999-4999-8999-999999999999", DATASET), SinkRefusal);
  assert.equal(fake.wire.length, 0);
});

// ---------------------------------------------------------------- request shape and chunking

const row = (n: number, pad = 0) => ({ key: `k${n}`, values: { text: "x".repeat(pad) } });

test("request shape: every wire body is one JSON-RPC object and an upsert_rows never shares a request", async () => {
  const { fake, client } = setup();
  fake.answer("upsert_rows", upsertOk(1));
  fake.answer("describe_dataset", ok({ dataset: tableOf() }));
  await client.upsertRows(BOARD, DATASET, [row(1)]);
  await client.describeTable(BOARD, DATASET);
  assert.equal(fake.wire.length, 2);
  for (const call of fake.wire) {
    const body = JSON.parse(call.bodyText) as unknown;
    assert.equal(Array.isArray(body), false);
    assert.equal((body as { method: string }).method, "tools/call");
  }
  assert.equal(fake.calls("upsert_rows").length, 1);
});

function tableOf() {
  return {
    id: DATASET,
    blockId: "33333333-3333-4333-8333-333333333333",
    attached: true,
    columns: [{ id: "text", name: "Text", type: "text" }],
    timezone: "UTC",
    view: {},
    sourceLabel: null,
    rowCount: 0,
    lastWriteAt: null,
    schemaVersion: "v1",
  };
}

test("upsertRows: 600 small rows split into 500 + 100, sequential, each in a request of its own", async () => {
  const { fake, client } = setup();
  fake.answer("upsert_rows", upsertOk(500));
  fake.answer("upsert_rows", upsertOk(100, { schemaVersion: "v2" }));
  const rows = Array.from({ length: 600 }, (_, i) => row(i));
  const result = (await client.upsertRows(BOARD, DATASET, rows)) as unknown as Record<string, unknown>;
  const sent = fake.calls("upsert_rows");
  assert.deepEqual(
    sent.map((c) => (c.args.rows as unknown[]).length),
    [500, 100],
  );
  assert.deepEqual([result.ok, result.inserted, result.schemaVersion], [true, 600, "v2"]);
});

test("upsertRows: ~600 fat rows split by bytes too, every request under MAX_BODY_BYTES and 500 rows, order kept", async () => {
  const { fake, client } = setup();
  for (let i = 0; i < 6; i++) fake.answer("upsert_rows", upsertOk(1));
  const rows = Array.from({ length: 600 }, (_, i) => row(i, 700));
  await client.upsertRows(BOARD, DATASET, rows);
  const sent = fake.calls("upsert_rows");
  assert.ok(sent.length >= 2);
  for (const call of sent) {
    assert.ok(call.bodyBytes <= MAX_BODY_BYTES, `${call.bodyBytes} bytes`);
    assert.ok((call.args.rows as unknown[]).length <= 500);
  }
  const keys = sent.flatMap((c) => (c.args.rows as { key: string }[]).map((r) => r.key));
  assert.deepEqual(
    keys,
    rows.map((r) => r.key),
  );
});

test("upsertRows: rejected[].index is remapped to the caller's input order", async () => {
  const { fake, client } = setup();
  fake.answer("upsert_rows", upsertOk(1, { rejected: [{ index: 3, key: "k3", reason: "wrong_type" }] }));
  fake.answer("upsert_rows", upsertOk(1, { rejected: [{ index: 1, key: "k501", reason: "malformed" }] }));
  const rows = Array.from({ length: 600 }, (_, i) => row(i));
  const result = (await client.upsertRows(BOARD, DATASET, rows)) as { rejected: unknown[] };
  assert.deepEqual(result.rejected, [
    { index: 3, key: "k3", reason: "wrong_type" },
    { index: 501, key: "k501", reason: "malformed" },
  ]);
});

test("upsertRows: one row too big for any chunk is rejected as row_too_large without a call, not thrown", async () => {
  const { fake, client } = setup();
  fake.answer("upsert_rows", upsertOk(2, { rejected: [{ index: 2, key: "k3", reason: "wrong_type" }] }));
  const rows = [row(0), row(1, MAX_BODY_BYTES + 10), row(2), row(3)];
  const result = (await client.upsertRows(BOARD, DATASET, rows)) as {
    ok: boolean;
    inserted: number;
    rejected: unknown[];
  };
  assert.equal(fake.calls("upsert_rows").length, 1);
  assert.equal((fake.calls("upsert_rows")[0]?.args.rows as unknown[] | undefined)?.length, 3);
  assert.equal(result.ok, true);
  assert.deepEqual(result.rejected, [
    { index: 1, key: "k1", reason: "row_too_large" },
    { index: 3, key: "k3", reason: "wrong_type" },
  ]);
});

test("upsertRows: the first failed chunk stops the rest and comes back with the counts so far", async () => {
  const { fake, client } = setup();
  fake.answer("upsert_rows", upsertOk(500));
  fake.answer("upsert_rows", {
    isError: true,
    text: "This batch does not fit: only 2 of this table's 10 rows are free. Nothing was written.",
  });
  const rows = Array.from({ length: 1200 }, (_, i) => row(i));
  const result = (await client.upsertRows(BOARD, DATASET, rows)) as unknown as Record<string, unknown>;
  assert.equal(fake.calls("upsert_rows").length, 2);
  assert.deepEqual(
    [result.ok, result.reason, result.retry, result.remaining],
    [false, "limit_rows", "smaller", 2],
  );
  assert.equal((result.partial as { inserted: number }).inserted, 500);
});

test("upsertRows and deleteRows: nothing to send is a local SinkRefusal", async () => {
  const { fake, client } = setup();
  await assert.rejects(client.upsertRows(BOARD, DATASET, []), SinkRefusal);
  await assert.rejects(client.deleteRows(BOARD, DATASET, []), SinkRefusal);
  assert.equal(fake.wire.length, 0);
});

test("deleteRows: 250 keys go in calls of 100, 100 and 50 and the counts add up", async () => {
  const { fake, client } = setup();
  fake.answer("delete_rows", ok({ deleted: 100, schemaVersion: "v1", attached: true }));
  fake.answer("delete_rows", ok({ deleted: 99, schemaVersion: "v1", attached: true }));
  fake.answer("delete_rows", ok({ deleted: 50, schemaVersion: "v1", attached: false }));
  const keys = Array.from({ length: 250 }, (_, i) => `k${i}`);
  const result = (await client.deleteRows(BOARD, DATASET, keys)) as unknown as Record<string, unknown>;
  assert.deepEqual(
    fake.calls("delete_rows").map((c) => (c.args.keys as unknown[]).length),
    [100, 100, 50],
  );
  assert.deepEqual([result.ok, result.deleted, result.attached], [true, 249, false]);
});

// ---------------------------------------------------------------- idempotency key

test("createTable: an empty or a 129-character idempotency key is a local SinkRefusal, nothing is sent", async () => {
  const { fake, client } = setup();
  const spec = { boardId: BOARD, title: "T", columns: [{ id: "a", name: "A", type: "text" }] };
  await assert.rejects(client.createTable(spec, ""), SinkRefusal);
  await assert.rejects(client.createTable(spec, "k".repeat(129)), SinkRefusal);
  assert.equal(fake.wire.length, 0);
  fake.answer("create_dataset", ok({ datasetId: DATASET, blockId: "b", schemaVersion: "v1", columns: [] }));
  const result = (await client.createTable(spec, "k".repeat(128))) as unknown as Record<string, unknown>;
  assert.equal(result.ok, true);
});

test("createTable: retried after a 503 it carries the same Idempotency-Key header both times", async () => {
  const { fake, client, waits } = setup();
  fake.failWith("create_dataset", 503);
  fake.answer("create_dataset", ok({ datasetId: DATASET, blockId: "b", schemaVersion: "v1", columns: [] }));
  const spec = { boardId: BOARD, title: "T", columns: [{ id: "a", name: "A", type: "text" }] };
  const result = (await client.createTable(spec, "meter-key-1")) as unknown as Record<string, unknown>;
  assert.equal(result.ok, true);
  assert.deepEqual(
    fake.calls("create_dataset").map((c) => c.idempotencyKey),
    ["meter-key-1", "meter-key-1"],
  );
  assert.deepEqual(waits, [1000]);
});

// ---------------------------------------------------------------- the retry loop

test("retry: 503 five times stops after 5 requests with full-jitter waits, reason unavailable/backoff", async () => {
  const { fake, mcp, client, waits } = setup();
  for (let i = 0; i < 5; i++) fake.failWith("describe_dataset", 503);
  const result = (await client.describeTable(BOARD, DATASET)) as unknown as Record<string, unknown>;
  assert.deepEqual([result.ok, result.reason, result.retry], [false, "unavailable", "backoff"]);
  assert.equal(fake.calls("describe_dataset").length, 5);
  assert.equal(mcp.calls, 5);
  assert.deepEqual(waits, [1000, 2000, 4000, 8000]);
});

test("retry: 502 then 504 are retried like 503", async () => {
  const { fake, client, waits } = setup();
  fake.failWith("describe_dataset", 502);
  fake.failWith("describe_dataset", 504);
  fake.answer("describe_dataset", ok({ dataset: tableOf() }));
  const result = (await client.describeTable(BOARD, DATASET)) as unknown as Record<string, unknown>;
  assert.equal(result.ok, true);
  assert.deepEqual(waits, [1000, 2000]);
});

test("retry: a lost connection (a network error) is retried", async () => {
  const { fake, client, waits } = setup();
  fake.answer("describe_dataset", ok({ dataset: tableOf() }));
  fake.answer("describe_dataset", ok({ dataset: tableOf() }));
  fake.loseResponse("describe_dataset");
  const result = (await client.describeTable(BOARD, DATASET)) as unknown as Record<string, unknown>;
  assert.equal(result.ok, true);
  assert.equal(fake.calls("describe_dataset").length, 2);
  assert.deepEqual(waits, [1000]);
});

test("retry: a 429 with Retry-After: 3 waits 3 s plus jitter, then succeeds", async () => {
  const { fake, client, waits } = setup();
  fake.failWith("describe_dataset", 429, 0, {
    headers: { "Retry-After": "3" },
    body: { error: "slow down", code: "rate_limited", retryAfter: 3 },
  });
  fake.answer("describe_dataset", ok({ dataset: tableOf() }));
  const result = (await client.describeTable(BOARD, DATASET)) as unknown as Record<string, unknown>;
  assert.equal(result.ok, true);
  assert.deepEqual(waits, [3500]);
});

test("retry: a Retry-After over 60 s is not slept, it comes back as retry after with the time", async () => {
  const { fake, client, waits } = setup();
  fake.failWith("describe_dataset", 429, 0, { headers: { "Retry-After": "120" } });
  const result = (await client.describeTable(BOARD, DATASET)) as unknown as Record<string, unknown>;
  assert.deepEqual(
    [result.ok, result.reason, result.retry, result.until],
    [false, "rate_limited", "after", "2026-10-19T12:02:00.000Z"],
  );
  assert.deepEqual(waits, []);
  assert.equal(fake.calls("describe_dataset").length, 1);
});

test("retry: a 429 without Retry-After backs off, and five of them are rate_limited/backoff", async () => {
  const { fake, client, waits } = setup();
  for (let i = 0; i < 5; i++) fake.failWith("describe_dataset", 429);
  const result = (await client.describeTable(BOARD, DATASET)) as unknown as Record<string, unknown>;
  assert.deepEqual([result.reason, result.retry], ["rate_limited", "backoff"]);
  assert.deepEqual(waits, [1000, 2000, 4000, 8000]);
});

test("retry: busy and the idempotency 'still running' refusal are retried, then the call succeeds", async () => {
  const { fake, client, waits } = setup();
  fake.answer("upsert_rows", { isError: true, text: BUSY });
  fake.answer("upsert_rows", {
    isError: true,
    text: "A call with this idempotencyKey is still running. Nothing was written by this one.",
  });
  fake.answer("upsert_rows", upsertOk(1));
  const result = (await client.upsertRows(BOARD, DATASET, [row(1)])) as unknown as Record<string, unknown>;
  assert.equal(result.ok, true);
  assert.equal(fake.calls("upsert_rows").length, 3);
  assert.equal(waits.length, 2);
});

for (const [status, reason] of [
  [402, "plan"],
  [401, "unauthorized"],
  [413, "body_too_large"],
  [400, "batch_too_long"],
  [500, "protocol"],
  [404, "protocol"],
] as const) {
  test(`retry: HTTP ${status} sends exactly one request and is ${reason}`, async () => {
    const { fake, client, waits } = setup();
    fake.failWith("describe_dataset", status);
    const result = (await client.describeTable(BOARD, DATASET)) as unknown as Record<string, unknown>;
    assert.equal(result.ok, false);
    assert.equal(result.reason, reason);
    assert.equal(result.retry, status === 413 || status === 400 ? "smaller" : "never");
    assert.equal(fake.calls("describe_dataset").length, 1);
    assert.deepEqual(waits, []);
  });
}

test("retry: a refusal other than busy is never retried", async () => {
  const { fake, client } = setup();
  fake.answer("describe_dataset", { isError: true, text: "Something new Map says." });
  await client.describeTable(BOARD, DATASET);
  assert.equal(fake.calls("describe_dataset").length, 1);
});

test("limit_rows with 2 rows free is smaller with remaining 2 after one request", async () => {
  const { fake, client } = setup();
  fake.answer("upsert_rows", {
    isError: true,
    text: vector("upsert_rows.rows_batch_does_not_fit").expect.text,
  });
  const result = (await client.upsertRows(BOARD, DATASET, [row(1), row(2), row(3)])) as unknown as Record<
    string,
    unknown
  >;
  assert.deepEqual([result.reason, result.retry, result.remaining], ["limit_rows", "smaller", 2]);
  assert.equal(fake.calls("upsert_rows").length, 1);
});

// ---------------------------------------------------------------- refusals with a trailer

test("r1: every refusal vector keeps its class when Map appends a quota line as a second text part", async () => {
  const trailer = "410 of 500 MCP calls used today. Resets 24 Oct 00:00 UTC.";
  for (const v of handlers.filter((x) => x.expect.isError === true)) {
    const want = REFUSALS[v.id] as Expected;
    const attempts = want.reason === "busy" ? 5 : 1;
    const { fake, client } = setup([BOARD, String(v.request.arguments?.boardId)]);
    for (let i = 0; i < attempts; i++)
      fake.answer(v.tool, { isError: true, text: v.expect.text, trailers: [trailer] });
    const result = (await (CALLS[v.tool] as Call)(client, v.request.arguments ?? {})) as unknown as Record<
      string,
      unknown
    >;
    assert.equal(result.reason, want.reason, v.id);
    assert.equal(result.retry, want.retry, v.id);
    assert.equal(result.remaining, want.remaining, v.id);
    assert.equal(result.until, want.until, v.id);
  }
  for (const id of ["quota.day_exhausted", "quota.batch_does_not_fit", "quota.mixed_batch_refused_whole"]) {
    const body = vector(id).expect.body;
    const first = (Array.isArray(body) ? body[0] : body) as { result: { content: { text: string }[] } };
    const { fake, client } = setup();
    fake.answer("describe_dataset", {
      isError: true,
      text: (first.result.content[0] as { text: string }).text,
      trailers: [trailer],
    });
    const result = (await client.describeTable(BOARD, DATASET)) as unknown as Record<string, unknown>;
    assert.deepEqual([result.reason, result.until], ["quota", "2026-10-20T00:00:00.000Z"], id);
  }
});

function handshakeFetch(initialize: () => Response | Error) {
  const seen: string[] = [];
  const fetchFn = async (_input: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body)) as { method: string };
    seen.push(body.method);
    const answer = initialize();
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { seen, fetch: fetchFn as unknown as typeof fetch };
}

test("r1: a handshake that fails 503 forever costs exactly 5 requests for one describeTable", async () => {
  const shaky = handshakeFetch(() => new Response("unavailable", { status: 503 }));
  const mcp = createClient({
    url: "https://map.example.test/api/mcp",
    key: "mmap_test_fake",
    allowedBoards: [BOARD],
    fetch: shaky.fetch,
  });
  const client = createDatasetsClient(mcp, { sleep: async () => {}, random: () => 0.5, now: () => NOW });
  const result = (await client.describeTable(BOARD, DATASET)) as unknown as Record<string, unknown>;
  assert.deepEqual([result.reason, result.retry], ["unavailable", "backoff"]);
  assert.equal(shaky.seen.length, 5);
});

test("r1: a refused redirect is protocol/never after one request", async () => {
  const redirected = handshakeFetch(() => {
    const error = new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
    return error;
  });
  const mcp = createClient({
    url: "https://map.example.test/api/mcp",
    key: "mmap_test_fake",
    allowedBoards: [BOARD],
    fetch: redirected.fetch,
  });
  const client = createDatasetsClient(mcp, { sleep: async () => {}, random: () => 0.5, now: () => NOW });
  const result = (await client.describeTable(BOARD, DATASET)) as unknown as Record<string, unknown>;
  assert.deepEqual([result.reason, result.retry], ["protocol", "never"]);
  assert.equal(redirected.seen.length, 1);
});

test("r1: an idempotency key that is not printable ASCII is a local SinkRefusal, nothing reaches the wire", async () => {
  const { fake, mcp, client } = setup();
  const spec = { boardId: BOARD, title: "T", columns: [{ id: "a", name: "A", type: "text" }] };
  for (const key of ["usage-таблица", "tab\tkey", "line\nkey", "ключ", "café"]) {
    await assert.rejects(client.createTable(spec, key), SinkRefusal, key);
  }
  assert.equal(fake.wire.length, 0);
  assert.equal(mcp.calls, 0);
});

test("r1: a rejected index outside the chunk is bad_reply, not a quietly wrong input row", async () => {
  const { fake, client } = setup();
  fake.answer("upsert_rows", upsertOk(1, { rejected: [{ index: 5, reason: "wrong_type" }] }));
  const result = (await client.upsertRows(BOARD, DATASET, [row(0), row(1)])) as unknown as Record<
    string,
    unknown
  >;
  assert.deepEqual([result.ok, result.reason, result.retry], [false, "bad_reply", "never"]);
});

test("upsertRows: rejected[].column is kept, also on a row whose key is not echoed", async () => {
  const { fake, client } = setup();
  fake.answer("upsert_rows", upsertOk(0, { rejected: [{ index: 1, column: "cost", reason: "wrong_type" }] }));
  const result = (await client.upsertRows(BOARD, DATASET, [row(0), row(1)])) as { rejected: unknown[] };
  assert.deepEqual(result.rejected, [{ index: 1, column: "cost", reason: "wrong_type" }]);
});

test("upsertRows: a rejected[].column that is not a string is bad_reply", async () => {
  const { fake, client } = setup();
  fake.answer("upsert_rows", upsertOk(0, { rejected: [{ index: 0, column: 7, reason: "wrong_type" }] }));
  const result = (await client.upsertRows(BOARD, DATASET, [row(0)])) as unknown as Record<string, unknown>;
  assert.deepEqual([result.ok, result.reason, result.retry], [false, "bad_reply", "never"]);
});

test("r1: a dataset tool nobody scripted is answered loudly and not retried", async () => {
  const { fake, client } = setup();
  const result = (await client.describeTable(BOARD, DATASET)) as unknown as Record<string, unknown>;
  assert.deepEqual([result.reason, result.retry], ["protocol", "never"]);
  assert.equal(fake.calls("describe_dataset").length, 1);
});

// ---------------------------------------------------------------- addColumn

test("addColumn: decodes the recorded reply of update_dataset.add_column and sends the column as given", async () => {
  const v = vector("update_dataset.add_column");
  const { fake, client } = setup();
  fake.answer("update_dataset", { json: v.expect.json });
  const args = v.request.arguments as {
    boardId: string;
    datasetId: string;
    addColumn: Record<string, unknown>;
  };
  const result = await client.addColumn(args.boardId, args.datasetId, args.addColumn as never);
  assert.deepEqual(fake.calls("update_dataset")[0]?.args, args);
  assert.deepEqual(result, {
    ok: true,
    columns: [
      { id: "project", type: "text" },
      { id: "model", type: "text" },
      { id: "cost", type: "number" },
      { id: "day", type: "date" },
      { id: "note", type: "text" },
    ],
    schemaVersion: "6854fa57da47",
    attached: true,
  });
});

test("addColumn: a columns item that is not {id, type} strings is bad_reply", async () => {
  const { fake, client } = setup();
  fake.answer("update_dataset", {
    json: {
      contract: "map-datasets@1",
      updated: "addColumn",
      schemaVersion: "v1",
      attached: true,
      columns: [{ id: "a" }],
    },
  });
  const result = await client.addColumn(BOARD, DATASET, { id: "a", name: "A", type: "text" });
  assert.equal(result.ok, false);
  assert.equal((result as { reason: string }).reason, "bad_reply");
});
