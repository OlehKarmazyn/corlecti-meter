import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigError, loadConfig } from "../../src/config/index.js";
import { writeTargetProjects } from "../../src/config/write.js";

const ALL_ON = { prompts: true, hours: true, limits: true, limitsNow: true, limitCurve: true };

const HOME = "/home/test";
const URL = "https://map.example.test/api/mcp";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "meter-targets-"));
}

function tempConfig(content: unknown): string {
  const path = join(tempDir(), "config.json");
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

function load(content: unknown) {
  return loadConfig({ path: tempConfig(content), env: { HOME } });
}

function refusal(content: unknown, fragment: string): void {
  assert.throws(
    () => load(content),
    (error: unknown) => error instanceof ConfigError && error.message.includes(fragment),
  );
}

test("targets: an object publish loads as target default", () => {
  const config = load({ publish: { boardId: "brd_1", url: URL, projects: ["app"] } });
  assert.deepEqual(config.targets, [
    {
      name: "default",
      boardId: "brd_1",
      url: URL,
      projects: ["app"],
      hostLabel: null,
      byHour: true,
      tables: ALL_ON,
      kind: "corlecti-map",
      dir: null,
      enabled: true,
    },
  ]);
});

test("targets: no publish key is one default target without a board", () => {
  const config = load({ timezone: "UTC" });
  assert.deepEqual(config.targets, [
    {
      name: "default",
      boardId: null,
      url: "https://map.corlecti.com/api/mcp",
      projects: "all",
      hostLabel: null,
      byHour: true,
      tables: ALL_ON,
      kind: "corlecti-map",
      dir: null,
      enabled: true,
    },
  ]);
});

test("targets: an array keeps names and order", () => {
  const config = load({
    hostLabel: "studio",
    publish: [
      { name: "public", boardId: "brd_b", url: URL, projects: ["site"], byHour: false, hostLabel: "neutral" },
      { name: "default", boardId: "brd_a" },
    ],
  });
  assert.deepEqual(config.targets, [
    {
      name: "public",
      boardId: "brd_b",
      url: URL,
      projects: ["site"],
      hostLabel: "neutral",
      byHour: false,
      tables: ALL_ON,
      kind: "corlecti-map",
      dir: null,
      enabled: true,
    },
    {
      name: "default",
      boardId: "brd_a",
      url: "https://map.corlecti.com/api/mcp",
      projects: "all",
      hostLabel: null,
      byHour: true,
      tables: ALL_ON,
      kind: "corlecti-map",
      dir: null,
      enabled: true,
    },
  ]);
  assert.equal(config.hostLabel, "studio");
});

test("targets: two targets on one board are refused", () => {
  refusal(
    {
      publish: [
        { name: "default", boardId: "brd_same" },
        { name: "public", boardId: "brd_same" },
      ],
    },
    "default",
  );
  refusal(
    {
      publish: [
        { name: "default", boardId: "brd_same" },
        { name: "public", boardId: "brd_same" },
      ],
    },
    "public",
  );
});

test("targets: a duplicate or malformed name is refused", () => {
  refusal(
    {
      publish: [
        { name: "public", boardId: "brd_a" },
        { name: "public", boardId: "brd_b" },
      ],
    },
    "publish[1].name",
  );
  for (const name of ["Public", "a b", "-x", "a_b", "a/b", ""]) {
    refusal({ publish: [{ name, boardId: "brd_a" }] }, "publish[0].name");
  }
  refusal({ publish: [{ boardId: "brd_a" }] }, "publish[0].name");
});

test("targets: a hostLabel of null is the global one, as the docs say", () => {
  const config = load({ hostLabel: "mac", publish: [{ name: "public", boardId: "brd_a", hostLabel: null }] });
  assert.equal(config.targets[0]?.hostLabel, null);
});

test("targets: a hostLabel with a slash is refused", () => {
  refusal({ publish: [{ name: "public", boardId: "brd_a", hostLabel: "my/mac" }] }, "publish[0].hostLabel");
  refusal({ publish: { boardId: "brd_a", hostLabel: "my/mac" } }, "publish.hostLabel");
});

test("targets: an array target without boardId is refused", () => {
  refusal({ publish: [{ name: "public" }] }, "publish[0].boardId");
  refusal({ publish: [{ name: "public", boardId: null }] }, "publish[0].boardId");
});

test("targets: an empty array, a non-boolean byHour and an unknown key are refused", () => {
  refusal({ publish: [] }, "publish");
  refusal({ publish: [{ name: "public", boardId: "brd_a", byHour: "no" }] }, "publish[0].byHour");
  refusal({ publish: [{ name: "public", boardId: "brd_a", key: "x" }] }, "publish[0].key");
});

const OTHER_KEYS = {
  timezone: "Europe/Berlin",
  hostLabel: "studio",
  aliases: { "/work/app": "App" },
  planPriceUsd: 200,
  sources: { claudeCode: { enabled: false } },
};

test("config write: add keeps every other key and leaves no temp file", () => {
  const path = tempConfig({
    ...OTHER_KEYS,
    publish: [
      { name: "default", boardId: "brd_a" },
      { name: "public", boardId: "brd_b", projects: ["site"], byHour: false },
    ],
  });
  writeTargetProjects(path, "public", ["site", "docs"]);
  const expected = {
    ...OTHER_KEYS,
    publish: [
      { name: "default", boardId: "brd_a" },
      { name: "public", boardId: "brd_b", projects: ["site", "docs"], byHour: false },
    ],
  };
  assert.equal(readFileSync(path, "utf8"), `${JSON.stringify(expected, null, 2)}\n`);
  assert.deepEqual(readdirSync(join(path, "..")).sort(), ["config.json", "config.json.bak"]);
});

test("config write: an object publish stays an object, an array stays an array", () => {
  const object = tempConfig({ ...OTHER_KEYS, publish: { boardId: "brd_a", url: URL } });
  writeTargetProjects(object, "default", ["app"]);
  assert.deepEqual(JSON.parse(readFileSync(object, "utf8")), {
    ...OTHER_KEYS,
    publish: { boardId: "brd_a", url: URL, projects: ["app"] },
  });
  const array = tempConfig({ publish: [{ name: "default", boardId: "brd_a" }] });
  writeTargetProjects(array, "default", "all");
  assert.deepEqual(JSON.parse(readFileSync(array, "utf8")), {
    publish: [{ name: "default", boardId: "brd_a", projects: "all" }],
  });
});

test("config write: a missing file and an unknown target are refused and nothing is written", () => {
  const dir = tempDir();
  assert.throws(
    () => writeTargetProjects(join(dir, "config.json"), "default", ["app"]),
    (error: unknown) => error instanceof ConfigError,
  );
  assert.deepEqual(readdirSync(dir), []);
  const path = tempConfig({ publish: [{ name: "default", boardId: "brd_a" }] });
  const before = readFileSync(path, "utf8");
  assert.throws(
    () => writeTargetProjects(path, "public", ["app"]),
    (error: unknown) => error instanceof ConfigError && error.message.includes("public"),
  );
  assert.equal(readFileSync(path, "utf8"), before);
  assert.deepEqual(readdirSync(join(path, "..")), ["config.json"]);
});

test("targets: tables parses, a missing key stays on, and the object form takes it too", () => {
  const config = load({
    publish: [
      { name: "public", boardId: "brd_b", tables: { hours: false, limitsNow: false } },
      { name: "default", boardId: "brd_a" },
    ],
  });
  assert.deepEqual(config.targets[0]?.tables, {
    prompts: true,
    hours: false,
    limits: true,
    limitsNow: false,
    limitCurve: true,
  });
  assert.deepEqual(config.targets[1]?.tables, ALL_ON);
  const single = load({ publish: { boardId: "brd_1", tables: { prompts: false } } });
  assert.deepEqual(single.targets[0]?.tables, {
    prompts: false,
    hours: true,
    limits: true,
    limitsNow: true,
    limitCurve: true,
  });
});

test("targets: tables refuses an unknown key (usage and activity are not switchable) and a non-boolean", () => {
  refusal({ publish: { boardId: "brd_1", tables: { usage: false } } }, 'publish.tables: unknown key "usage"');
  refusal(
    { publish: [{ name: "public", boardId: "brd_a", tables: { hours: "no" } }] },
    "publish[0].tables.hours: expected true or false",
  );
  refusal({ publish: [{ name: "public", boardId: "brd_a", tables: "off" }] }, "publish[0].tables");
});
