import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigError, loadConfig } from "../../src/config/index.js";

// Board ids are UUIDs; the same id in upper and lower case is one board, so two targets on it are refused
// like two targets on an identical string.

const URL = "https://map.example.test/api/mcp";

function load(publish: unknown) {
  const dir = mkdtempSync(join(tmpdir(), "meter-board-case-"));
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify({ publish }));
  return loadConfig({ path, env: { HOME: "/home/test" } });
}

test("targets: the same board id in another letter case is two targets on one board, refused", () => {
  assert.throws(
    () =>
      load([
        { name: "default", boardId: "3be72418-0a4c-4b5e-9d11-2f6c1c5a7e90", url: URL },
        { name: "public", boardId: "3BE72418-0A4C-4B5E-9D11-2F6C1C5A7E90", url: URL },
      ]),
    (error: unknown) =>
      error instanceof ConfigError &&
      error.message.includes('the targets "default" and "public" publish to the same board'),
  );
});

test("targets: the same board id with blanks around it is the same board, refused", () => {
  assert.throws(
    () =>
      load([
        { name: "default", boardId: "brd_1", url: URL },
        { name: "public", boardId: " brd_1 ", url: URL },
      ]),
    (error: unknown) => error instanceof ConfigError && error.message.includes("the same board"),
  );
});

test("targets: two different board ids still load", () => {
  const config = load([
    { name: "default", boardId: "brd_1", url: URL },
    { name: "public", boardId: "brd_2", url: URL },
  ]);
  assert.deepEqual(
    config.targets.map((t) => t.boardId),
    ["brd_1", "brd_2"],
  );
});
