import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createClient } from "../../src/sinks/corlecti-map/client.js";
import { parseShelf } from "../../src/sinks/corlecti-map/init.js";
import { parseOutline } from "../../src/sinks/corlecti-map/publish.js";
import { FakeMap } from "./fake-map.js";

// tests/fixtures/map/ holds replies recorded read-only from the test board with `get_board` (tree + outline, and
// blockIds + full), every `desc` replaced by a placeholder, and one hand-built `list_boards` reply with fake names.
// The fake server answers `get_board` in the recorded shape.

const read = (name: string): unknown =>
  JSON.parse(readFileSync(`tests/fixtures/map/${name}.json`, "utf8")) as unknown;

function setup() {
  const fake = new FakeMap();
  const board = fake.addBoard("AI Usage · test");
  const client = createClient({
    url: "https://map.example.test/api/mcp",
    key: fake.key,
    allowedBoards: [board],
    fetch: fake.fetch,
  });
  return { fake, board, client };
}

function rootDocument(): Record<string, unknown> {
  return {
    version: "mmap.v1",
    kind: "fragment",
    nodes: [
      {
        ref: "n",
        title: "AI Usage — Corlecti Meter",
        metaDescription: "root",
        content: "body",
        position: { x: 0, y: 0 },
        size: { width: 300, height: 340 },
        color: null,
        bgColor: null,
        blockVariant: "default",
        styleInherited: true,
        isActive: true,
        isTextExpanded: false,
      },
    ],
    edges: [],
  };
}

test("the recorded get_board tree reply parses to the meter's skeleton with parents", () => {
  const nodes = parseOutline(read("get-board-tree-outline"));
  const parentTitle = (title: string): string | null => {
    const node = nodes.find((n) => n.title === title);
    assert.ok(node, title);
    return nodes.find((n) => n.id === node.parentId)?.title ?? null;
  };
  assert.equal(nodes.length, 11);
  assert.equal(parentTitle("AI Usage — Corlecti Meter"), null);
  assert.equal(parentTitle("Summary"), "AI Usage — Corlecti Meter");
  assert.equal(parentTitle("Usage"), "AI Usage — Corlecti Meter");
  assert.equal(parentTitle("Activity since March 2026"), "AI Usage — Corlecti Meter");
  assert.equal(parentTitle("Today · 2026-10-09"), "Summary");
  assert.equal(parentTitle("Pricing & basis"), "Summary");
  assert.equal(parentTitle("October 2026"), "Usage");
});

test("the recorded files carry only placeholder descriptions", () => {
  const text = readFileSync("tests/fixtures/map/get-board-tree-outline.json", "utf8");
  const descs = [...text.matchAll(/"desc": "([^"]*)"/g)].map((m) => m[1]);
  assert.equal(descs.length, 11);
  for (const desc of descs) assert.equal(desc, "placeholder description");
  assert.ok(!text.includes("top:"));
});

test("the hand-built list_boards fixture parses to a forest with nested boards", () => {
  const shelf = parseShelf(read("list-boards"));
  assert.deepEqual(
    shelf.map((b) => b.name),
    ["Fake Orders Map", "Fake Pinned Map", "Fake Scratch Map"],
  );
  assert.deepEqual(
    shelf.find((b) => b.name === "Fake Scratch Map")?.children.map((b) => b.name),
    ["AI Usage · test"],
  );
});

test("the fake answers get_board tree+outline with the recorded envelope and node fields", async () => {
  const { board, client } = setup();
  const created = await client.callTool("apply_map", { boardId: board, document: rootDocument() });
  assert.equal(created.isError, false);
  const reply = (await client.callTool("get_board", { boardId: board, detail: "outline", format: "tree" }))
    .json as Record<string, unknown>;
  const recorded = read("get-board-tree-outline") as { tree: Record<string, unknown>[] } & Record<
    string,
    unknown
  >;
  assert.deepEqual(Object.keys(reply).sort(), Object.keys(recorded).sort());
  const node = (reply.tree as Record<string, unknown>[])[0] as Record<string, unknown>;
  assert.deepEqual(
    Object.keys(node).sort(),
    Object.keys(recorded.tree[0] as Record<string, unknown>)
      .filter((k) => k !== "children")
      .sort(),
  );
});

test("the fake answers get_board blockIds+full with the recorded node fields and selection", async () => {
  const { fake, board, client } = setup();
  await client.callTool("apply_map", { boardId: board, document: rootDocument() });
  const id = fake.find(board, "AI Usage — Corlecti Meter")?.id ?? "";
  const reply = (
    await client.callTool("get_board", {
      boardId: board,
      blockIds: [id, "00000000-0000-4000-8000-0000000000ff"],
      detail: "full",
      format: "json",
    })
  ).json as { nodes: Record<string, unknown>[]; selection: Record<string, unknown> };
  const recorded = read("get-board-blockids-full") as {
    nodes: Record<string, unknown>[];
    selection: Record<string, unknown>;
  };
  assert.deepEqual(
    Object.keys(reply.nodes[0] as Record<string, unknown>).sort(),
    Object.keys(recorded.nodes[0] as Record<string, unknown>).sort(),
  );
  assert.equal(reply.nodes.length, 1);
  assert.equal(reply.nodes[0]?.id, id);
  assert.deepEqual(reply.selection.missing, ["00000000-0000-4000-8000-0000000000ff"]);
  assert.equal(reply.selection.blocks, 1);
});
