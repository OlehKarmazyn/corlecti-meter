import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { configGet, configSetDefault } from "../../src/cli/config.js";
import { dashboardCommand } from "../../src/cli/dashboard.js";
import { main } from "../../src/cli/index.js";
import { publish } from "../../src/cli/publish.js";
import { status } from "../../src/cli/status.js";
import { readForPage, syncCommand } from "../../src/cli/sync.js";
import type { StatusObject } from "../../src/contract/status.js";
import { validate } from "../contract/validate.js";

// After an update a person sets something new, and until `meter install` the background job is still the old copy. This program
// is that old copy here. It cannot know what the setting means, and it may be a privacy setting: so it goes on reading the logs
// and writing status.json, and publishes nothing at all until it knows every key. A command typed in a terminal refuses, as
// ever: there the likely cause is a typing error.

const LOCAL = resolve("tests/fixtures/claude-code");
const NOON = "2026-10-09T12:00:00Z";

interface Mac {
  dir: string;
  out: string;
  fetched: string[];
  keys: string[];
  pulled: string[];
  shown: string[];
}

function mac(config: Record<string, unknown>): Mac {
  const dir = mkdtempSync(join(tmpdir(), "meter-newer-config-"));
  mkdirSync(join(dir, "spool"), { recursive: true });
  const made: Mac = { dir, out: join(dir, "out"), fetched: [], keys: [], pulled: [], shown: [] };
  set(made, config);
  return made;
}

function set(m: Mac, config: Record<string, unknown>): void {
  writeFileSync(
    join(m.dir, "config.json"),
    JSON.stringify({ timezone: "UTC", claudeDir: LOCAL, ...config }).replaceAll("OUT", m.out),
  );
}

async function run(m: Mac, argv: string[], now = NOON) {
  let out = "";
  let err = "";
  const exec = async (_file: string, args: string[]) => {
    m.shown.push(args.at(-2) ?? "");
    return { stdout: "" };
  };
  const sync = syncCommand({
    fetch: async (url) => {
      m.fetched.push(String(url));
      return new Response("no", { status: 500 });
    },
    readKey: async (_env, account) => {
      m.keys.push(account);
      return "mmap_test_fake";
    },
    limitsFetch: async () => {
      m.fetched.push("usage endpoint");
      return new Response("no", { status: 500 });
    },
    readClaudeToken: async () => {
      m.keys.push("the sign-in of Claude Code");
      return { state: "ok", token: "cc_test_fake_token" };
    },
    pull: (_command, args) => {
      m.pulled.push(args.find((arg) => /^[a-z]+:/.test(arg)) ?? "");
      return { status: 0 };
    },
    exec,
    uptimeSeconds: () => 86400,
    spoolSettle: async () => {},
  });
  const code = await main(
    [...argv, "--db", join(m.dir, "m.db"), "--config", join(m.dir, "config.json")],
    {
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
      env: { HOME: m.dir, METER_LOCK_DIR: m.dir, METER_STATUS: join(m.dir, "status.json"), METER_NOW: now },
    },
    [
      sync,
      status,
      publish,
      configGet,
      configSetDefault,
      dashboardCommand({ exec, read: (ctx) => readForPage(ctx, sync) }),
    ],
  );
  return { code, out, err };
}

const written = (m: Mac): StatusObject =>
  JSON.parse(readFileSync(join(m.dir, "status.json"), "utf8")) as StatusObject;

const BOARD = { name: "board", boardId: "11111111-1111-4111-8111-111111111111" };
const FOLDER = { name: "folder", kind: "file", dir: "OUT" };
const BOTH = { publish: [BOARD, FOLDER] };

test("the control: with known keys alone the job asks for the board's key and the usage endpoint and writes the folder", async () => {
  const m = mac({ ...BOTH, limits: { oauthUsage: true } });
  const result = await run(m, ["sync", "--scheduled"]);
  assert.match(result.out, /^ingest: \d+ files read/m);
  assert.deepEqual([...new Set(m.keys)].sort(), ["board", "the sign-in of Claude Code"]);
  assert.ok(m.fetched.includes("usage endpoint"));
  assert.ok(existsSync(join(m.out, "manifest.json")));
  assert.equal(written(m).unknownSettings, undefined);
});

// every place of the file where a newer Meter may bring a key or a word of its own
const NEWER: [string, Record<string, unknown>, string][] = [
  ["a new section", { ...BOTH, alerts: { asleepMinutes: 10 } }, "config.alerts: unknown key"],
  [
    "a new key of a target",
    { publish: [{ ...BOARD, hideCosts: true }, FOLDER] },
    "publish[0].hideCosts: unknown key",
  ],
  [
    "a new key of the only target",
    { publish: { boardId: BOARD.boardId, hideCosts: true } },
    "publish.hideCosts: unknown key",
  ],
  [
    "a new table of a target",
    { publish: [{ ...BOARD, tables: { sessions: false } }, FOLDER] },
    'publish[0].tables: unknown key "sessions"',
  ],
  [
    "a new kind of target",
    { publish: [{ name: "x", kind: "sheet" }, FOLDER] },
    "publish[0].kind: expected one of corlecti-map, file",
  ],
  [
    "a target that no longer needs what this copy asks for",
    { publish: [{ name: "x", workspace: "1" }, FOLDER] },
    "publish[0].workspace: unknown key",
  ],
  [
    "a new word for the projects of a target",
    { publish: [{ ...BOARD, projects: "listed-in-git" }, FOLDER] },
    'publish[0].projects: expected "all" or an array of strings',
  ],
  ["a new key of limits", { ...BOTH, limits: { quiet: true } }, "limits.quiet: unknown key"],
  [
    "a new notice",
    { ...BOTH, limits: { notify: { asleepMinutes: 10 } } },
    "limits.notify.asleepMinutes: unknown key",
  ],
  ["a new key of the job", { ...BOTH, service: { nightly: true } }, "service.nightly: unknown key"],
  ["a new source", { ...BOTH, sources: { codex: { enabled: true } } }, "sources.codex: unknown key"],
  [
    "a new key of a remote",
    { ...BOTH, remotes: [{ label: "tower", ssh: "tower", exclude: ["a"] }] },
    "remotes[0].exclude: unknown key",
  ],
  [
    "a new figure of the menu bar's title",
    { ...BOTH, menuBar: { title: { metric: "waiting", second: "cost" } } },
    "menuBar.title.metric: expected one of",
  ],
  [
    "a new line of the menu",
    { ...BOTH, menuBar: { show: ["prompts", "sessionsNow"] } },
    "menuBar.show[1]: expected one of",
  ],
  ["a new token mode", { ...BOTH, menuBar: { tokens: "perModel" } }, "menuBar.tokens: expected one of"],
];

for (const [name, config, said] of NEWER) {
  test(`the job of an older copy, ${name}: the logs are read, status.json says so, nothing is published`, async () => {
    // with the endpoint on: that question is held back too
    const m = mac({ ...config, limits: { ...(config.limits as object | undefined), oauthUsage: true } });
    const result = await run(m, ["sync", "--scheduled"]);
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /^ingest: \d+ files read/m);
    assert.ok(result.err.includes(said), result.err);
    assert.match(result.err, /nothing is published/);
    const file = written(m);
    assert.ok(file.last30.requests >= 0);
    assert.equal(file.lastIngestAt, "2026-10-09T12:00:00.000Z");
    assert.equal(file.unknownSettings?.length, 1);
    assert.ok(file.unknownSettings?.[0]?.startsWith(said), file.unknownSettings?.[0]);
    assert.deepEqual(
      validate(JSON.parse(readFileSync("src/contract/status.v1.schema.json", "utf8")), file),
      [],
    );
    assert.deepEqual(m.keys, []);
    assert.deepEqual(m.fetched, []);
    assert.equal(existsSync(m.out), false);
  });
}

test("every unknown key is named, not only the first", async () => {
  const m = mac({ ...BOTH, alerts: {}, limits: { quiet: true, notify: { late: 1 } } });
  await run(m, ["sync", "--scheduled"]);
  assert.deepEqual(written(m).unknownSettings, [
    "config.alerts: unknown key",
    "limits.quiet: unknown key",
    "limits.notify.late: unknown key",
  ]);
});

test("the keys it knows still count: the menu keeps its title, the targets their names", async () => {
  const m = mac({
    publish: [{ ...BOARD, hideCosts: true, projects: ["alpha"] }, FOLDER],
    menuBar: { title: { metric: "limit7d" }, show: ["prompts", "sessionsNow"] },
  });
  await run(m, ["sync", "--scheduled"]);
  const file = written(m);
  assert.deepEqual(file.display?.title, { metric: "limit7d", window: "today", second: null });
  assert.deepEqual(file.display?.show, ["prompts"]);
  assert.deepEqual(
    file.targets?.map((target) => [target.name, target.projectsMode]),
    [
      ["board", "list"],
      ["folder", "all"],
    ],
  );
});

test("a key it knows with a bad value stops the job as before, also beside a key it does not know", async () => {
  for (const config of [
    { ...BOTH, service: { intervalSeconds: "often" } },
    { ...BOTH, alerts: {}, service: { intervalSeconds: "often" } },
    { ...BOTH, limits: { quiet: true, enabled: "yes" } },
  ]) {
    const m = mac(config);
    const result = await run(m, ["sync", "--scheduled"]);
    assert.equal(result.code, 2);
    assert.equal(existsSync(join(m.dir, "status.json")), false);
    assert.equal(existsSync(join(m.dir, "m.db")), false);
  }
});

test("a command typed in a terminal refuses an unknown key and names the nearest", async () => {
  const m = mac({ publish: [{ ...BOARD, projcts: [] }] });
  for (const argv of [
    ["sync"],
    ["status"],
    ["publish"],
    ["config", "get"],
    ["config", "set", "limits.enabled", "false"],
    ["dashboard"],
  ]) {
    const result = await run(m, argv);
    assert.equal(result.code, 2, argv.join(" "));
    assert.match(result.err, /^publish\[0\]\.projcts: unknown key\. Did you mean projects\?/, argv.join(" "));
  }
  assert.deepEqual(m.fetched, []);
  assert.equal(existsSync(join(m.dir, "status.json")), false);
});

test("Open dashboard of the menu reads the logs and makes the page", async () => {
  const m = mac({ ...BOTH, alerts: {} });
  const result = await run(m, ["dashboard", "--open", "--refresh"]);
  assert.equal(result.code, 0, result.err);
  assert.ok(existsSync(join(m.dir, "dashboard.html")));
  assert.deepEqual(written(m).unknownSettings, ["config.alerts: unknown key"]);
});

test("once the key is gone the next full sync publishes at once: the round was not counted", async () => {
  const m = mac({ publish: FOLDER_ONLY, alerts: {} });
  await run(m, ["sync", "--scheduled"]);
  assert.equal(existsSync(m.out), false);
  set(m, { publish: FOLDER_ONLY });
  const result = await run(m, ["sync", "--scheduled"], "2026-10-09T12:15:00Z");
  assert.equal(result.code, 0, result.err);
  assert.ok(existsSync(join(m.out, "manifest.json")));
  assert.equal(written(m).unknownSettings, undefined);
});

const FOLDER_ONLY = { kind: "file", dir: "OUT" };

test("a remote with a key it does not know is not read, the other one is", async () => {
  const m = mac({
    remotes: [
      { label: "tower", ssh: "tower", exclude: ["a"] },
      { label: "attic", ssh: "attic" },
    ],
  });
  await run(m, ["sync", "--scheduled"]);
  assert.ok(m.pulled.length > 0);
  assert.ok(
    m.pulled.every((from) => from.startsWith("attic:")),
    m.pulled.join(" "),
  );
});

test("the notices go on: the one of the 5-hour limit comes in the full sync and in the tick between", async () => {
  const reading = (m: Mac, at: string, used: number, resets: string): void =>
    writeFileSync(
      join(m.dir, "spool", "limits-2026-10-09.jsonl"),
      `${JSON.stringify({ at, window: "five_hour", used_pct: used, resets_at: Date.parse(resets) / 1000 })}\n`,
    );
  const m = mac({ limits: { notify: { fiveHour: true, asleepMinutes: 10 } }, alerts: {} });
  reading(m, "2026-10-09T11:58:00Z", 85, "2026-10-09T12:04:00Z");
  await run(m, ["sync", "--scheduled"]);
  assert.deepEqual(m.shown, ["5-hour limit: 85% used"]);
  reading(m, "2026-10-09T12:09:00Z", 90, "2026-10-09T17:04:00Z");
  const tick = await run(m, ["sync", "--scheduled"], "2026-10-09T12:10:00Z");
  assert.match(tick.out, /^sync: limits only/m);
  assert.deepEqual(m.shown, ["5-hour limit: 85% used", "5-hour limit: 90% used"]);
});
