import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createClient, MAX_BODY_BYTES, McpError, SinkRefusal } from "../../src/sinks/corlecti-map/client.js";
import {
  chunkUpdates,
  createMapSink,
  parseOutline,
  sinkIdFor,
} from "../../src/sinks/corlecti-map/publish.js";
import type { SinkPeriod, SyncRow, SyncState } from "../../src/sinks/types.js";
import { FakeMap } from "./fake-map.js";
import { day, period, row } from "./fixtures.js";

const URL_OK = "https://map.example.test/api/mcp";

function memoryState(): SyncState & { rows: Map<string, SyncRow> } {
  const rows = new Map<string, SyncRow>();
  return {
    rows,
    get: (key) => rows.get(key) ?? null,
    put: (key, value) => {
      rows.set(key, { ...value });
    },
    drop: (key) => {
      rows.delete(key);
    },
  };
}

function setup(
  options: { projects?: "all" | string[]; fake?: FakeMap; state?: ReturnType<typeof memoryState> } = {},
) {
  const fake = options.fake ?? new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const client = createClient({ url: URL_OK, key: fake.key, allowedBoards: [boardId], fetch: fake.fetch });
  const state = options.state ?? memoryState();
  const sink = createMapSink({
    client,
    boardId,
    state,
    projects: options.projects ?? "all",
  });
  return { fake, boardId, client, state, sink };
}

const today = (over = {}): SinkPeriod => ({
  key: "today",
  object: period({ kind: "today", period: "2026-10-09", ...over }),
});
/** A Today whose figures differ from `today()`: the headline reads the totals, not the rows. */
const busyToday = (): SinkPeriod => today({ totals: { ...period().totals, requests: 99 } });
const last7: SinkPeriod = { key: "last7", object: period({ kind: "last7", period: "2026-10-03" }) };
const last30: SinkPeriod = { key: "last30", object: period({ kind: "last30", period: "2026-09-10" }) };
const WINDOW = (): SinkPeriod[] => [today(), last7, last30];
const real = { dryRun: false, force: false };

test("sink id carries the board id", () => {
  assert.equal(sinkIdFor("abc"), "corlecti-map:abc");
});

test("init on an empty board creates the nine text blocks, one apply_map each with an Idempotency-Key", async () => {
  const { fake, boardId, sink } = setup();
  const report = await sink.init(real);
  assert.deepEqual(
    report.writes.map((w) => `${w.action} ${w.title}`),
    [
      "create AI Usage — Corlecti Meter",
      "create Summary",
      "create Usage",
      "create Activity",
      "create Today",
      "create Last 7 days",
      "create Last 30 days",
      "create How agents read this map",
      "create Pricing & basis",
    ],
  );
  assert.equal(fake.titles(boardId).length, 9);
  const creates = fake.calls("apply_map");
  assert.equal(creates.length, 9);
  assert.equal(creates[0]?.idempotencyKey, createHash("sha256").update(`${boardId}root`).digest("hex"));
  for (const call of creates) assert.ok(call.idempotencyKey);
  const root = fake.find(boardId, "AI Usage — Corlecti Meter");
  const summary = fake.find(boardId, "Summary");
  assert.equal(summary?.parentId, root?.id);
  for (const title of [
    "Today",
    "Last 7 days",
    "Last 30 days",
    "How agents read this map",
    "Pricing & basis",
  ]) {
    assert.equal(fake.find(boardId, title)?.parentId, summary?.id, title);
  }
});

test("init twice: the second run finds every block by title and writes nothing", async () => {
  const { fake, sink } = setup();
  await sink.init(real);
  const before = fake.calls("apply_map").length;
  const report = await sink.init(real);
  assert.equal(report.writes.length, 0);
  assert.equal(fake.calls("apply_map").length, before);
});

test("init on a half-built board creates only what is missing", async () => {
  const { fake, boardId, sink } = setup();
  await sink.init(real);
  fake.removeBlock(boardId, fake.find(boardId, "Last 7 days")?.id ?? "");
  fake.removeBlock(boardId, fake.find(boardId, "Pricing & basis")?.id ?? "");
  const report = await sink.init(real);
  assert.deepEqual(
    report.writes.map((w) => w.title),
    ["Last 7 days", "Pricing & basis"],
  );
  assert.equal(fake.titles(boardId).filter((t) => t === "Summary").length, 1);
});

test("init refuses a board that holds other blocks but no meter root, and writes nothing", async () => {
  const { fake, boardId, sink } = setup();
  fake.boards
    .get(boardId)
    ?.blocks.push({ id: "foreign-1", title: "My notes", metaDescription: "", content: "", parentId: null });
  await assert.rejects(sink.init(real), /not a meter map|no meter/);
  assert.equal(fake.calls("apply_map").length, 0);
});

test("publish refuses an empty or foreign board before any write", async () => {
  const { fake, sink } = setup();
  await assert.rejects(sink.publish(WINDOW(), real), /map init/);
  assert.equal(fake.calls("apply_map").length, 0);
  assert.equal(fake.calls("update_blocks").length, 0);
});

test("first publish adopts the skeleton by title: the Today placeholder is retitled, nothing is created", async () => {
  const { fake, boardId, sink } = setup();
  await sink.init(real);
  const report = await sink.publish(WINDOW(), real);
  assert.ok(report.writes.every((w) => w.action === "update"));
  assert.equal(
    report.writes.length,
    8,
    "the seven and Usage; the Activity placeholder waits for an Activity record",
  );
  assert.deepEqual(
    fake.titles(boardId).sort(),
    [
      "AI Usage — Corlecti Meter",
      "Summary",
      "Usage",
      "Activity",
      "Today · 2026-10-09",
      "Last 7 days",
      "Last 30 days",
      "How agents read this map",
      "Pricing & basis",
    ].sort(),
  );
  assert.equal(fake.find(boardId, "Today · 2026-10-09")?.parentId, fake.find(boardId, "Summary")?.id);
  assert.match(fake.find(boardId, "Last 30 days")?.metaDescription ?? "", /^≈ \$5\.00 API/);
});

test("unchanged data twice: the second run writes nothing and sends no write call", async () => {
  const { fake, sink } = setup();
  await sink.init(real);
  await sink.publish(WINDOW(), real);
  const applies = fake.calls("apply_map").length;
  const updates = fake.calls("update_blocks").length;
  const report = await sink.publish(WINDOW(), real);
  assert.equal(report.writes.length, 0);
  assert.equal(report.unchanged, 8);
  assert.equal(fake.calls("apply_map").length, applies);
  assert.equal(fake.calls("update_blocks").length, updates);
});

test("only generated_at changing is not a change", async () => {
  const { fake, sink } = setup();
  await sink.init(real);
  await sink.publish(WINDOW(), real);
  const updates = fake.calls("update_blocks").length;
  const later = WINDOW().map(
    (p) => ({ ...p, object: { ...p.object, generated_at: "2026-10-09T13:00:00.000Z" } }) as SinkPeriod,
  );
  const report = await sink.publish(later, real);
  assert.equal(report.writes.length, 0);
  assert.equal(fake.calls("update_blocks").length, updates);
});

test("a changed Today is one update_blocks call with one item", async () => {
  const { fake, sink } = setup();
  await sink.init(real);
  await sink.publish(WINDOW(), real);
  const before = fake.calls("update_blocks").length;
  const changed = WINDOW().map((p) => (p.key === "today" ? busyToday() : p));
  const report = await sink.publish(changed, real);
  assert.deepEqual(
    report.writes.map((w) => `${w.action} ${w.title}`),
    ["update Today · 2026-10-09"],
  );
  const updates = fake.calls("update_blocks");
  assert.equal(updates.length, before + 1);
  const items = (updates[updates.length - 1]?.args.items ?? []) as unknown[];
  assert.equal(items.length, 1);
  assert.equal(
    updates[updates.length - 1]?.idempotencyKey,
    null,
    "update_blocks never carries an Idempotency-Key",
  );
});

test("a lost apply_map response, then a retry: exactly one block of that title", async () => {
  const { fake, boardId, sink } = setup();
  await sink.init(real);
  fake.removeBlock(boardId, fake.find(boardId, "Last 7 days")?.id ?? "");
  fake.removeBlock(boardId, fake.find(boardId, "Last 30 days")?.id ?? "");
  fake.loseResponse("apply_map"); // the first create of the run takes effect but its answer is lost
  await assert.rejects(sink.publish(WINDOW(), real), McpError);
  const applies = fake.calls("apply_map").length;
  assert.equal(applies, 10, "9 skeleton + the one lost create; never re-sent in the client");
  await sink.publish(WINDOW(), real);
  for (const title of ["Today · 2026-10-09", "Last 7 days", "Last 30 days"]) {
    assert.equal(fake.titles(boardId).filter((t) => t === title).length, 1, title);
  }
});

test("a lost response with a server that honours Idempotency-Key still ends with one block", async () => {
  const fake = new FakeMap();
  fake.honourIdempotency = true;
  const { boardId, sink } = setup({ fake });
  // a board with the root and Summary only, so every create of the run has a key of its own
  const board = fake.boards.get(boardId);
  assert.ok(board);
  board.blocks.push(
    { id: "r", title: "AI Usage — Corlecti Meter", metaDescription: "", content: "", parentId: null },
    { id: "s", title: "Summary", metaDescription: "", content: "", parentId: "r" },
  );
  fake.loseResponse("apply_map");
  await assert.rejects(sink.publish(WINDOW(), real), McpError);
  await sink.publish(WINDOW(), real);
  for (const title of ["Today · 2026-10-09", "Last 7 days", "Last 30 days", "Pricing & basis"]) {
    assert.equal(fake.titles(boardId).filter((t) => t === title).length, 1, title);
  }
});

test("an update that reports the block missing drops the row and recreates it once", async () => {
  const { fake, boardId, sink, state } = setup();
  await sink.init(real);
  await sink.publish(WINDOW(), real);
  const todayId = fake.find(boardId, "Today · 2026-10-09")?.id ?? "";
  fake.vanishAfterNextOutline(todayId);
  const changed = WINDOW().map((p) => (p.key === "today" ? busyToday() : p));
  const applies = fake.calls("apply_map").length;
  const updates = fake.calls("update_blocks").length;
  await sink.publish(changed, real);
  assert.equal(fake.calls("update_blocks").length, updates + 1, "one update attempt");
  assert.equal(fake.calls("apply_map").length, applies + 1, "one recreate");
  assert.equal(fake.titles(boardId).filter((t) => t === "Today · 2026-10-09").length, 1);
  assert.notEqual(state.rows.get("today")?.remoteId, todayId);
});

test("an HTTP 404 on update_blocks for a block that is gone drops the row, recreates it once and leaves no duplicate", async () => {
  const { fake, boardId, sink, state } = setup();
  await sink.init(real);
  await sink.publish(WINDOW(), real);
  const todayId = fake.find(boardId, "Today · 2026-10-09")?.id ?? "";
  fake.vanishAfterNextOutline(todayId);
  fake.failWith("update_blocks", 404);
  const changed = WINDOW().map((p) => (p.key === "today" ? busyToday() : p));
  const applies = fake.calls("apply_map").length;
  const updates = fake.calls("update_blocks").length;
  const report = await sink.publish(changed, real);
  assert.equal(fake.calls("update_blocks").length, updates + 1, "one update attempt, answered 404");
  assert.equal(fake.calls("apply_map").length, applies + 1, "one recreate");
  assert.equal(fake.titles(boardId).filter((t) => t === "Today · 2026-10-09").length, 1);
  assert.notEqual(state.rows.get("today")?.remoteId, todayId);
  assert.equal(state.rows.get("today")?.remoteId, fake.find(boardId, "Today · 2026-10-09")?.id);
  assert.deepEqual(
    report.writes.map((w) => `${w.action} ${w.title}`),
    ["create Today · 2026-10-09"],
  );
});

test("a block that stays missing after the recreate pass fails instead of looping", async () => {
  const { fake, boardId, sink } = setup();
  await sink.init(real);
  await sink.publish(WINDOW(), real);
  fake.alwaysReportMissing(fake.find(boardId, "Today · 2026-10-09")?.id ?? "");
  const changed = WINDOW().map((p) => (p.key === "today" ? busyToday() : p));
  const updates = fake.calls("update_blocks").length;
  const outlineReads = (): number =>
    fake.calls("get_board").filter((c) => c.args.detail === "outline").length;
  const outlines = outlineReads();
  await assert.rejects(sink.publish(changed, real), /missing/);
  assert.equal(fake.calls("update_blocks").length, updates + 2);
  assert.equal(outlineReads(), outlines + 2);
});

test("a block deleted by a human is recreated; its title is found again, never duplicated", async () => {
  const { fake, boardId, sink } = setup();
  await sink.init(real);
  await sink.publish(WINDOW(), real);
  fake.removeBlock(boardId, fake.find(boardId, "Last 7 days")?.id ?? "");
  const report = await sink.publish(WINDOW(), real);
  assert.deepEqual(
    report.writes.map((w) => `${w.action} ${w.title}`),
    ["create Last 7 days"],
  );
  assert.equal(fake.titles(boardId).filter((t) => t === "Last 7 days").length, 1);
});

test("lost sync state: the blocks are adopted by title, with no second copy", async () => {
  const { fake, boardId, sink, state } = setup();
  await sink.init(real);
  await sink.publish(WINDOW(), real);
  state.rows.clear();
  const report = await sink.publish(WINDOW(), real);
  assert.ok(report.writes.every((w) => w.action === "update"));
  assert.equal(fake.calls("apply_map").length, 9);
  assert.equal(fake.titles(boardId).filter((t) => t === "Last 7 days").length, 1);
});

test("Today after midnight: yesterday's block is adopted by its prefix and retitled, not duplicated", async () => {
  const { fake, boardId, sink, state } = setup();
  await sink.init(real);
  await sink.publish(WINDOW(), real);
  state.rows.clear();
  const tomorrow = WINDOW().map((p) => (p.key === "today" ? today({ period: "2026-10-10" }) : p));
  await sink.publish(tomorrow, real);
  assert.equal(fake.titles(boardId).filter((t) => t.startsWith("Today · ")).length, 1);
  assert.ok(fake.find(boardId, "Today · 2026-10-10"));
});

test("every request names the configured board and no other", async () => {
  const { fake, boardId, sink } = setup();
  await sink.init(real);
  await sink.publish(WINDOW(), real);
  assert.deepEqual([...fake.boardIdsOnWire()], [boardId]);
});

test("dry run sends no write, changes no state, and plans exactly what the real run then does", async () => {
  const { fake, sink, state } = setup();
  await sink.init(real);
  const writesBefore = fake.calls("apply_map").length + fake.calls("update_blocks").length;
  const plan = await sink.publish(WINDOW(), { dryRun: true, force: false });
  assert.equal(fake.calls("apply_map").length + fake.calls("update_blocks").length, writesBefore);
  assert.equal(state.rows.size, 0);
  const done = await sink.publish(WINDOW(), real);
  assert.deepEqual(plan.writes, done.writes);
  assert.ok(plan.writes.length > 0);
});

test("dry run of init on a board with nothing plans nine creates and sends no write", async () => {
  const { fake, sink } = setup();
  const plan = await sink.init({ dryRun: true });
  assert.equal(plan.writes.length, 9);
  assert.equal(fake.calls("apply_map").length, 0);
});

test("force rewrites every block even when no hash changed", async () => {
  const { fake, sink } = setup();
  await sink.init(real);
  await sink.publish(WINDOW(), real);
  const report = await sink.publish(WINDOW(), { dryRun: false, force: true });
  assert.equal(report.writes.length, 8);
  assert.ok(report.writes.every((w) => w.action === "update"));
  assert.ok(fake.calls("update_blocks").length >= 2);
});

/** A headline whose text is over the block body: a scripted `cost_basis` as long as no real basis is (no project-name fixture). */
const oversized = (key: "today" | "last7" | "last30"): SinkPeriod => ({
  key,
  object: period({
    kind: key,
    period: key === "today" ? "2026-10-09" : "2026-10-03",
    totals: { ...period().totals, cost_basis: "x".repeat(70_000) as never },
  }),
});
const withBig = (big: SinkPeriod): SinkPeriod[] => WINDOW().map((p) => (p.key === big.key ? big : p));

test("a block over the 64 KB block body is refused alone: every other block is written, no hash is stored for it, a rerun retries it", async () => {
  const { fake, boardId, sink, state } = setup();
  await sink.init(real);
  const report = await sink.publish(withBig(oversized("last7")), real);
  assert.deepEqual(
    report.refused.map((r) => r.title),
    ["Last 7 days"],
  );
  assert.equal(report.refused[0]?.cause, "size");
  assert.match(report.refused[0]?.reason ?? "", /64 KB/);
  assert.ok(
    !(fake.find(boardId, "Last 7 days")?.content ?? "").includes("xxxx"),
    "the big block was never sent: the placeholder is still there",
  );
  for (const title of ["Today · 2026-10-09", "Last 30 days", "Pricing & basis"]) {
    assert.ok(fake.find(boardId, title), `${title} is written`);
  }
  assert.equal(state.rows.get("last7"), undefined, "no hash for the refused block");
  assert.ok(state.rows.get("last30"));
  const again = await sink.publish(withBig(oversized("last7")), real);
  assert.deepEqual(
    again.refused.map((r) => r.title),
    ["Last 7 days"],
    "retried, and refused again while it is still big",
  );
  assert.equal(again.writes.length, 0);
  const fixed = await sink.publish(WINDOW(), real);
  assert.deepEqual(fixed.refused, []);
  assert.deepEqual(
    fixed.writes.map((w) => `${w.action} ${w.title}`),
    ["update Last 7 days"],
  );
});

test("a second publish after a layout change rewrites the old text once and then writes nothing", async () => {
  const { fake, boardId, sink, state } = setup();
  await sink.init(real);
  await sink.publish(WINDOW(), real);
  // the board as the previous layout left it: a JSON fence in the headline and a hash of another version
  const block = fake.find(boardId, "Last 7 days");
  assert.ok(block);
  block.content = `${block.content}\n\`\`\`json\n{"schema":"corlecti-meter/period@1"}\n\`\`\`\n`;
  for (const [key, written] of state.rows) state.rows.set(key, { ...written, payloadHash: "layout-3-hash" });
  const first = await sink.publish(WINDOW(), real);
  assert.equal(first.writes.length, 8);
  assert.doesNotMatch(fake.find(boardId, "Last 7 days")?.content ?? "", /```/);
  const updates = fake.calls("update_blocks").length;
  const again = await sink.publish(WINDOW(), real);
  assert.equal(again.writes.length, 0);
  assert.equal(fake.calls("update_blocks").length, updates);
});

test("a refused big block does not stop the update phase: a changed Today is still rewritten", async () => {
  const { fake, boardId, sink } = setup();
  await sink.init(real);
  await sink.publish(WINDOW(), real);
  const changed = withBig(oversized("last30")).map((p) => (p.key === "today" ? busyToday() : p));
  const report = await sink.publish(changed, real);
  assert.deepEqual(
    report.refused.map((r) => r.title),
    ["Last 30 days"],
  );
  assert.deepEqual(
    report.writes.map((w) => `${w.action} ${w.title}`),
    ["update Today · 2026-10-09"],
  );
  assert.ok(!(fake.find(boardId, "Last 30 days")?.content ?? "").includes("xxxx"), "remote block untouched");
});

test("a dry run names the refused block exactly as the real run does", async () => {
  const { fake, sink } = setup();
  await sink.init(real);
  const plan = await sink.publish(withBig(oversized("last30")), { dryRun: true, force: false });
  assert.deepEqual(
    plan.refused.map((r) => r.title),
    ["Last 30 days"],
  );
  assert.equal(fake.calls("update_blocks").length, 0);
  const done = await sink.publish(withBig(oversized("last30")), real);
  assert.deepEqual(plan.refused, done.refused);
  assert.deepEqual(plan.writes, done.writes);
});

test("chunkUpdates splits by 100 items and by body size", () => {
  const small = Array.from({ length: 250 }, (_, i) => ({
    id: `b${i}`,
    patch: { title: "t", metaDescription: "m", content: "c" },
  }));
  assert.deepEqual(
    chunkUpdates(small).map((c) => c.length),
    [100, 100, 50],
  );
  const big = Array.from({ length: 5 }, (_, i) => ({
    id: `b${i}`,
    patch: { title: "t", metaDescription: "m", content: "x".repeat(70_000) },
  }));
  const chunks = chunkUpdates(big);
  assert.deepEqual(
    chunks.map((c) => c.length),
    [2, 2, 1],
  );
  const huge = [
    { id: "b", patch: { title: "t", metaDescription: "m", content: "x".repeat(MAX_BODY_BYTES) } },
  ];
  assert.throws(() => chunkUpdates(huge), SinkRefusal);
});

test("parseOutline reads the nested tree the live server returns; every other shape fails closed", () => {
  const tree = {
    board: { id: "b", name: "n" },
    tree: [{ id: "1", title: "Root", children: [{ id: "2", title: "Kid" }] }],
    crossRefs: [],
  };
  assert.deepEqual(parseOutline(tree), [
    { id: "1", title: "Root", parentId: null },
    { id: "2", title: "Kid", parentId: "1" },
  ]);
  assert.deepEqual(parseOutline({ tree: [] }), []);
  assert.throws(() => parseOutline({ nodes: [{ id: "1", title: "A" }] }), /outline/);
  assert.throws(() => parseOutline({ blocks: [{ id: "1", title: "A" }] }), /outline/);
  assert.throws(() => parseOutline({ roots: [{ id: "1", title: "A" }] }), /outline/);
  assert.throws(() => parseOutline([{ id: "1", title: "A" }]), /outline/);
  assert.throws(() => parseOutline({ unexpected: true }), /outline/);
  assert.throws(() => parseOutline("text"), /outline/);
});

test("a flat outline reply (no nesting) is refused before any write", async () => {
  const fake = new FakeMap();
  const boardId = fake.addBoard("AI Usage · test");
  const flatten: typeof fake.fetch = async (input, init) => {
    const response = await fake.fetch(input, init);
    if (!String(init?.body).includes('"get_board"') || String(init?.body).includes('"blockIds"'))
      return response;
    const frame = JSON.parse((await response.text()).split("data: ")[1] ?? "{}") as {
      id: number;
      result: { content: { text: string }[] };
    };
    const outline = JSON.parse(frame.result.content[0]?.text ?? "{}") as {
      tree: { id: string; title: string }[];
    };
    const flat = JSON.stringify({ nodes: outline.tree.map((n) => ({ id: n.id, title: n.title })) });
    const message = { jsonrpc: "2.0", id: frame.id, result: { content: [{ type: "text", text: flat }] } };
    return new Response(`event: message\ndata: ${JSON.stringify(message)}\n\n`, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  };
  const client = createClient({ url: URL_OK, key: fake.key, allowedBoards: [boardId], fetch: flatten });
  const sink = createMapSink({ client, boardId, state: memoryState(), projects: "all" });
  await assert.rejects(sink.init(real), /outline/);
  await assert.rejects(sink.publish(WINDOW(), real), /outline/);
  assert.equal(fake.calls("apply_map").length, 0);
  assert.equal(fake.calls("update_blocks").length, 0);
  assert.deepEqual(fake.titles(boardId), []);
});

test("parseOutline refuses a node it does not understand, at any depth inside tree", () => {
  assert.throws(() => parseOutline({ tree: [null] }), /outline/);
  assert.throws(() => parseOutline({ tree: ["x"] }), /outline/);
  assert.throws(() => parseOutline({ tree: [[{ id: "1", title: "A" }]] }), /outline/);
  assert.throws(() => parseOutline({ tree: [{ title: "A" }] }), /outline/);
  assert.throws(() => parseOutline({ tree: [{ id: "1" }] }), /outline/);
  assert.throws(() => parseOutline({ tree: [{ id: 1, title: "A" }] }), /outline/);
  assert.throws(() => parseOutline({ tree: [{ id: "1", title: 7 }] }), /outline/);
  assert.throws(() => parseOutline({ tree: [{ id: "1", title: "A", children: null }] }), /outline/);
  assert.throws(() => parseOutline({ tree: [{ id: "1", title: "A", children: {} }] }), /outline/);
  assert.throws(() => parseOutline({ tree: [{ id: "1", title: "A", children: "x" }] }), /outline/);
  assert.throws(() => parseOutline({ tree: [{ id: "1", title: "A", children: [null] }] }), /outline/);
  assert.throws(
    () =>
      parseOutline({
        tree: [{ id: "1", title: "A", children: [{ id: "2", title: "B", children: [{ id: "3" }] }] }],
      }),
    /outline/,
  );
  assert.throws(
    () => parseOutline({ tree: [{ id: "1", title: "A", children: [{ title: "B", children: [] }] }] }),
    /outline/,
  );
});

test("parseOutline accepts a node without children and a node with an empty children list", () => {
  assert.deepEqual(
    parseOutline({
      tree: [
        { id: "1", title: "A" },
        { id: "2", title: "B", children: [] },
      ],
    }),
    [
      { id: "1", title: "A", parentId: null },
      { id: "2", title: "B", parentId: null },
    ],
  );
});

interface OutlineNodeShape {
  id?: string;
  title?: string;
  children?: unknown;
  parentId?: string | null;
}
interface OutlineReply {
  board: unknown;
  tree: OutlineNodeShape[];
}

/** The fake's outline replies (not the blockIds reads of the shrink guard) are rewritten from the `fromRead`-th read on (1 = every read). */
function rewriteOutline(
  fake: FakeMap,
  rewrite: (reply: OutlineReply) => unknown,
  fromRead = 1,
): typeof fake.fetch {
  let reads = 0;
  return async (input, init) => {
    const response = await fake.fetch(input, init);
    if (!String(init?.body).includes('"get_board"') || String(init?.body).includes('"blockIds"'))
      return response;
    reads += 1;
    if (reads < fromRead) return response;
    const frame = JSON.parse((await response.text()).split("data: ")[1] ?? "{}") as {
      id: number;
      result: { content: { text: string }[] };
    };
    const reply = JSON.parse(frame.result.content[0]?.text ?? "{}") as OutlineReply;
    const message = {
      jsonrpc: "2.0",
      id: frame.id,
      result: { content: [{ type: "text", text: JSON.stringify(rewrite(reply)) }] },
    };
    return new Response(`event: message\ndata: ${JSON.stringify(message)}\n\n`, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  };
}

const childrenNull = (reply: OutlineReply): unknown => ({
  board: reply.board,
  tree: reply.tree.map((node) => (node.children === undefined ? node : { ...node, children: null })),
});
const childrenObject = (reply: OutlineReply): unknown => ({
  board: reply.board,
  tree: reply.tree.map((node) =>
    node.children === undefined ? node : { ...node, children: { first: node.children } },
  ),
});
const nullEntry = (reply: OutlineReply): unknown => ({ board: reply.board, tree: [null, ...reply.tree] });
const noIdOnParent = (reply: OutlineReply): unknown => ({
  board: reply.board,
  tree: reply.tree.map(({ id: _id, ...node }) => node),
});
const noTitleOnParent = (reply: OutlineReply): unknown => ({
  board: reply.board,
  tree: reply.tree.map(({ title: _title, ...node }) => node),
});

const BROKEN_TREES: [string, (reply: OutlineReply) => unknown][] = [
  ["children: null", childrenNull],
  ["children as an object", childrenObject],
  ["a null entry", nullEntry],
  ["a parent node without id", noIdOnParent],
  ["a parent node without title", noTitleOnParent],
];

for (const [label, rewrite] of BROKEN_TREES) {
  test(`publish and init on an initialised board write nothing when the outline tree has ${label}`, async () => {
    const { fake, boardId, state, sink: good } = setup();
    await good.init(real);
    await good.publish(WINDOW(), real);
    const blocks = fake.titles(boardId).length;
    const applies = fake.calls("apply_map").length;
    const updates = fake.calls("update_blocks").length;

    const client = createClient({
      url: URL_OK,
      key: fake.key,
      allowedBoards: [boardId],
      fetch: rewriteOutline(fake, rewrite),
    });
    const sink = createMapSink({ client, boardId, state, projects: "all" });
    await assert.rejects(sink.publish(WINDOW(), real), /outline/);
    await assert.rejects(sink.init(real), /outline/);
    assert.equal(fake.calls("apply_map").length, applies);
    assert.equal(fake.calls("update_blocks").length, updates);
    assert.equal(fake.titles(boardId).length, blocks);
  });

  test(`init on a fresh board stops growing after its first refusal when the outline tree has ${label}`, async () => {
    const fake = new FakeMap();
    const boardId = fake.addBoard("AI Usage · test");
    const client = createClient({
      url: URL_OK,
      key: fake.key,
      allowedBoards: [boardId],
      fetch: rewriteOutline(fake, rewrite),
    });
    const sink = createMapSink({
      client,
      boardId,
      state: memoryState(),
      projects: "all",
    });
    await assert.rejects(sink.init(real), /outline/);
    const afterFirst = fake.titles(boardId).length;
    await assert.rejects(sink.init(real), /outline/);
    await assert.rejects(sink.init(real), /outline/);
    assert.equal(fake.titles(boardId).length, afterFirst);
  });
}

test("the second pass after an update_blocks 404 writes nothing when the outline it re-reads has a children field that is not a list", async () => {
  const { fake, boardId, state, sink: first } = setup();
  await first.init(real);
  await first.publish(WINDOW(), real);
  const blocks = fake.titles(boardId).length;
  const applies = fake.calls("apply_map").length;

  fake.failWith("update_blocks", 404);
  const client = createClient({
    url: URL_OK,
    key: fake.key,
    allowedBoards: [boardId],
    fetch: rewriteOutline(fake, childrenNull, 2),
  });
  const sink = createMapSink({ client, boardId, state, projects: "all" });
  const changed = [busyToday(), last7, last30];
  await assert.rejects(sink.publish(changed, real), /outline/);
  assert.equal(fake.calls("apply_map").length, applies);
  assert.equal(fake.titles(boardId).length, blocks);
});

test("parseOutline refuses a reply that says the branch is truncated", () => {
  assert.throws(
    () => parseOutline({ tree: [{ id: "1", title: "Root" }], branch: { scope: "roots", truncated: true } }),
    /truncated/,
  );
  assert.deepEqual(parseOutline({ tree: [{ id: "1", title: "Root" }], branch: { truncated: false } }), [
    { id: "1", title: "Root", parentId: null },
  ]);
});

test("a truncated outline makes publish and init create nothing, instead of reading missing titles as absent", async () => {
  const { fake, sink } = setup();
  await sink.init(real);
  const applies = fake.calls("apply_map").length;
  fake.truncatedOutline = true;
  await assert.rejects(sink.publish(WINDOW(), real), /truncated/);
  await assert.rejects(sink.init(real), /truncated/);
  assert.equal(fake.calls("apply_map").length, applies);
  assert.equal(fake.calls("update_blocks").length, 0);
});

test("publish.projects allowlist: a hidden project's name is on no wire body", async () => {
  const { fake, sink } = setup({ projects: ["alpha"] });
  await sink.init(real);
  const secret = period({
    rows: [row({ project: "alpha" }), row({ project: "hush-hush-client" })],
    days: [day("2026-10-01", [row({ project: "hush-hush-client" })])],
  });
  await sink.publish([{ key: "last30", object: { ...secret, kind: "last30" } }], real);
  for (const call of fake.wire) assert.ok(!call.bodyText.includes("hush-hush-client"));
});

test("an unknown contract version or a path-like project is refused with no request at all", async () => {
  const { fake, sink } = setup();
  const unknown = { ...period(), schema: "corlecti-meter/period@2" } as unknown as SinkPeriod["object"];
  await assert.rejects(sink.publish([{ key: "today", object: unknown }], real), SinkRefusal);
  await assert.rejects(
    sink.publish([today({ rows: [row({ project: "/Users/you/secret" })] })], real),
    SinkRefusal,
  );
  await assert.rejects(
    sink.publish([today({ rows: [row({ project: "C:\\Users\\you\\secret" })] })], real),
    SinkRefusal,
  );
  assert.equal(fake.wire.length, 0);
});

test("the key is on no wire body, only in the Authorization header", async () => {
  const { fake, sink } = setup();
  await sink.init(real);
  await sink.publish(WINDOW(), real);
  for (const call of fake.wire) assert.ok(!call.bodyText.includes(fake.key));
  assert.ok(fake.wire.every((c) => c.authorization === `Bearer ${fake.key}`));
});

test("a content the server refuses stops the run with the server's reason, not a silent skip", async () => {
  const fake = new FakeMap();
  const { boardId, sink } = setup({ fake });
  await sink.init(real);
  fake.removeBlock(boardId, fake.find(boardId, "Pricing & basis")?.id ?? "");
  fake.maxContentBytes = 500;
  await assert.rejects(sink.publish(WINDOW(), real), /content too large/);
});

test("a human block titled with a meter prefix is never adopted or overwritten", async () => {
  const { fake, boardId, sink } = setup();
  await sink.init(real);
  const board = fake.boards.get(boardId);
  assert.ok(board);
  const root = fake.find(boardId, "AI Usage — Corlecti Meter");
  const pricing = fake.find(boardId, "Pricing & basis");
  assert.ok(root && pricing);
  // before the meter's own blocks in outline order, and under the wrong parents or on another branch
  board.blocks.splice(1, 0, {
    id: "human-placeholder",
    title: "Today",
    metaDescription: "my notes",
    content: "a human note",
    parentId: root.id,
  });
  board.blocks.splice(1, 0, {
    id: "human-today",
    title: "Today · my notes",
    metaDescription: "my notes",
    content: "another human note",
    parentId: pricing.id,
  });
  const report = await sink.publish(WINDOW(), real);
  const today = report.writes.find((w) => w.key === "today");
  assert.equal(today?.action, "update");
  for (const id of ["human-placeholder", "human-today"]) {
    const human = board.blocks.find((b) => b.id === id);
    assert.ok(human, id);
    assert.match(human.content, /^(a|another) human note$/);
    assert.match(human.title, /^Today( · my notes)?$/);
  }
  assert.equal(fake.titles(boardId).filter((t) => t === "Today · 2026-10-09").length, 1);
  assert.equal(
    fake.find(boardId, "Today · 2026-10-09")?.parentId,
    fake.find(boardId, "Summary")?.id,
    "the meter's own block is the placeholder under Summary",
  );
});

// A block that carries a meter title but hangs somewhere other than the slot's own parent is a human block: it is
// never adopted, overwritten or counted. Each row: the meter title, where the human puts it ("top" = no parent), and
// the parent the meter's own block must end up under ("top" = the root of the board).
const MISPLACED: [title: string, humanParent: string, meterParent: string][] = [
  ["AI Usage — Corlecti Meter", "Summary", "top"],
  ["Summary", "top", "AI Usage — Corlecti Meter"],
  ["Today · 2026-10-09", "How agents read this map", "Summary"],
  ["Last 7 days", "How agents read this map", "Summary"],
  ["Last 30 days", "top", "Summary"],
  ["How agents read this map", "Pricing & basis", "Summary"],
  ["Pricing & basis", "Last 7 days", "Summary"],
];

for (const [title, humanParent, meterParent] of MISPLACED) {
  test(`a human block titled "${title}" under ${humanParent === "top" ? "no parent" : humanParent} is never adopted; the meter makes its own`, async () => {
    const { fake, boardId, sink } = setup();
    await sink.init(real);
    const board = fake.boards.get(boardId);
    assert.ok(board);
    const parent = humanParent === "top" ? null : (fake.find(boardId, humanParent)?.id ?? null);
    assert.ok(humanParent === "top" || parent !== null);
    board.blocks.splice(0, 0, {
      id: "human-1",
      title,
      metaDescription: "mine",
      content: "my own words",
      parentId: parent,
    });
    const report = await sink.publish(WINDOW(), real);
    const human = board.blocks.find((b) => b.id === "human-1");
    assert.equal(human?.content, "my own words");
    assert.equal(human?.parentId, parent);
    const meter = board.blocks.filter((b) => b.id !== "human-1" && b.title === title);
    assert.equal(meter.length, 1, `the meter's own "${title}" exists once`);
    const meterParentId =
      meterParent === "top" ? null : (board.blocks.find((b) => b.title === meterParent)?.id ?? "?");
    assert.equal(meter[0]?.parentId, meterParentId);
    assert.deepEqual(
      report.warnings.filter((w) => w.includes("are titled")),
      [],
      "a block elsewhere is not counted as a duplicate",
    );
  });
}

test("init does not adopt a human block with a meter title that hangs under another parent", async () => {
  const { fake, boardId, sink } = setup();
  await sink.init(real);
  const board = fake.boards.get(boardId);
  assert.ok(board);
  const root = fake.find(boardId, "AI Usage — Corlecti Meter");
  const summary = fake.find(boardId, "Summary");
  const pricing = fake.find(boardId, "Pricing & basis");
  assert.ok(root && summary && pricing);
  fake.removeBlock(boardId, pricing.id);
  board.blocks.splice(1, 0, {
    id: "human-pricing",
    title: "Pricing & basis",
    metaDescription: "mine",
    content: "my price notes",
    parentId: root.id,
  });
  const report = await sink.init(real);
  assert.deepEqual(
    report.writes.map((w) => w.title),
    ["Pricing & basis"],
  );
  const own = board.blocks.filter((b) => b.title === "Pricing & basis" && b.id !== "human-pricing");
  assert.equal(own[0]?.parentId, summary.id);
  assert.equal(board.blocks.find((b) => b.id === "human-pricing")?.content, "my price notes");
});

// ---------------------------------------------------------------- month blocks

const month = (key: string): SinkPeriod => ({
  key: `month:${key}`,
  object: period({ kind: "month", period: key }),
});

/** the `before` of the one node of every apply_map, by title */
function befores(fake: FakeMap): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const call of fake.calls("apply_map")) {
    const nodes = (call.args.document as { nodes: { title: string; before?: unknown }[] }).nodes;
    for (const node of nodes) out[node.title] = node.before ?? null;
  }
  return out;
}

test("a new month is created in front of the newest older month, so the newest month reads first", async () => {
  const { fake, boardId, sink } = setup();
  await sink.init(real);
  await sink.publish([...WINDOW(), month("2026-09"), month("2026-10")], real);
  const october = fake.find(boardId, "October 2026");
  const september = fake.find(boardId, "September 2026");
  assert.ok(october && september);
  assert.equal(october.parentId, fake.find(boardId, "Usage")?.id);
  assert.equal(september.parentId, fake.find(boardId, "Usage")?.id);
  // October is created first (no month on the board yet), September after it (nothing older to stand in front of)
  assert.deepEqual(befores(fake)["October 2026"], null);
  assert.deepEqual(befores(fake)["September 2026"], null);
  await sink.publish([...WINDOW(), month("2026-10"), month("2026-11")], real);
  assert.equal(befores(fake)["November 2026"], october.id, "November goes in front of October");
});

test("a new month older than every month on the board goes last, with no before", async () => {
  const { fake, sink } = setup();
  await sink.init(real);
  await sink.publish([...WINDOW(), month("2026-10")], real);
  await sink.publish([...WINDOW(), month("2026-08")], real);
  assert.equal(befores(fake)["August 2026"], null);
});

test("an idle publish of the months writes nothing; a month the store wrote is rewritten when it changes", async () => {
  const { fake, boardId, sink } = setup();
  await sink.init(real);
  await sink.publish([...WINDOW(), month("2026-10")], real);
  const idle = await sink.publish([...WINDOW(), month("2026-10")], real);
  assert.equal(idle.writes.length, 0);
  const busy = {
    key: "month:2026-10",
    object: period({ kind: "month", period: "2026-10", totals: { ...period().totals, requests: 99 } }),
  };
  const report = await sink.publish([...WINDOW(), busy], real);
  assert.deepEqual(
    report.writes.map((w) => `${w.action} ${w.title}`),
    ["update October 2026"],
  );
  assert.match(fake.find(boardId, "October 2026")?.content ?? "", /99 requests/);
});

test("lost sync state: a month block is not ours any more and is refused, not rewritten; allowShrink takes it over", async () => {
  const { fake, boardId, sink, state } = setup();
  await sink.init(real);
  await sink.publish([...WINDOW(), month("2026-10")], real);
  state.rows.clear();
  const busy = {
    key: "month:2026-10",
    object: period({ kind: "month", period: "2026-10", totals: { ...period().totals, requests: 99 } }),
  };
  const report = await sink.publish([...WINDOW(), busy], real);
  assert.deepEqual(
    report.refused.map((r) => `${r.cause} ${r.title}`),
    ["not-ours October 2026"],
  );
  assert.doesNotMatch(fake.find(boardId, "October 2026")?.content ?? "", /99 requests/);
  assert.equal(fake.titles(boardId).filter((t) => t === "October 2026").length, 1, "no second October");
  assert.equal(state.rows.get("month:2026-10"), undefined);
  const taken = await sink.publish([...WINDOW(), busy], { ...real, allowShrink: true });
  assert.deepEqual(taken.refused, []);
  assert.match(fake.find(boardId, "October 2026")?.content ?? "", /99 requests/);
  assert.ok(state.rows.get("month:2026-10"));
});

test("a month titled like the meter's under another parent is a human block: never adopted, a meter month is created", async () => {
  const { fake, boardId, sink } = setup();
  await sink.init(real);
  fake.boards.get(boardId)?.blocks.push({
    id: "human-oct",
    title: "October 2026",
    metaDescription: "",
    content: "mine",
    parentId: null,
  });
  await sink.publish([...WINDOW(), month("2026-10")], real);
  assert.equal(fake.boards.get(boardId)?.blocks.find((b) => b.id === "human-oct")?.content, "mine");
  assert.equal(fake.titles(boardId).filter((t) => t === "October 2026").length, 2);
});

test("a lost create of a month: the next run adopts the block it made, never refuses it as not ours", async () => {
  const { fake, boardId, sink, state } = setup();
  await sink.init(real);
  await sink.publish(WINDOW(), real);
  fake.loseResponse("apply_map"); // the month is created on the board, its answer is lost
  await assert.rejects(sink.publish([...WINDOW(), month("2026-11")], real), McpError);
  assert.equal(fake.titles(boardId).filter((t) => t === "November 2026").length, 1);
  const next = await sink.publish([...WINDOW(), month("2026-11")], real);
  assert.deepEqual(next.refused, []);
  assert.equal(fake.titles(boardId).filter((t) => t === "November 2026").length, 1, "no second November");
  assert.equal(state.rows.get("month:2026-11")?.remoteId, fake.find(boardId, "November 2026")?.id);
});

test("an HTTP 404 on update_blocks does not turn this store's own months into blocks that are not ours", async () => {
  const { fake, boardId, sink } = setup();
  await sink.init(real);
  await sink.publish([...WINDOW(), month("2026-10"), month("2026-11")], real);
  fake.vanishAfterNextOutline(fake.find(boardId, "Today · 2026-10-09")?.id ?? "");
  fake.failWith("update_blocks", 404);
  const busy = (key: string): SinkPeriod => ({
    key: `month:${key}`,
    object: period({ kind: "month", period: key, totals: { ...period().totals, requests: 99 } }),
  });
  const report = await sink.publish([busyToday(), last7, last30, busy("2026-10"), busy("2026-11")], real);
  assert.deepEqual(report.refused, []);
  assert.match(fake.find(boardId, "October 2026")?.content ?? "", /99 requests/);
  assert.match(fake.find(boardId, "November 2026")?.content ?? "", /99 requests/);
});
