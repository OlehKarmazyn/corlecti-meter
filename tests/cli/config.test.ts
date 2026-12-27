import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.js";
import { OAUTH_USAGE_WORDING } from "../../src/sources/limits/index.js";

interface Result {
  code: number;
  out: string;
  err: string;
}

/** A temp dir with `config.json` holding exactly `file` (written as 2-space JSON, as the writers write it). */
function tempConfig(file: unknown): { dir: string; config: string } {
  const dir = mkdtempSync(join(tmpdir(), "meter-config-cli-"));
  const config = join(dir, "config.json");
  writeFileSync(config, `${JSON.stringify(file, null, 2)}\n`);
  return { dir, config };
}

async function meter(dir: string, ...argv: string[]): Promise<Result> {
  let out = "";
  let err = "";
  const code = await main(argv, {
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    env: { HOME: dir, METER_LOCK_DIR: dir },
  });
  return { code, out, err };
}

const fileOf = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));

test("settings: config get prints every setting as `<key> = <JSON>`, targets first, in config order", async () => {
  const { dir, config } = tempConfig({
    timezone: "UTC",
    hostLabel: "testhost",
    publish: { boardId: "b-1" },
  });
  const result = await meter(dir, "config", "get", "--config", config);
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out,
    [
      "publish.default.enabled = true",
      "publish.default.byHour = true",
      "publish.default.tables.prompts = true",
      "publish.default.tables.hours = true",
      "publish.default.tables.limits = true",
      "publish.default.tables.limitsNow = true",
      "publish.default.tables.limitCurve = true",
      'publish.default.kind = "corlecti-map"',
      'publish.default.boardId = "b-1"',
      'publish.default.projects = "all"',
      "limits.enabled = true",
      "limits.notify.fiveHour = false",
      "limits.notify.week = false",
      "limits.notify.speed = false",
      "limits.notify.speedPoints = 15",
      "limits.notify.back = false",
      "limits.publish = false",
      "limits.oauthUsage = false",
      "limits.plan = null",
      "notify.asleepMinutes = null",
      "notify.sessionDone = false",
      "notify.sessionAsks = false",
      "notify.cacheExpires = false",
      "service.intervalSeconds = 900",
      "service.publishSeconds = 3600",
      "planPriceUsd = null",
      'timezone = "UTC"',
      'hostLabel = "testhost"',
      "",
    ].join("\n"),
  );
});

test("settings: config get <key> prints that value's JSON alone", async () => {
  const { dir, config } = tempConfig({ hostLabel: "testhost", limits: { plan: "Max 5x" } });
  const result = await meter(dir, "config", "get", "limits.plan", "--config", config);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, '"Max 5x"\n');
});

test("settings: config get --json prints one object of key to value", async () => {
  const { dir, config } = tempConfig({ timezone: "UTC", hostLabel: "testhost" });
  const result = await meter(dir, "config", "get", "--json", "--config", config);
  assert.equal(result.code, 0, result.err);
  const all = JSON.parse(result.out) as Record<string, unknown>;
  assert.equal(all["publish.default.enabled"], true);
  assert.equal(all["limits.plan"], null);
  assert.equal(all.timezone, "UTC");
  const one = await meter(dir, "config", "get", "hostLabel", "--json", "--config", config);
  assert.equal(one.code, 0, one.err);
  assert.deepEqual(JSON.parse(one.out), { hostLabel: "testhost" });
});

test("settings: config get of a key that is not a setting exits 2", async () => {
  const { dir, config } = tempConfig({});
  const result = await meter(dir, "config", "get", "menuBar", "--config", config);
  assert.equal(result.code, 2);
  assert.match(result.err, /meter menubar/);
});

test("settings: config set writes a boolean of the object-form target", async () => {
  const { dir, config } = tempConfig({ publish: { boardId: "b-1" } });
  const result = await meter(dir, "config", "set", "publish.default.byHour", "false", "--config", config);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "set publish.default.byHour = false\n");
  assert.deepEqual(fileOf(config), { publish: { boardId: "b-1", byHour: false } });
});

test("settings: config set writes a table switch of a list target by name", async () => {
  const { dir, config } = tempConfig({
    publish: [
      { name: "work", boardId: "b-1" },
      { name: "public", boardId: "b-2", projects: [] },
    ],
  });
  const result = await meter(
    dir,
    "config",
    "set",
    "publish.public.tables.hours",
    "false",
    "--config",
    config,
  );
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(fileOf(config), {
    publish: [
      { name: "work", boardId: "b-1" },
      { name: "public", boardId: "b-2", projects: [], tables: { hours: false } },
    ],
  });
});

test("settings: config set null clears a nullable value", async () => {
  const { dir, config } = tempConfig({ limits: { plan: "Max 5x" } });
  const result = await meter(dir, "config", "set", "limits.plan", "null", "--config", config);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "set limits.plan = null\n");
  assert.deepEqual(fileOf(config), { limits: { plan: null } });
});

test("settings: config set writes a word as a string", async () => {
  const { dir, config } = tempConfig({});
  const result = await meter(dir, "config", "set", "limits.plan", "Team", "--config", config);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, 'set limits.plan = "Team"\n');
  assert.deepEqual(fileOf(config), { limits: { plan: "Team" } });
});

test("settings: config set writes a number", async () => {
  const { dir, config } = tempConfig({});
  const result = await meter(dir, "config", "set", "planPriceUsd", "100", "--config", config);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "set planPriceUsd = 100\n");
  assert.deepEqual(fileOf(config), { planPriceUsd: 100 });
});

test("settings: config set of a value already set prints so and writes nothing", async () => {
  const { dir, config } = tempConfig({ planPriceUsd: 100 });
  const before = readFileSync(config, "utf8");
  const result = await meter(dir, "config", "set", "planPriceUsd", "100", "--config", config);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "planPriceUsd is already 100\n");
  assert.equal(readFileSync(config, "utf8"), before);
  assert.equal(existsSync(`${config}.bak`), false);
});

test("settings: config set of a target the file does not name is refused", async () => {
  const { dir, config } = tempConfig({ publish: [{ name: "work", boardId: "b-1" }] });
  const before = readFileSync(config, "utf8");
  const result = await meter(dir, "config", "set", "publish.other.enabled", "false", "--config", config);
  assert.equal(result.code, 2);
  assert.match(result.err, /no publish target "other"/);
  assert.equal(readFileSync(config, "utf8"), before);
});

test("settings: config set publish.default.* creates the object form when the file has no publish", async () => {
  const { dir, config } = tempConfig({ hostLabel: "testhost" });
  const result = await meter(dir, "config", "set", "publish.default.enabled", "false", "--config", config);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(fileOf(config), { hostLabel: "testhost", publish: { enabled: false } });
});

test("settings: config set of a key that is not a setting is refused and names where it is changed", async () => {
  const { dir, config } = tempConfig({});
  const before = readFileSync(config, "utf8");
  const menu = await meter(dir, "config", "set", "menuBar", "x", "--config", config);
  assert.equal(menu.code, 2);
  assert.match(menu.err, /meter menubar/);
  const remotes = await meter(dir, "config", "set", "remotes", "[]", "--config", config);
  assert.equal(remotes.code, 2);
  assert.match(remotes.err, /edit config\.json/);
  const previous = await meter(
    dir,
    "config",
    "set",
    "limits.statusLine.previous",
    "null",
    "--config",
    config,
  );
  assert.equal(previous.code, 2);
  assert.match(previous.err, /meter statusline/);
  assert.equal(readFileSync(config, "utf8"), before);
});

test("settings: config set of a read-only setting is refused and names its own command", async () => {
  const { dir, config } = tempConfig({ publish: [{ name: "work", boardId: "b-1" }] });
  const before = readFileSync(config, "utf8");
  const projects = await meter(dir, "config", "set", "publish.work.projects", "all", "--config", config);
  assert.equal(projects.code, 2);
  assert.match(projects.err, /meter projects work add\|remove/);
  const board = await meter(dir, "config", "set", "publish.work.boardId", "b-9", "--config", config);
  assert.equal(board.code, 2);
  assert.match(board.err, /meter map init .*--write/);
  assert.equal(readFileSync(config, "utf8"), before);
});

test("settings: config set refused by the schema names the key and leaves the file byte-identical", async () => {
  const { dir, config } = tempConfig({ planPriceUsd: 100 });
  const before = readFileSync(config, "utf8");
  const result = await meter(dir, "config", "set", "planPriceUsd", "-5", "--config", config);
  assert.equal(result.code, 2);
  assert.match(result.err, /planPriceUsd/);
  assert.equal(readFileSync(config, "utf8"), before);
  const word = await meter(dir, "config", "set", "publish.default.enabled", "maybe", "--config", config);
  assert.equal(word.code, 2);
  assert.match(word.err, /enabled/);
  assert.equal(readFileSync(config, "utf8"), before);
});

test("settings: config set keeps every key it does not set, free-form ones and the key order included", async () => {
  const file = {
    timezone: "UTC",
    aliases: { "/work/a": "alpha" },
    publish: [
      { name: "work", boardId: "b-1", projects: "all" },
      { name: "second", boardId: "b-2", projects: ["alpha"], hostLabel: "public" },
    ],
    remotes: [{ label: "pc", ssh: "pc" }],
    menuBar: { title: { metric: "prompts" } },
    limits: {
      plan: "Max 5x",
      statusLine: { previous: { type: "command", command: "echo hi", padding: 2 } },
    },
  };
  const { dir, config } = tempConfig(file);
  const result = await meter(dir, "config", "set", "publish.second.byHour", "false", "--config", config);
  assert.equal(result.code, 0, result.err);
  const after = fileOf(config) as typeof file;
  const expected = structuredClone(file) as typeof file & { publish: Record<string, unknown>[] };
  (expected.publish[1] as Record<string, unknown>).byHour = false;
  assert.deepEqual(after, expected);
  assert.deepEqual(Object.keys(after), Object.keys(file));
  assert.deepEqual(Object.keys(after.limits), ["plan", "statusLine"]);
  assert.deepEqual(Object.keys(after.publish[1] as object), [
    "name",
    "boardId",
    "projects",
    "hostLabel",
    "byHour",
  ]);
});

test("settings: config set leaves the file as it was in <file>.bak", async () => {
  const { dir, config } = tempConfig({ planPriceUsd: 100 });
  const before = readFileSync(config, "utf8");
  const result = await meter(dir, "config", "set", "planPriceUsd", "200", "--config", config);
  assert.equal(result.code, 0, result.err);
  assert.equal(readFileSync(`${config}.bak`, "utf8"), before);
});

test("settings: config set through a symlink changes the file it points to and the link stays", async () => {
  const { dir, config } = tempConfig({ planPriceUsd: 100 });
  const link = join(dir, "link.json");
  symlinkSync(config, link);
  const result = await meter(dir, "config", "set", "planPriceUsd", "200", "--config", link);
  assert.equal(result.code, 0, result.err);
  assert.equal(lstatSync(link).isSymbolicLink(), true);
  assert.deepEqual(fileOf(config), { planPriceUsd: 200 });
  assert.equal(existsSync(`${realpathSync(config)}.bak`), true);
});

test("settings: config set keeps the file's mode", async () => {
  const { dir, config } = tempConfig({ planPriceUsd: 100 });
  chmodSync(config, 0o600);
  const result = await meter(dir, "config", "set", "planPriceUsd", "200", "--config", config);
  assert.equal(result.code, 0, result.err);
  assert.equal(statSync(config).mode & 0o777, 0o600);
});

test("settings: config set --dry-run prints the change and writes nothing", async () => {
  const { dir, config } = tempConfig({ planPriceUsd: 100 });
  const before = readFileSync(config, "utf8");
  const result = await meter(dir, "config", "set", "planPriceUsd", "200", "--dry-run", "--config", config);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, "would set planPriceUsd: 100 → 200\n");
  assert.equal(readFileSync(config, "utf8"), before);
  assert.equal(existsSync(`${config}.bak`), false);
});

test("settings: config set writes one switch of the notices and keeps the other keys", async () => {
  const { dir, config } = tempConfig({ limits: { plan: "Max 5x" } });
  const set = await meter(dir, "config", "set", "limits.notify.week", "true", "--config", config);
  assert.equal(
    set.out,
    "set limits.notify.week = true\nmacOS asks for its permission at the first notification. Let it be a test: meter notify test\n",
    set.err,
  );
  assert.deepEqual(fileOf(config), { limits: { plan: "Max 5x", notify: { week: true } } });
  const refused = await meter(dir, "config", "set", "limits.notify.week", "soon", "--config", config);
  assert.equal(refused.code, 2);
  assert.match(refused.err, /limits\.notify\.week: expected true or false/);
});

test("settings: config set turns the notice of a waiting session on by its minutes, and off with null", async () => {
  const { dir, config } = tempConfig({ limits: { enabled: false } });
  const on = await meter(dir, "config", "set", "notify.asleepMinutes", "45", "--config", config);
  assert.equal(
    on.out,
    "set notify.asleepMinutes = 45\nmacOS asks for its permission at the first notification. Let it be a test: meter notify test\n",
    on.err,
  );
  assert.deepEqual(fileOf(config), { limits: { enabled: false }, notify: { asleepMinutes: 45 } });
  const off = await meter(dir, "config", "set", "notify.asleepMinutes", "null", "--config", config);
  assert.equal(off.out, "set notify.asleepMinutes = null\n", off.err);
  const refused = await meter(dir, "config", "set", "notify.asleepMinutes", "4", "--config", config);
  assert.equal(refused.code, 2);
  assert.match(refused.err, /notify\.asleepMinutes: expected null or a whole number from 5 to 1440/);
});

test("settings: config set writes the speed notice and its points, and refuses other points with a sentence", async () => {
  const { dir, config } = tempConfig({ hostLabel: "testhost" });
  const on = await meter(dir, "config", "set", "limits.notify.speed", "true", "--config", config);
  assert.equal(
    on.out,
    "set limits.notify.speed = true\nmacOS asks for its permission at the first notification. Let it be a test: meter notify test\n",
    on.err,
  );
  const points = await meter(dir, "config", "set", "limits.notify.speedPoints", "20", "--config", config);
  assert.equal(points.out, "set limits.notify.speedPoints = 20\n", points.err);
  assert.deepEqual(fileOf(config), {
    hostLabel: "testhost",
    limits: { notify: { speed: true, speedPoints: 20 } },
  });
  for (const word of ["4", "101", "often"]) {
    const refused = await meter(dir, "config", "set", "limits.notify.speedPoints", word, "--config", config);
    assert.equal(refused.code, 2, word);
    assert.match(refused.err, /limits\.notify\.speedPoints: expected a whole number from 5 to 100/);
  }
});

test("settings: config set limits.oauthUsage true without --yes prints the wording, exits 2 and writes nothing", async () => {
  const { dir, config } = tempConfig({ hostLabel: "testhost" });
  const before = readFileSync(config, "utf8");
  const result = await meter(dir, "config", "set", "limits.oauthUsage", "true", "--config", config);
  assert.equal(result.code, 2);
  assert.ok(result.err.includes(OAUTH_USAGE_WORDING), result.err);
  assert.ok(result.err.includes("meter config set limits.oauthUsage true --yes"), result.err);
  assert.equal(result.out, "");
  assert.equal(readFileSync(config, "utf8"), before);
});

test("settings: config set limits.oauthUsage true --dry-run without --yes is refused the same way", async () => {
  const { dir, config } = tempConfig({ hostLabel: "testhost" });
  const before = readFileSync(config, "utf8");
  const result = await meter(
    dir,
    "config",
    "set",
    "limits.oauthUsage",
    "true",
    "--dry-run",
    "--config",
    config,
  );
  assert.equal(result.code, 2);
  assert.ok(result.err.includes(OAUTH_USAGE_WORDING), result.err);
  assert.equal(readFileSync(config, "utf8"), before);
});

test("settings: config set limits.oauthUsage true --yes writes it", async () => {
  const { dir, config } = tempConfig({ hostLabel: "testhost" });
  const result = await meter(dir, "config", "set", "limits.oauthUsage", "true", "--yes", "--config", config);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(fileOf(config), { hostLabel: "testhost", limits: { oauthUsage: true } });
});

test("settings: config set limits.oauthUsage false needs no --yes", async () => {
  const { dir, config } = tempConfig({ limits: { oauthUsage: true } });
  const result = await meter(dir, "config", "set", "limits.oauthUsage", "false", "--config", config);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(fileOf(config), { limits: { oauthUsage: false } });
});

test("settings: config set creates a missing config file at the default path, mode 0600", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meter-config-cli-"));
  const config = join(dir, ".config", "corlecti-meter", "config.json");
  const result = await meter(dir, "config", "set", "limits.publish", "true");
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(fileOf(config), { limits: { publish: true } });
  assert.equal(statSync(config).mode & 0o777, 0o600);
});

test("settings: config set limits.enabled true writes that key alone and publishing stays off", async () => {
  const { dir, config } = tempConfig({ limits: { enabled: false } });
  const result = await meter(dir, "config", "set", "limits.enabled", "true", "--config", config);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(fileOf(config), { limits: { enabled: true } });
  const publish = await meter(dir, "config", "get", "limits.publish", "--config", config);
  assert.equal(publish.out, "false\n");
});

test("settings: config set refuses a number that is not plain decimal and writes nothing", async () => {
  for (const word of ["1e3", "0x10", " 5", "5 ", "Infinity", "+5", ".5", "5.", ""]) {
    const { dir, config } = tempConfig({ timezone: "UTC" });
    const before = readFileSync(config, "utf8");
    const result = await meter(dir, "config", "set", "planPriceUsd", word, "--config", config);
    assert.equal(result.code, 2, `${JSON.stringify(word)}: ${result.out}`);
    assert.equal(readFileSync(config, "utf8"), before, word);
  }
  const { dir, config } = tempConfig({ timezone: "UTC" });
  for (const [word, value] of [
    ["2.5", 2.5],
    ["100", 100],
  ] as const) {
    const result = await meter(dir, "config", "set", "planPriceUsd", word, "--config", config);
    assert.equal(result.code, 0, result.err);
    assert.equal((fileOf(config) as { planPriceUsd: number }).planPriceUsd, value);
  }
});

test("settings: config set of an inherited property name exits 2 like any key that is not a setting", async () => {
  for (const key of [
    "__proto__",
    "constructor",
    "toString",
    "publish.default.__proto__",
    "publish.default.constructor",
    "publish.default.tables.__proto__",
    "publish.__proto__.enabled",
  ]) {
    const { dir, config } = tempConfig({ timezone: "UTC", publish: { boardId: "b-1" } });
    const before = readFileSync(config, "utf8");
    const result = await meter(dir, "config", "set", key, "true", "--config", config);
    assert.equal(result.code, 2, `${key}: ${result.out}${result.err}`);
    assert.match(result.err, /config set: /, key);
    assert.equal(readFileSync(config, "utf8"), before, key);
  }
});

test("settings: config boards prints each board's head line and each item as sent or not sent with its reason", async () => {
  const { dir, config } = tempConfig({
    timezone: "UTC",
    hostLabel: "testhost",
    limits: { publish: true },
    publish: [
      { name: "work", boardId: "b-1" },
      { name: "public", boardId: "b-2", projects: ["a", "b"], enabled: false },
    ],
  });
  const result = await meter(dir, "config", "boards", "--config", config);
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out,
    [
      "work · Corlecti Map board · All projects · publishing",
      "  ✓ Cost and tokens by day",
      "  ✓ Prompts by day",
      "  ✓ Requests by hour of day",
      "  ✓ Plan limits by week",
      "  ✓ Plan limits now",
      "  ✓ Plan limit by hour of week",
      "",
      "public · Corlecti Map board · 2 chosen projects · off",
      "  — Cost and tokens by day: Publishing to this board is off.",
      "  — Prompts by day: Publishing to this board is off.",
      "  — Requests by hour of day: Publishing to this board is off.",
      "  — Plan limits by week: Publishing to this board is off.",
      "  — Plan limits now: Publishing to this board is off.",
      "  — Plan limit by hour of week: Publishing to this board is off.",
      "",
      "",
    ].join("\n"),
  );
});

test("settings: config boards --json prints boardViews under a schema and writes nothing", async () => {
  const { dir, config } = tempConfig({
    timezone: "UTC",
    hostLabel: "testhost",
    publish: [{ name: "public", boardId: "b-2", projects: ["a"], hostLabel: "public" }],
  });
  const before = readFileSync(config, "utf8");
  const result = await meter(dir, "config", "boards", "--json", "--config", config);
  assert.equal(result.code, 0, result.err);
  const printed = JSON.parse(result.out) as { schema: string; boards: Record<string, unknown>[] };
  assert.equal(printed.schema, "corlecti-meter/boards@1");
  const views = printed.boards;
  assert.equal(views.length, 1);
  assert.equal(views[0]?.name, "public");
  assert.equal(views[0]?.host, "public");
  assert.deepEqual(views[0]?.projects, ["a"]);
  const items = views[0]?.items as Record<string, unknown>[];
  const hours = items.find((i) => i.key === "publish.public.tables.hours");
  assert.equal(hours?.on, true);
  assert.equal(hours?.sent, false);
  assert.equal(hours?.why, "Only a board with all projects gets it.");
  assert.equal(readFileSync(config, "utf8"), before);
});

test("settings: config boards with no board configured says so in one line, and names no table as sent", async () => {
  const { dir, config } = tempConfig({});
  const result = await meter(dir, "config", "boards", "--config", config);
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out,
    "no board is configured: nothing is published and the figures stay on this Mac (`meter setup` can make a board)\n",
  );
});

test("settings: config set service.intervalSeconds takes whole seconds and refuses anything else", async () => {
  const { dir, config } = tempConfig({ timezone: "UTC" });
  const good = await meter(dir, "config", "set", "service.intervalSeconds", "300", "--config", config);
  assert.equal(good.code, 0, good.err);
  assert.deepEqual(fileOf(config), { timezone: "UTC", service: { intervalSeconds: 300 } });
  const bad = await meter(dir, "config", "set", "service.intervalSeconds", "often", "--config", config);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /service\.intervalSeconds: expected a positive integer/);
});

test("config set limits.notify.speedPoints says that its notice is off, and the command that turns it on", async () => {
  const off = tempConfig({ timezone: "UTC", hostLabel: "testhost" });
  const set = ["config", "set", "limits.notify.speedPoints", "30", "--config", off.config];
  const hint = "The notice it belongs to is off: meter config set limits.notify.speed true\n";
  const dry = await meter(off.dir, ...set, "--dry-run");
  assert.equal(dry.out, `would set limits.notify.speedPoints: 15 → 30\n${hint}`);
  const first = await meter(off.dir, ...set);
  assert.equal(first.code, 0, first.err);
  assert.equal(first.out, `set limits.notify.speedPoints = 30\n${hint}`);
  const again = await meter(off.dir, ...set);
  assert.equal(again.out, `limits.notify.speedPoints is already 30\n${hint}`);
});

test("config set limits.notify.speedPoints adds nothing while its notice is on", async () => {
  const { dir, config } = tempConfig({ timezone: "UTC", limits: { notify: { speed: true } } });
  const result = await meter(dir, "config", "set", "limits.notify.speedPoints", "30", "--config", config);
  assert.equal(result.out, "set limits.notify.speedPoints = 30\n");
});

test("config set limits.notify.speedPoints says when the plan limits are not read at all", async () => {
  const { dir, config } = tempConfig({
    timezone: "UTC",
    limits: { enabled: false, notify: { speed: true } },
  });
  const result = await meter(dir, "config", "set", "limits.notify.speedPoints", "30", "--config", config);
  assert.equal(
    result.out,
    "set limits.notify.speedPoints = 30\nPlan limits are not read, so no notice will come: meter config set limits.enabled true\n",
  );
});
