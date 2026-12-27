import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Command, main } from "../../src/cli/index.js";
import { menubarCommand } from "../../src/cli/menubar.js";
import { INSTANCE_LOCK, withLock } from "../../src/store/lock.js";
import { type Env, type Result, run, tempEnv } from "./rollup-helpers.js";

const DEFAULTS = {
  title: { metric: "cost", window: "today", second: null },
  windows: ["today", "last7", "last30"],
  show: ["prompts", "requests", "tokens", "limits"],
  tokens: "output",
};

function menubar(env: Env, ...argv: string[]): Promise<Result> {
  return run(["menubar", ...argv, "--config", env.config], env);
}

const configOf = (env: Env): Record<string, unknown> =>
  JSON.parse(readFileSync(env.config, "utf8")) as Record<string, unknown>;
const modeOf = (path: string): number => statSync(path).mode & 0o777;
const pretty = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

test("menubar: without arguments it prints the resolved menuBar and writes nothing", async () => {
  const env = tempEnv();
  const before = readFileSync(env.config, "utf8");
  const result = await menubar(env);
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, pretty(DEFAULTS));
  assert.equal(readFileSync(env.config, "utf8"), before);
});

test("menubar title <metric> <window> writes the title and prints the result", async () => {
  const env = tempEnv();
  const result = await menubar(env, "title", "prompts", "last7");
  assert.equal(result.code, 0, result.err);
  const expected = { ...DEFAULTS, title: { metric: "prompts", window: "last7", second: null } };
  assert.deepEqual(configOf(env).menuBar, expected);
  assert.equal(result.out, pretty(expected));
});

test("menubar title <metric> keeps the window", async () => {
  const env = tempEnv({ menuBar: { title: { window: "last30" } } });
  const result = await menubar(env, "title", "requests");
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(configOf(env).menuBar, {
    ...DEFAULTS,
    title: { metric: "requests", window: "last30", second: null },
  });
});

test("menubar second <metric> sets the second figure and none clears it", async () => {
  const env = tempEnv();
  assert.equal((await menubar(env, "second", "tokens")).code, 0);
  assert.deepEqual(configOf(env).menuBar, {
    ...DEFAULTS,
    title: { metric: "cost", window: "today", second: "tokens" },
  });
  assert.equal((await menubar(env, "second", "none")).code, 0);
  assert.deepEqual(configOf(env).menuBar, DEFAULTS);
});

test("menubar second equal to the title metric is refused and writes nothing", async () => {
  const env = tempEnv();
  const before = readFileSync(env.config, "utf8");
  const result = await menubar(env, "second", "cost");
  assert.equal(result.code, 2);
  assert.equal(result.err, "menuBar.title.second: must differ from menuBar.title.metric\n");
  assert.equal(readFileSync(env.config, "utf8"), before);
});

test("menubar tokens <mode> writes the mode", async () => {
  const env = tempEnv();
  assert.equal((await menubar(env, "tokens", "split")).code, 0);
  assert.deepEqual(configOf(env).menuBar, { ...DEFAULTS, tokens: "split" });
});

test("menubar show <item> on adds the item in the fixed order", async () => {
  const env = tempEnv();
  assert.equal((await menubar(env, "show", "spark", "on")).code, 0);
  assert.equal((await menubar(env, "show", "sessions", "on")).code, 0);
  assert.deepEqual(configOf(env).menuBar, {
    ...DEFAULTS,
    show: ["prompts", "requests", "tokens", "sessions", "spark", "limits"],
  });
});

test("menubar show <item> on twice does not duplicate and off removes", async () => {
  const env = tempEnv();
  const again = await menubar(env, "show", "prompts", "on");
  assert.equal(again.code, 0);
  assert.equal(again.out, pretty(DEFAULTS));
  assert.equal((await menubar(env, "show", "prompts", "off")).code, 0);
  assert.deepEqual((configOf(env).menuBar as { show: string[] }).show, ["requests", "tokens", "limits"]);
});

test("menubar window <name> off and on", async () => {
  const env = tempEnv();
  assert.equal((await menubar(env, "window", "last7", "off")).code, 0);
  assert.deepEqual((configOf(env).menuBar as { windows: string[] }).windows, ["today", "last30"]);
  assert.equal((await menubar(env, "window", "last7", "on")).code, 0);
  assert.deepEqual((configOf(env).menuBar as { windows: string[] }).windows, ["today", "last7", "last30"]);
});

test("menubar: turning off the last window is refused and writes nothing", async () => {
  const env = tempEnv({ menuBar: { windows: ["last7"] } });
  const before = readFileSync(env.config, "utf8");
  const result = await menubar(env, "window", "last7", "off");
  assert.equal(result.code, 2);
  assert.equal(result.err, "menubar: at least one window must stay on\n");
  assert.equal(readFileSync(env.config, "utf8"), before);
});

test("menubar: other keys keep their values and order, menuBar is appended", async () => {
  const env = tempEnv({
    publish: { boardId: "brd_1", url: "https://map.example.test/api/mcp" },
    aliases: { "/work/a": "A" },
    planPriceUsd: 200,
  });
  const before = configOf(env);
  assert.equal((await menubar(env, "tokens", "total")).code, 0);
  const after = configOf(env);
  assert.deepEqual(Object.keys(after), [...Object.keys(before), "menuBar"]);
  assert.equal(JSON.stringify(after.publish), JSON.stringify(before.publish));
  assert.equal(JSON.stringify(after.aliases), JSON.stringify(before.aliases));
  assert.equal(after.planPriceUsd, 200);
});

test("menubar: an existing menuBar key keeps its place among the keys", async () => {
  const env = tempEnv({ menuBar: { tokens: "inOut" }, planPriceUsd: 200 });
  assert.equal((await menubar(env, "tokens", "split")).code, 0);
  assert.deepEqual(Object.keys(configOf(env)), ["timezone", "hostLabel", "menuBar", "planPriceUsd"]);
});

test("menubar: a symlinked config changes the target and the link stays", async () => {
  const env = tempEnv();
  const linkDir = mkdtempSync(join(tmpdir(), "meter-menubar-link-"));
  const link = join(linkDir, "config.json");
  symlinkSync(env.config, link);
  const result = await run(["menubar", "tokens", "split", "--config", link], env);
  assert.equal(result.code, 0, result.err);
  assert.equal(lstatSync(link).isSymbolicLink(), true);
  assert.deepEqual(readdirSync(linkDir), ["config.json"]);
  assert.deepEqual(configOf(env).menuBar, { ...DEFAULTS, tokens: "split" });
});

test("menubar: the mode of the file stays 0640", async () => {
  const env = tempEnv();
  chmodSync(env.config, 0o640);
  assert.equal((await menubar(env, "tokens", "split")).code, 0);
  assert.equal(modeOf(env.config), 0o640);
});

test("menubar: a missing config at the default path is created holding only menuBar, mode 0600", async () => {
  const env = tempEnv();
  const path = join(env.dir, ".config", "corlecti-meter", "config.json");
  assert.equal(existsSync(path), false);
  const result = await run(["menubar", "tokens", "split"], env);
  assert.equal(result.code, 0, result.err);
  assert.equal(readFileSync(path, "utf8"), pretty({ menuBar: { ...DEFAULTS, tokens: "split" } }));
  assert.equal(modeOf(path), 0o600);
});

test("menubar: a config that is not a JSON object is refused and left as it was", async () => {
  const env = tempEnv();
  writeFileSync(env.config, "[1, 2]");
  const result = await menubar(env, "tokens", "split");
  assert.equal(result.code, 2);
  assert.equal(readFileSync(env.config, "utf8"), "[1, 2]");
});

test("menubar --dry-run prints the menuBar that would be written and writes nothing", async () => {
  const env = tempEnv();
  const before = readFileSync(env.config, "utf8");
  const result = await menubar(env, "show", "spark", "on", "--dry-run");
  assert.equal(result.code, 0, result.err);
  assert.equal(
    result.out,
    pretty({ ...DEFAULTS, show: ["prompts", "requests", "tokens", "spark", "limits"] }),
  );
  assert.equal(readFileSync(env.config, "utf8"), before);
});

test("menubar --dry-run creates no file and no folder when the config is missing", async () => {
  const env = tempEnv();
  const result = await run(["menubar", "tokens", "split", "--dry-run"], env);
  assert.equal(result.code, 0, result.err);
  assert.equal(existsSync(join(env.dir, ".config")), false);
});

const REFUSED: [string[], string][] = [
  [
    ["title", "dollars"],
    'menubar: title: expected one of cost, prompts, requests, tokens, sessions, limit7d, limit5h, got "dollars"',
  ],
  [["title", "cost", "month"], 'menubar: title: expected one of today, last7, last30, got "month"'],
  [
    ["second", "money"],
    'menubar: second: expected none or one of cost, prompts, requests, tokens, sessions, limit7d, limit5h, got "money"',
  ],
  [["tokens", "most"], 'menubar: tokens: expected one of output, split, inOut, total, got "most"'],
  [
    ["show", "cats", "on"],
    'menubar: show: expected one of prompts, requests, tokens, sessions, trend, spark, topProjects, topModels, limits, got "cats"',
  ],
  [["show", "spark", "maybe"], 'menubar: show: expected on or off, got "maybe"'],
  [["window", "month", "on"], 'menubar: window: expected one of today, last7, last30, got "month"'],
  [["window", "today"], "menubar: window: expected `window <name> on|off`"],
  [
    ["colour", "red"],
    'menubar: unexpected argument "colour"; expected one of title, second, tokens, show, window',
  ],
];

for (const [argv, message] of REFUSED) {
  test(`menubar ${argv.join(" ")}: usage error, nothing written`, async () => {
    const env = tempEnv();
    const before = readFileSync(env.config, "utf8");
    const result = await menubar(env, ...argv);
    assert.equal(result.code, 2);
    assert.equal(result.err, `${message}\n`);
    assert.equal(result.out, "");
    assert.equal(readFileSync(env.config, "utf8"), before);
  });
}

test("menubar: a value that is wrong in the file is refused before any change", async () => {
  const env = tempEnv({ menuBar: { tokens: "most" } });
  const result = await menubar(env, "tokens", "split");
  assert.equal(result.code, 2);
  assert.equal(result.err, 'menuBar.tokens: expected one of output, split, inOut, total, got "most"\n');
});

async function runWith(command: Command, argv: string[], env: Env): Promise<Result> {
  let out = "";
  let err = "";
  const code = await main(
    argv,
    {
      out: (text) => {
        out += text;
      },
      err: (text) => {
        err += text;
      },
      env: { HOME: env.dir, METER_LOCK_DIR: env.dir },
    },
    [command],
  );
  return { code, out, err };
}

test("menubar: a lock that stays held past the wait exits 1 and writes nothing", async () => {
  const env = tempEnv();
  const before = readFileSync(env.config, "utf8");
  const result = await withLock(
    INSTANCE_LOCK,
    () => runWith(menubarCommand(100), ["menubar", "tokens", "split", "--config", env.config], env),
    { dir: env.dir },
  );
  assert.equal(result.code, 1);
  assert.match(result.err, /^menubar: .*; another meter run is in progress\n$/);
  assert.equal(readFileSync(env.config, "utf8"), before);
});

test("menubar: a lock released while it waits lets the write land", async () => {
  const env = tempEnv();
  const holder = withLock(INSTANCE_LOCK, () => new Promise<void>((resolve) => setTimeout(resolve, 400)), {
    dir: env.dir,
  });
  const result = await menubar(env, "tokens", "split");
  await holder;
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(configOf(env).menuBar, { ...DEFAULTS, tokens: "split" });
});

test("menubar: an explicit --config that is missing is refused and nothing is created", async () => {
  const env = tempEnv();
  const missing = join(env.dir, "nowhere", "config.json");
  const result = await run(["menubar", "tokens", "split", "--config", missing], env);
  assert.equal(result.code, 2);
  assert.match(result.err, /^config: cannot read .*nowhere\/config\.json: /);
  assert.equal(existsSync(join(env.dir, "nowhere")), false);
});

test("menubar: a value that is already set writes nothing and leaves no backup", async () => {
  const env = tempEnv({ menuBar: { tokens: "split" } });
  const before = readFileSync(env.config, "utf8");
  assert.equal((await menubar(env, "tokens", "split")).code, 0);
  assert.equal(readFileSync(env.config, "utf8"), before);
  assert.equal(existsSync(`${env.config}.bak`), false);
});

test("menubar: a change leaves the previous bytes in config.json.bak", async () => {
  const env = tempEnv();
  const before = readFileSync(env.config, "utf8");
  assert.equal((await menubar(env, "tokens", "split")).code, 0);
  assert.equal(readFileSync(`${env.config}.bak`, "utf8"), before);
});

test("menubar --dry-run leaves no backup", async () => {
  const env = tempEnv();
  assert.equal((await menubar(env, "tokens", "split", "--dry-run")).code, 0);
  assert.equal(existsSync(`${env.config}.bak`), false);
});

test("status --dry-run carries the display the menubar command wrote", async () => {
  const env = tempEnv();
  assert.equal((await menubar(env, "tokens", "split")).code, 0);
  const result = await run(["status", "--dry-run", "--db", env.db, "--config", env.config], env);
  assert.equal(result.code, 0, result.err);
  const status = JSON.parse(result.out) as { display: unknown };
  assert.deepEqual(status.display, { ...DEFAULTS, tokens: "split" });
});
