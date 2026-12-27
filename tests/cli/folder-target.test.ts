import assert from "node:assert/strict";
import { test } from "node:test";
import { addFolder } from "../../src/cli/folder-target.js";

const DIR = "/Users/you/figures";

test("a config without publish gets a list with the one folder", () => {
  const file: Record<string, unknown> = { timezone: "UTC" };
  assert.equal(addFolder(file, DIR, "/Users/you"), true);
  assert.deepEqual(file, { timezone: "UTC", publish: [{ name: "folder", kind: "file", dir: DIR }] });
});

test("a single board becomes the first of the list and keeps its name, so its key is still found", () => {
  const file: Record<string, unknown> = { publish: { boardId: "b1", byHour: false } };
  assert.equal(addFolder(file, DIR, "/Users/you"), true);
  assert.deepEqual(file.publish, [
    { name: "default", boardId: "b1", byHour: false },
    { name: "folder", kind: "file", dir: DIR },
  ]);
});

test("a list grows by one, under a name that is free", () => {
  const file: Record<string, unknown> = { publish: [{ name: "folder", kind: "file", dir: "/Users/you/a" }] };
  assert.equal(addFolder(file, DIR, "/Users/you"), true);
  assert.deepEqual(file.publish, [
    { name: "folder", kind: "file", dir: "/Users/you/a" },
    { name: "folder-2", kind: "file", dir: DIR },
  ]);
});

test("a folder that is a target already is not added twice", () => {
  const file: Record<string, unknown> = { publish: { kind: "file", dir: DIR } };
  assert.equal(addFolder(file, DIR, "/Users/you"), false);
  assert.deepEqual(file, { publish: { kind: "file", dir: DIR } });
});

test("a target without a board is refused with the line to add by hand, and the file stays as it was", () => {
  const file: Record<string, unknown> = { publish: { url: "https://map.example.test/api/mcp" } };
  assert.throws(
    () => addFolder(file, DIR, "/Users/you"),
    /By hand.*"kind":"file","dir":"\/Users\/you\/figures"/,
  );
  assert.deepEqual(file, { publish: { url: "https://map.example.test/api/mcp" } });
});
