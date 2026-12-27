import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient, McpError, SinkRefusal } from "../../src/sinks/corlecti-map/client.js";
import { runMapInit } from "../../src/sinks/corlecti-map/init.js";
import { FakeMap } from "./fake-map.js";

const URL_OK = "https://map.example.test/api/mcp";
const NAME = "AI Usage · test";

function setup() {
  const fake = new FakeMap();
  const parent = fake.addBoard("test mcp");
  const client = createClient({ url: URL_OK, key: fake.key, allowedBoards: [parent], fetch: fake.fetch });
  return { fake, parent, client };
}

const childrenOf = (fake: FakeMap, parent: string): string[] =>
  [...fake.boards.values()].filter((b) => b.parentId === parent).map((b) => b.id);

test("map init creates the board under the parent, builds the skeleton and prints the config line", async () => {
  const { fake, parent, client } = setup();
  const result = await runMapInit({ client, boardName: NAME, parent, boardId: null, dryRun: false });
  const [created] = childrenOf(fake, parent);
  assert.ok(created);
  assert.equal(result.boardId, created);
  assert.equal(result.boardCreated, true);
  assert.equal(result.configLine, `{"publish":{"boardId":"${created}"}}`);
  assert.deepEqual(fake.calls("create_board")[0]?.args, {
    name: NAME,
    metaDescription: "API-equivalent AI usage, written by Corlecti Meter",
    parentBoardId: parent,
  });
  assert.deepEqual(
    fake.titles(created).sort(),
    [
      "AI Usage — Corlecti Meter",
      "Summary",
      "Today",
      "Last 7 days",
      "Last 30 days",
      "How agents read this map",
      "Pricing & basis",
      "Usage",
      "Activity",
    ].sort(),
  );
  assert.deepEqual(
    result.report.writes.map((w) => w.title),
    [
      "AI Usage — Corlecti Meter",
      "Summary",
      "Usage",
      "Activity",
      "Today",
      "Last 7 days",
      "Last 30 days",
      "How agents read this map",
      "Pricing & basis",
    ],
  );
});

test("map init touches only the parent and the new board; list_boards carries no board id", async () => {
  const { fake, parent, client } = setup();
  const result = await runMapInit({ client, boardName: NAME, parent, boardId: null, dryRun: false });
  assert.deepEqual([...fake.boardIdsOnWire()].sort(), [parent, result.boardId ?? ""].sort());
  assert.deepEqual(fake.calls("list_boards")[0]?.args, {});
});

test("map init run again adopts the board by name and its blocks by title: no second board, no write", async () => {
  const { fake, parent, client } = setup();
  const first = await runMapInit({ client, boardName: NAME, parent, boardId: null, dryRun: false });
  const again = await runMapInit({ client, boardName: NAME, parent, boardId: null, dryRun: false });
  assert.equal(again.boardId, first.boardId);
  assert.equal(again.boardCreated, false);
  assert.equal(again.report.writes.length, 0);
  assert.equal(fake.calls("create_board").length, 1);
  assert.equal(childrenOf(fake, parent).length, 1);
});

test("a lost create_board response is never re-sent; the re-run finds the board by name", async () => {
  const { fake, parent, client } = setup();
  fake.loseResponse("create_board");
  await assert.rejects(
    runMapInit({ client, boardName: NAME, parent, boardId: null, dryRun: false }),
    McpError,
  );
  assert.equal(fake.calls("create_board").length, 1);
  const result = await runMapInit({ client, boardName: NAME, parent, boardId: null, dryRun: false });
  assert.equal(fake.calls("create_board").length, 1, "adopted, not created again");
  assert.equal(childrenOf(fake, parent).length, 1);
  assert.equal(result.boardCreated, false);
  assert.equal(result.report.writes.length, 9);
});

test("a create_board reply without an id is resolved by looking the board up by name", async () => {
  const { fake, parent, client } = setup();
  fake.createBoardWithoutId = true;
  const result = await runMapInit({ client, boardName: NAME, parent, boardId: null, dryRun: false });
  assert.equal(result.boardId, childrenOf(fake, parent)[0]);
  assert.equal(fake.titles(result.boardId ?? "").length, 9);
});

test("--board-id adopts a hand-made empty board: no create_board, no list_boards, only that board", async () => {
  const fake = new FakeMap();
  const mine = fake.addBoard("made by hand");
  const client = createClient({ url: URL_OK, key: fake.key, allowedBoards: [mine], fetch: fake.fetch });
  const result = await runMapInit({ client, boardName: null, parent: null, boardId: mine, dryRun: false });
  assert.equal(result.boardCreated, false);
  assert.equal(result.boardId, mine);
  assert.equal(fake.calls("create_board").length, 0);
  assert.deepEqual([...fake.boardIdsOnWire()], [mine]);
  assert.equal(fake.titles(mine).length, 9);
});

test("slot_required from create_board stops with that word and builds nothing", async () => {
  const { fake, parent, client } = setup();
  fake.createBoardError = "slot_required";
  await assert.rejects(
    runMapInit({ client, boardName: NAME, parent, boardId: null, dryRun: false }),
    /slot_required/,
  );
  assert.equal(fake.calls("apply_map").length, 0);
});

test("the real slot-exhausted text from create_board is a refusal (exit 2 in the cli), not a runtime failure", async () => {
  const { fake, parent, client } = setup();
  fake.createBoardError =
    "You have used every map your plan includes. Delete a map or upgrade your plan to make another.";
  await assert.rejects(
    runMapInit({ client, boardName: NAME, parent, boardId: null, dryRun: false }),
    (error: unknown) => error instanceof SinkRefusal && /every map your plan includes/.test(error.message),
  );
  assert.equal(fake.calls("apply_map").length, 0);
});

test("a parent that is not on the shelf stops the run before any create", async () => {
  const fake = new FakeMap();
  fake.addBoard("something else");
  const client = createClient({
    url: URL_OK,
    key: fake.key,
    allowedBoards: ["no-such-parent"],
    fetch: fake.fetch,
  });
  await assert.rejects(
    runMapInit({ client, boardName: NAME, parent: "no-such-parent", boardId: null, dryRun: false }),
    /parent/,
  );
  assert.equal(fake.calls("create_board").length, 0);
});

test("map init needs a board id or a name; a parent without a name is refused", async () => {
  const { client } = setup();
  await assert.rejects(
    runMapInit({ client, boardName: null, parent: null, boardId: null, dryRun: false }),
    SinkRefusal,
  );
  await assert.rejects(
    runMapInit({ client, boardName: null, parent: "x", boardId: null, dryRun: false }),
    SinkRefusal,
  );
});

test("map init with a name and no parent creates a top-level board: create_board carries no parentBoardId", async () => {
  const { fake, parent, client } = setup();
  const result = await runMapInit({ client, boardName: NAME, parent: null, boardId: null, dryRun: false });
  const created = fake.boards.get(result.boardId ?? "");
  assert.ok(created);
  assert.equal(created.parentId, null);
  assert.equal(result.boardCreated, true);
  assert.deepEqual(fake.calls("create_board")[0]?.args, {
    name: NAME,
    metaDescription: "API-equivalent AI usage, written by Corlecti Meter",
  });
  assert.ok(!fake.boardIdsOnWire().has(parent));
  assert.deepEqual(
    fake.titles(created.id).sort(),
    [
      "AI Usage — Corlecti Meter",
      "Summary",
      "Today",
      "Last 7 days",
      "Last 30 days",
      "How agents read this map",
      "Pricing & basis",
      "Usage",
      "Activity",
    ].sort(),
  );
});

test("map init with a name and no parent adopts a top-level board of that name and never one under another board", async () => {
  const { fake, parent, client } = setup();
  const nested = fake.addBoard(NAME, parent);
  const top = fake.addBoard(NAME);
  const result = await runMapInit({ client, boardName: NAME, parent: null, boardId: null, dryRun: false });
  assert.equal(result.boardId, top);
  assert.notEqual(result.boardId, nested);
  assert.equal(result.boardCreated, false);
  assert.equal(fake.calls("create_board").length, 0);
});

test("map init --dry-run with a name and no parent plans the board and sends no create_board", async () => {
  const { fake, client } = setup();
  const result = await runMapInit({ client, boardName: NAME, parent: null, boardId: null, dryRun: true });
  assert.equal(result.boardId, null);
  assert.equal(result.report.writes.length, 9);
  assert.equal(fake.calls("create_board").length, 0);
});

test("map init --dry-run sends no create_board and no apply_map, and plans the board and the nine blocks", async () => {
  const { fake, parent, client } = setup();
  const result = await runMapInit({ client, boardName: NAME, parent, boardId: null, dryRun: true });
  assert.equal(result.boardId, null);
  assert.equal(result.boardCreated, false);
  assert.equal(result.configLine, null);
  assert.equal(result.report.writes.length, 9);
  assert.equal(fake.calls("create_board").length, 0);
  assert.equal(fake.calls("apply_map").length, 0);
  assert.equal(childrenOf(fake, parent).length, 0);
});

test("map init --dry-run on an existing board plans only what is missing", async () => {
  const { fake, parent, client } = setup();
  await runMapInit({ client, boardName: NAME, parent, boardId: null, dryRun: false });
  const [board] = childrenOf(fake, parent);
  fake.removeBlock(board ?? "", fake.find(board ?? "", "Pricing & basis")?.id ?? "");
  const writesBefore = fake.calls("apply_map").length;
  const result = await runMapInit({ client, boardName: NAME, parent, boardId: null, dryRun: true });
  assert.deepEqual(
    result.report.writes.map((w) => w.title),
    ["Pricing & basis"],
  );
  assert.equal(fake.calls("apply_map").length, writesBefore);
});
