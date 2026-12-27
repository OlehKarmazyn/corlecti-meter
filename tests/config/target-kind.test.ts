import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigError, loadConfig } from "../../src/config/index.js";

// A target's `kind` (`corlecti-map` | `file`), the `file` target's `dir`, and `enabled`.

const HOME = "/home/test";

function load(content: unknown) {
  const path = join(mkdtempSync(join(tmpdir(), "meter-target-kind-")), "config.json");
  writeFileSync(path, JSON.stringify(content));
  return loadConfig({ path, env: { HOME } });
}

/** The resolved targets as plain JSON: the three keys of 02b are read by name. */
function targets(content: unknown): Record<string, unknown>[] {
  return JSON.parse(JSON.stringify(load(content).targets));
}

function refusal(content: unknown, fragment: string): void {
  assert.throws(
    () => load(content),
    (error: unknown) => error instanceof ConfigError && error.message.includes(fragment),
  );
}

test("target kind: a target without kind is a corlecti-map target, enabled, with no dir", () => {
  const config = load({ publish: { boardId: "brd_1" } });
  assert.deepEqual(config.targets, [
    {
      name: "default",
      boardId: "brd_1",
      url: "https://map.corlecti.com/api/mcp",
      projects: "all",
      hostLabel: null,
      byHour: true,
      tables: { prompts: true, hours: true, limits: true, limitsNow: true, limitCurve: true },
      kind: "corlecti-map",
      dir: null,
      enabled: true,
    },
  ]);
});

test("target kind: a named target in a list without kind is a corlecti-map target too", () => {
  const [full] = targets({ publish: [{ name: "full", boardId: "brd_1" }] });
  assert.equal(full?.kind, "corlecti-map");
});

test("target kind: a file target resolves its dir through ~ and needs no board", () => {
  const config = load({ publish: { kind: "file", dir: "~/meter-export" } });
  assert.deepEqual(config.targets, [
    {
      name: "default",
      boardId: null,
      url: "https://map.corlecti.com/api/mcp",
      projects: "all",
      hostLabel: null,
      byHour: true,
      tables: { prompts: true, hours: true, limits: true, limitsNow: true, limitCurve: true },
      kind: "file",
      dir: "/home/test/meter-export",
      enabled: true,
    },
  ]);
});

test("target kind: an unknown kind is refused", () => {
  refusal({ publish: { kind: "s3", dir: "/tmp/x" } }, "publish.kind");
});

test("target kind: a file target without dir is refused", () => {
  refusal({ publish: [{ name: "export", kind: "file" }] }, "publish[0].dir");
});

test("target kind: a relative dir is refused", () => {
  refusal({ publish: { kind: "file", dir: "export" } }, "publish.dir: expected an absolute path");
});

test("target kind: dir on a corlecti-map target is refused", () => {
  refusal({ publish: { boardId: "brd_1", dir: "/tmp/x" } }, "publish.dir");
  refusal(
    { publish: [{ name: "full", kind: "corlecti-map", boardId: "brd_1", dir: "/tmp/x" }] },
    "publish[0].dir",
  );
});

test("target kind: boardId on a file target is refused", () => {
  refusal({ publish: { kind: "file", dir: "/tmp/x", boardId: "brd_1" } }, "publish.boardId");
});

test("target kind: url on a file target is refused", () => {
  refusal(
    { publish: { kind: "file", dir: "/tmp/x", url: "https://map.example.test/api/mcp" } },
    "publish.url",
  );
});

test("target kind: a named file target in a list needs no board id", () => {
  const loaded = targets({
    publish: [
      { name: "full", boardId: "brd_1" },
      { name: "export", kind: "file", dir: "/tmp/meter-export" },
    ],
  });
  assert.deepEqual(
    loaded.map((t) => [t.name, t.kind, t.boardId, t.dir]),
    [
      ["full", "corlecti-map", "brd_1", null],
      ["export", "file", null, "/tmp/meter-export"],
    ],
  );
});

test("target kind: two file targets are not refused as one board", () => {
  const loaded = targets({
    publish: [
      { name: "one", kind: "file", dir: "/tmp/meter-one" },
      { name: "two", kind: "file", dir: "/tmp/meter-two" },
    ],
  });
  assert.deepEqual(
    loaded.map((t) => t.dir),
    ["/tmp/meter-one", "/tmp/meter-two"],
  );
});

test("target kind: two targets with one resolved dir are refused", () => {
  refusal(
    {
      publish: [
        { name: "one", kind: "file", dir: "~/export" },
        { name: "two", kind: "file", dir: "/home/test/export/" },
      ],
    },
    'publish[1].dir: the targets "one" and "two" write to the same folder',
  );
});

test("target kind: enabled is true by default and false when the file says so", () => {
  const loaded = targets({
    publish: [
      { name: "full", boardId: "brd_1" },
      { name: "export", kind: "file", dir: "/tmp/x", enabled: false },
    ],
  });
  assert.deepEqual(
    loaded.map((t) => t.enabled),
    [true, false],
  );
});

test("target kind: enabled that is not a boolean is refused", () => {
  refusal({ publish: { boardId: "brd_1", enabled: "no" } }, "publish.enabled: expected true or false");
});
